import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * Structural guards for the voice boundary: the app may own outbound Voice
 * SDK infrastructure, but must never reroute inbound calls or register the
 * browser for inbound. These tests fail the build if that boundary is crossed.
 */
function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry === "node_modules" || entry === ".next") continue;
      out.push(...sourceFiles(full));
    } else if (entry.endsWith(".ts") || entry.endsWith(".tsx")) {
      out.push(full);
    }
  }
  return out;
}

function stripLineComments(source: string) {
  return source
    .split("\n")
    .map((line) => {
      const idx = line.indexOf("//");
      return idx >= 0 ? line.slice(0, idx) : line;
    })
    .join("\n");
}

describe("voice boundary guards", () => {
  it("never purchases or removes numbers, and restricts updates to lib/twilio/provisioning.ts", () => {
    // Read-only inspection (list/fetch) powers diagnostics.
    // Buying/creating/releasing/removing phone numbers stays banned everywhere
    // with zero exceptions. Updating an existing number's webhooks is strictly
    // isolated to the plan-confirmed, snapshot-backed provisioning module.
    const hardBanned: string[] = [];
    const unexpectedWriters: string[] = [];
    for (const dir of ["lib", "app/api"]) {
      for (const file of sourceFiles(join(process.cwd(), dir))) {
        const source = readFileSync(file, "utf8");
        if (
          /incomingPhoneNumbers\s*\([^)]*\)\s*\.\s*(create|remove)\s*\(/i.test(source) ||
          /incomingPhoneNumbers\s*\.\s*(create|remove)\s*\(/i.test(source)
        ) hardBanned.push(file);
        if (
          !file.endsWith(join("twilio", "provisioning.ts")) &&
          (/incomingPhoneNumbers\s*\([^)]*\)\s*\.\s*update\s*\(/i.test(source) ||
            /incomingPhoneNumbers\s*\.\s*update\s*\(/i.test(source))
        ) unexpectedWriters.push(file);
      }
    }
    expect(hardBanned).toEqual([]);
    expect(unexpectedWriters).toEqual([]);
  });

  it("never changes inbound phone-number Voice configuration outside lib/twilio/provisioning.ts", () => {
    const offenders: string[] = [];
    for (const dir of ["lib", "app", "hooks", "components"]) {
      for (const file of sourceFiles(join(process.cwd(), dir))) {
        if (file.endsWith(join("twilio", "provisioning.ts"))) continue;
        const code = stripLineComments(readFileSync(file, "utf8"));
        if (
          /incomingPhoneNumbers\s*\([^)]*\)\s*\.\s*(update|create|remove)\s*\(/i.test(code) ||
          /incomingPhoneNumbers\s*\.\s*(create|update|remove)\s*\(/i.test(code) ||
          /voiceUrl\s*:\s*["'`]/i.test(code) ||
          /\bvoiceUrl\s*=[^=]/i.test(code) ||
          /voiceMethod/i.test(code) ||
          /voice_fallback_/i.test(code)
        ) {
          offenders.push(file);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("grants inbound only from the mode-gated inbound token builder", () => {
    // Inbound browser calling is a real feature now, but the capability must
    // come from exactly one place: lib/voice/inbound-token.ts, which refuses
    // to mint unless the workspace voice mode is explicitly "in_app". The
    // outbound builder (lib/voice/token.ts) stays outbound-only forever.
    const offenders: string[] = [];
    for (const file of sourceFiles(join(process.cwd(), "lib"))) {
      const code = stripLineComments(readFileSync(file, "utf8"));
      if (/incomingAllow\s*:\s*true/.test(code) && !file.endsWith(join("voice", "inbound-token.ts"))) {
        offenders.push(file);
      }
    }
    expect(offenders).toEqual([]);
    const outbound = stripLineComments(readFileSync(join(process.cwd(), "lib/voice/token.ts"), "utf8"));
    expect(outbound).toContain("incomingAllow: false");
  });

  it("registers the browser softphone for inbound only in the inbound hook", () => {
    const offenders: string[] = [];
    for (const dir of ["hooks", "components", "app"]) {
      for (const file of sourceFiles(join(process.cwd(), dir))) {
        const code = stripLineComments(readFileSync(file, "utf8"));
        if (/\bdevice\.register\s*\(/.test(code) && !file.endsWith(join("hooks", "use-inbound-call.ts"))) {
          offenders.push(file);
        }
      }
    }
    expect(offenders).toEqual([]);
    const outboundHook = stripLineComments(readFileSync(join(process.cwd(), "hooks/use-voice-call.ts"), "utf8"));
    expect(outboundHook).not.toMatch(/\bdevice\.register\s*\(/);
  });

  it("restores speaker routing through the default sink instead of a stored device list", () => {
    const code = stripLineComments(readFileSync(join(process.cwd(), "hooks/use-voice-call.ts"), "utf8"));
    expect(code).toContain("DEFAULT_AUDIO_SINK");
    expect(code).not.toMatch(/speakerDevices\.set\(\s*\[/);
  });

  it("allows Twilio Voice signaling and same-origin microphone", () => {
    const source = readFileSync(join(process.cwd(), "next.config.ts"), "utf8");
    expect(source).toContain("microphone=(self)");
    expect(source).not.toMatch(/microphone=\(\)/);
    expect(source).toContain("wss://voice-js.roaming.twilio.com");
    expect(source).toContain("https://eventgw.twilio.com");
    expect(source).toContain("blob: mediastream:");
  });
});
