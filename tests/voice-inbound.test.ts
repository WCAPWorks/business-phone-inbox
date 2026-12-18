import twilio from "twilio";
import { POST as voiceStatusPost } from "@/app/api/twilio/voice-status/route";
import { webhookUrl } from "@/lib/twilio/validate";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { businesses, calls, voicemails } from "@/db/schema";
import { DETAILING_BUSINESS_ID, DETAILING_PHONE_E164 } from "@/lib/business/ids";
import { getDb } from "@/lib/db";
import { getEnv, resetEnvCache } from "@/lib/env";
import { inboundFallback, buildInboundTwiml, isWithinBusinessHours } from "@/lib/voice/inbound";
import { buildInboundAccessToken, canMintInboundVoiceToken, mintInboundVoiceToken } from "@/lib/voice/inbound-token";
import { listVoicemails, saveVoicemailFromCallback } from "@/lib/voice/voicemail";
import { EMPTY_TWIML } from "@/lib/constants";

const CALLER = "+19025550142";

async function setVoiceMode(mode: string, extras: Record<string, unknown> = {}) {
  const db = await getDb();
  await db.update(businesses).set({ voiceMode: mode, ...extras }).where(eq(businesses.id, DETAILING_BUSINESS_ID));
}

async function inboundCallRows() {
  const db = await getDb();
  return db.select().from(calls).where(eq(calls.businessId, DETAILING_BUSINESS_ID));
}

function decodeJwt(token: string) {
  const payload = token.split(".")[1] ?? "";
  return JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
    grants: { identity?: string; voice?: { incoming?: { allow?: boolean }; outgoing?: unknown } };
  };
}

beforeEach(async () => {
  process.env.TWILIO_VOICE_ENABLED = "true";
  resetEnvCache();
  await setVoiceMode("disabled", { businessHours: null, voiceForwardingE164: null, voicemailGreetingUrl: null });
});

afterEach(async () => {
  process.env.TWILIO_VOICE_ENABLED = "false";
  resetEnvCache();
  await setVoiceMode("disabled", { businessHours: null, voiceForwardingE164: null, voicemailGreetingUrl: null });
});

describe("inbound voice modes", () => {
  it("external_receptionist mode dials nothing and creates no call row", async () => {
    await setVoiceMode("external_receptionist");
    const before = (await inboundCallRows()).length;
    const twiml = await buildInboundTwiml({ fromE164: CALLER, toE164: DETAILING_PHONE_E164, callSid: `CAext${Date.now()}` });
    expect(twiml).toBe(EMPTY_TWIML);
    expect((await inboundCallRows()).length).toBe(before);
  });

  it("disabled mode returns empty TwiML", async () => {
    const twiml = await buildInboundTwiml({ fromE164: CALLER, toE164: DETAILING_PHONE_E164, callSid: `CAdis${Date.now()}` });
    expect(twiml).toBe(EMPTY_TWIML);
  });

  it("in_app mode rings member browsers, then recording fallback", async () => {
    await setVoiceMode("in_app");
    const sid = `CAin${Date.now()}`;
    const twiml = await buildInboundTwiml({ fromE164: CALLER, toE164: DETAILING_PHONE_E164, callSid: sid });
    expect(twiml).toContain("<Client>");
    expect(twiml).toContain("user_useralex");
    expect(twiml).toContain("?stage=browser");
    expect(twiml).not.toContain("<Record");
    expect(await inboundFallback(sid, "browser", "completed")).toBe(EMPTY_TWIML);
    expect(await inboundFallback(sid, "browser", "no-answer")).toContain("/api/twilio/voicemail-status");
    await setVoiceMode("in_app", { voiceForwardingE164: "+19025550165" });
    expect(await inboundFallback(sid, "browser", "busy")).toContain("?stage=forward");
    expect(await inboundFallback(sid, "forward", "failed")).toContain("<Record");
    expect(twiml).toContain("/api/twilio/voice-status");
    const rows = await inboundCallRows();
    const row = rows.find((r) => r.direction === "inbound");
    expect(row).toMatchObject({ direction: "inbound", status: "ringing", remotePhoneE164: CALLER });
  });

  it("signs the browser and forwarding stages separately and stops after voicemail", async () => {
    await setVoiceMode("in_app", { voiceForwardingE164: "+19025550165" });
    const sid = `CAin${Date.now()}`;
    await buildInboundTwiml({ fromE164: CALLER, toE164: DETAILING_PHONE_E164, callSid: sid });
    const params = { CallSid: sid, DialCallStatus: "no-answer" };
    function post(stage: string, signed = stage) {
      const base = webhookUrl("/api/twilio/voice-status") + "?stage=";
      const signature = twilio.getExpectedTwilioSignature(process.env.TWILIO_AUTH_TOKEN!, base + signed, params);
      return voiceStatusPost(new Request(base + stage, { method: "POST", headers: { "x-twilio-signature": signature }, body: new URLSearchParams(params) }));
    }
    expect((await post("forward", "browser")).status).toBe(403);
    expect(await (await post("browser")).text()).toContain("?stage=forward");
    expect(await (await post("forward")).text()).toContain("<Record");
    expect(await (await post("browser")).text()).toBe(EMPTY_TWIML);
  });

  it("after hours with voicemail behavior skips ringing", async () => {
    // Closed every day: no window can contain "now".
    const closed: Record<string, [string, string] | null> = {
      mon: null, tue: null, wed: null, thu: null, fri: null, sat: null, sun: null,
    };
    await setVoiceMode("in_app", { businessHours: closed, afterHoursBehavior: "voicemail" });
    const twiml = await buildInboundTwiml({ fromE164: CALLER, toE164: DETAILING_PHONE_E164, callSid: `CAaft${Date.now()}` });
    expect(twiml).not.toContain("<Client>");
    expect(twiml).toContain("<Record");
  });

  it("evaluates business hours in the workspace time zone", () => {
    const hours = { mon: ["09:00", "17:00"] as [string, string] };
    // 2026-01-05 is a Monday. 15:00 UTC = 11:00 in America/Toronto (EST).
    expect(isWithinBusinessHours({ businessHours: hours, timeZone: "America/Toronto", now: new Date("2026-01-05T15:00:00Z") })).toBe(true);
    // 02:00 UTC = 21:00 Sunday in Toronto: closed by day and hour.
    expect(isWithinBusinessHours({ businessHours: hours, timeZone: "America/Toronto", now: new Date("2026-01-05T02:00:00Z") })).toBe(false);
    expect(isWithinBusinessHours({ businessHours: null, timeZone: "UTC" })).toBe(true);
  });
});

describe("inbound token minting", () => {
  it("refuses to mint unless the workspace mode is in_app", async () => {
    await expect(mintInboundVoiceToken({ user: { id: "user-alex", email: "alex@example.test" }, businessId: DETAILING_BUSINESS_ID }))
      .rejects.toMatchObject({ status: 403, code: "VOICE_INBOUND_DISABLED" });

    await setVoiceMode("in_app");
    const minted = await mintInboundVoiceToken({ user: { id: "user-alex", email: "alex@example.test" }, businessId: DETAILING_BUSINESS_ID });
    const payload = decodeJwt(minted.token);
    expect(payload.grants.identity).toBe("user_useralex");
    expect(payload.grants.voice?.incoming?.allow).toBe(true);
    expect(payload.grants.voice?.outgoing).toBeUndefined();
  });

  it("builds an inbound-only grant (no outgoing application)", () => {
    const token = buildInboundAccessToken({
      accountSid: "ACaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      apiKeySid: "SKbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      apiKeySecret: "secret",
      identity: "user_useralex",
      ttlSeconds: 600,
    });
    const payload = decodeJwt(token);
    expect(payload.grants.voice?.incoming?.allow).toBe(true);
    expect(payload.grants.voice?.outgoing).toBeUndefined();
  });
});

describe("voicemail callbacks", () => {
  it("saves once per RecordingSid and lists unheard mail", async () => {
    await setVoiceMode("in_app");
    const recordingSid = `RE${Date.now()}`;
    const params = {
      RecordingSid: recordingSid,
      RecordingDuration: "42",
      CallSid: `CAvm${Date.now()}`,
      From: CALLER,
      To: DETAILING_PHONE_E164,
      AccountSid: "ACaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    };
    expect(await saveVoicemailFromCallback(params)).toEqual({ saved: true });
    expect(await saveVoicemailFromCallback(params)).toEqual({ saved: false, duplicate: true });

    const db = await getDb();
    const rows = await db.select().from(voicemails).where(eq(voicemails.recordingSid, recordingSid));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ fromE164: CALLER, durationSeconds: 42, status: "new" });

    const listed = await listVoicemails(DETAILING_BUSINESS_ID);
    expect(listed.unheardCount).toBeGreaterThanOrEqual(1);
    expect(listed.items.some((i) => i.id === rows[0].id)).toBe(true);
  });
});

describe("canMintInboundVoiceToken", () => {
  it("returns false unless voiceMode is in_app, voice is enabled, and Twilio voice credentials exist", () => {
    const baseEnv = getEnv();
    const configured = {
      ...baseEnv,
      TWILIO_VOICE_ENABLED: true,
      TWILIO_ACCOUNT_SID: "ACaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      TWILIO_VOICE_API_KEY_SID: "SKaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      TWILIO_VOICE_API_KEY_SECRET: "secret",
    };
    expect(canMintInboundVoiceToken("in_app", configured)).toBe(true);
    expect(canMintInboundVoiceToken("disabled", configured)).toBe(false);
    expect(canMintInboundVoiceToken("external_receptionist", configured)).toBe(false);
    expect(canMintInboundVoiceToken("in_app", { ...configured, TWILIO_VOICE_ENABLED: false })).toBe(false);
    expect(canMintInboundVoiceToken("in_app", { ...configured, TWILIO_ACCOUNT_SID: "" })).toBe(false);
    expect(canMintInboundVoiceToken("in_app", { ...configured, TWILIO_VOICE_API_KEY_SID: "" })).toBe(false);
    expect(canMintInboundVoiceToken("in_app", { ...configured, TWILIO_VOICE_API_KEY_SECRET: "" })).toBe(false);
  });
});
