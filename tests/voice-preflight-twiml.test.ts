import { beforeEach, describe, expect, it } from "vitest";
import twilio from "twilio";
import { count } from "drizzle-orm";
import { calls } from "@/db/schema";
import { getDb } from "@/lib/db";
import { resetEnvCache } from "@/lib/env";
import { webhookUrl } from "@/lib/twilio/validate";
import {
  buildPreflightEndTwiml,
  buildPreflightEntryTwiml,
  buildPreflightPlaybackTwiml,
  isTrustedPreflightRecordingUrl,
} from "@/lib/voice/preflight-twiml";
import { POST as preflightEntry } from "@/app/api/twilio/voice-preflight/route";
import { POST as preflightPlayback } from "@/app/api/twilio/voice-preflight/playback/route";

const ACCOUNT = "ACaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const RECORDING = `https://api.twilio.com/2010-04-01/Accounts/${ACCOUNT}/Recordings/RE123.json`;

function signed(
  handler: (request: Request) => Promise<Response>,
  path: "/api/twilio/voice-preflight" | "/api/twilio/voice-preflight/playback",
  params: Record<string, string>,
  token = process.env.TWILIO_AUTH_TOKEN!,
) {
  const url = webhookUrl(path);
  const signature = twilio.getExpectedTwilioSignature(token, url, params);
  return handler(
    new Request(url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", "X-Twilio-Signature": signature },
      body: new URLSearchParams(params),
    }),
  );
}

describe("preflight TwiML", () => {
  beforeEach(() => {
    process.env.TWILIO_VOICE_ENABLED = "true";
    resetEnvCache();
  });

  it("entry runs a record loop with no dial and no reject", async () => {
    const response = await signed(preflightEntry, "/api/twilio/voice-preflight", {
      CallSid: "CApreflight1",
      AccountSid: ACCOUNT,
    });
    expect(response.status).toBe(200);
    const xml = await response.text();
    expect(xml).toContain("<Record");
    expect(xml).toContain('maxLength="5"');
    expect(xml).toContain("/api/twilio/voice-preflight/playback");
    expect(xml).not.toContain("<Dial");
    expect(xml).not.toContain("<Reject");
  });

  it("entry ignores customer-destination params and creates no call row", async () => {
    const db = await getDb();
    const [before] = await db.select({ c: count() }).from(calls);
    const response = await signed(preflightEntry, "/api/twilio/voice-preflight", {
      CallSid: "CApreflight2",
      AccountSid: ACCOUNT,
      To: "+19025559999",
      ObpCallId: "00000000-0000-4000-8000-000000000000",
    });
    expect(response.status).toBe(200);
    const xml = await response.text();
    expect(xml).not.toContain("<Dial");
    expect(xml).not.toContain("+19025559999");
    const [after] = await db.select({ c: count() }).from(calls);
    expect(after?.c).toBe(before?.c);
  });

  it("entry rejects invalid signatures and unexpected accounts", async () => {
    const badSignature = await signed(
      preflightEntry,
      "/api/twilio/voice-preflight",
      { CallSid: "CApreflight3", AccountSid: ACCOUNT },
      "nope",
    );
    expect(badSignature.status).toBe(403);
    const badAccount = await signed(preflightEntry, "/api/twilio/voice-preflight", {
      CallSid: "CApreflight4",
      AccountSid: "ACbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    });
    expect(badAccount.status).toBe(403);
  });

  it("entry ends cleanly while the kill switch is off", async () => {
    process.env.TWILIO_VOICE_ENABLED = "false";
    resetEnvCache();
    const response = await signed(preflightEntry, "/api/twilio/voice-preflight", {
      CallSid: "CApreflight5",
      AccountSid: ACCOUNT,
    });
    expect(response.status).toBe(200);
    const xml = await response.text();
    expect(xml).toContain("<Hangup");
    expect(xml).not.toContain("<Record");
    expect(xml).not.toContain("<Dial");
  });

  it("playback plays the trusted recording once, then holds for metrics", async () => {
    const response = await signed(preflightPlayback, "/api/twilio/voice-preflight/playback", {
      CallSid: "CApreflight6",
      AccountSid: ACCOUNT,
      RecordingUrl: RECORDING,
    });
    expect(response.status).toBe(200);
    const xml = await response.text();
    expect(xml).toContain("<Play>");
    expect(xml).toContain(RECORDING);
    expect(xml).toContain("<Pause");
    expect(xml).toContain("<Hangup");
    expect(xml).not.toContain("<Dial");
    expect(xml).not.toContain("<Record");
  });

  it("playback refuses untrusted or missing recording URLs without dialing", async () => {
    for (const RecordingUrl of [
      "https://evil.example.com/capture.mp3",
      `http://api.twilio.com/2010-04-01/Accounts/${ACCOUNT}/Recordings/RE123`,
      "https://api.twilio.com/2010-04-01/Accounts/ACbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/Recordings/RE123",
      "not-a-url",
    ]) {
      const response = await signed(preflightPlayback, "/api/twilio/voice-preflight/playback", {
        CallSid: "CApreflight7",
        AccountSid: ACCOUNT,
        RecordingUrl,
      });
      expect(response.status).toBe(200);
      const xml = await response.text();
      expect(xml).toContain("<Hangup");
      expect(xml).not.toContain("<Play>");
      expect(xml).not.toContain("<Dial");
    }
    const missing = await signed(preflightPlayback, "/api/twilio/voice-preflight/playback", {
      CallSid: "CApreflight8",
      AccountSid: ACCOUNT,
    });
    const xml = await missing.text();
    expect(xml).toContain("<Hangup");
    expect(xml).not.toContain("<Play>");
  });

  it("playback rejects invalid signatures", async () => {
    const response = await signed(
      preflightPlayback,
      "/api/twilio/voice-preflight/playback",
      { CallSid: "CApreflight9", AccountSid: ACCOUNT, RecordingUrl: RECORDING },
      "nope",
    );
    expect(response.status).toBe(403);
  });

  it("builders never emit a dial verb", () => {
    for (const xml of [
      buildPreflightEntryTwiml(),
      buildPreflightPlaybackTwiml(RECORDING),
      buildPreflightEndTwiml("silent"),
      buildPreflightEndTwiml("disabled"),
    ]) {
      expect(xml).not.toContain("<Dial");
    }
    expect(isTrustedPreflightRecordingUrl(RECORDING, ACCOUNT)).toBe(true);
    expect(isTrustedPreflightRecordingUrl("https://evil.example.com/x", ACCOUNT)).toBe(false);
    expect(isTrustedPreflightRecordingUrl(undefined, ACCOUNT)).toBe(false);
    expect(isTrustedPreflightRecordingUrl(RECORDING, "")).toBe(false);
  });
});
