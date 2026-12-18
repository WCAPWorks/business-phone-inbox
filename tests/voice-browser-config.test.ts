import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BROWSER_CODEC_PREFERENCES, BROWSER_EDGE, buildBrowserDeviceOptions } from "@/lib/voice/browser-config";

function codeWithoutLineComments(file: string): string {
  return readFileSync(join(process.cwd(), file), "utf8")
    .split("\n")
    .map((line) => {
      const index = line.indexOf("//");
      return index >= 0 ? line.slice(0, index) : line;
    })
    .join("\n");
}

describe("browser voice configuration", () => {
  it("prefers Opus over PCMU", () => {
    expect([...BROWSER_CODEC_PREFERENCES]).toEqual(["opus", "pcmu"]);
    expect(buildBrowserDeviceOptions().codecPreferences).toEqual(["opus", "pcmu"]);
  });

  it("uses roaming (Global Low Latency) instead of a pinned edge", () => {
    expect(BROWSER_EDGE).toBe("roaming");
    expect(buildBrowserDeviceOptions().edge).toBe("roaming");
  });

  it("keeps DSCP and precise signaling errors", () => {
    const options = buildBrowserDeviceOptions();
    expect(options.dscp).toBe(true);
    expect(options.enableImprovedSignalingErrorPrecision).toBe(true);
  });

  it("stays outbound-only and never registers the softphone", () => {
    const code = codeWithoutLineComments("hooks/use-voice-call.ts");
    expect(code).toContain("buildBrowserDeviceOptions");
    expect(code).not.toMatch(/\.register\s*\(/);
  });

  it("does not pin Ashburn anywhere in the call path", () => {
    for (const file of ["hooks/use-voice-call.ts", "hooks/use-cellular-call.ts", "hooks/use-preflight.ts"]) {
      expect(codeWithoutLineComments(file), file).not.toMatch(/ashburn/i);
    }
    expect(codeWithoutLineComments("lib/voice/browser-config.ts")).not.toMatch(/ashburn/i);
  });

  it("does not apply custom rtcConstraints or platform audio workarounds", () => {
    const code = codeWithoutLineComments("hooks/use-voice-call.ts");
    expect(code).not.toContain("rtcConstraints");
    expect(code).not.toContain("isIosDevice");
  });

  it("keeps exactly one remote-audio sink", () => {
    const code = codeWithoutLineComments("hooks/use-voice-call.ts");
    const audioHandlers = code.match(/\.on\(\s*["']audio["']/g) ?? [];
    expect(audioHandlers).toHaveLength(1);
    expect(code).not.toContain("new Audio(");
    expect(code).not.toContain('createElement("audio"');
    expect(code).not.toContain("createElement('audio'");
    expect(code).not.toMatch(/speakerDevices\.set\(\s*\[/);
  });
});
