import { beforeEach, describe, expect, it } from "vitest";
import { resetEnvCache } from "@/lib/env";
import { mintPreflightToken } from "@/lib/voice/preflight";
import { getDb } from "@/lib/db";
import { calls } from "@/db/schema";
import { count } from "drizzle-orm";

const user = { id: "user-alex", email: "alex@example.test" };

function decodeJwtPayload(jwt: string) {
  const [, payload] = jwt.split(".");
  return JSON.parse(Buffer.from(payload!, "base64url").toString("utf8")) as {
    iat: number;
    exp: number;
    grants: { identity: string; voice: { outgoing: { application_sid: string }; incoming?: { allow: boolean } } };
  };
}

describe("preflight tokens", () => {
  beforeEach(() => {
    process.env.TWILIO_VOICE_ENABLED = "true";
    process.env.TWILIO_VOICE_TWIML_APP_SID = "APvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvv";
    process.env.TWILIO_VOICE_PREFLIGHT_TWIML_APP_SID = "APpppppppppppppppppppppppppppppppp";
    resetEnvCache();
  });

  it("mints an outbound-only token for the dedicated preflight app without creating a call row", async () => {
    const db = await getDb();
    const [before] = await db.select({ c: count() }).from(calls);
    const result = await mintPreflightToken(user);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const payload = decodeJwtPayload(result.token);
    expect(payload.grants.identity).toBe("user_useralex");
    expect(payload.grants.voice.outgoing.application_sid).toBe("APpppppppppppppppppppppppppppppppp");
    expect(payload.grants.voice.outgoing.application_sid).not.toBe(process.env.TWILIO_VOICE_TWIML_APP_SID);
    expect(payload.grants.voice.incoming).toBeUndefined();
    expect(payload.exp - payload.iat).toBeLessThanOrEqual(600);
    const [after] = await db.select({ c: count() }).from(calls);
    expect(after?.c).toBe(before?.c);
  });

  it("respects the kill switch and production voice configuration", async () => {
    process.env.TWILIO_VOICE_ENABLED = "false";
    resetEnvCache();
    const disabled = await mintPreflightToken(user);
    expect(disabled.ok).toBe(false);
    if (!disabled.ok) expect(disabled.code).toBe("VOICE_DISABLED");

    process.env.TWILIO_VOICE_ENABLED = "true";
    const saved = process.env.TWILIO_VOICE_TWIML_APP_SID;
    delete process.env.TWILIO_VOICE_TWIML_APP_SID;
    resetEnvCache();
    try {
      const missing = await mintPreflightToken(user);
      expect(missing.ok).toBe(false);
      if (!missing.ok) expect(missing.code).toBe("VOICE_NOT_CONFIGURED");
    } finally {
      process.env.TWILIO_VOICE_TWIML_APP_SID = saved;
      resetEnvCache();
    }
  });

  it("fails loudly when the dedicated preflight app SID is missing", async () => {
    delete process.env.TWILIO_VOICE_PREFLIGHT_TWIML_APP_SID;
    resetEnvCache();
    const result = await mintPreflightToken(user);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("PREFLIGHT_NOT_CONFIGURED");
      expect(result.status).toBe(503);
    }
  });

  it("refuses to collapse onto the production app SID", async () => {
    process.env.TWILIO_VOICE_PREFLIGHT_TWIML_APP_SID = process.env.TWILIO_VOICE_TWIML_APP_SID;
    resetEnvCache();
    const result = await mintPreflightToken(user);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("PREFLIGHT_MISCONFIGURED");
      expect(result.status).toBe(503);
    }
  });
});
