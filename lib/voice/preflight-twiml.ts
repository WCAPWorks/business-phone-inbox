import twilio from "twilio";
import { getRuntimeTelecomConfig } from "@/lib/twilio/runtime-config";
import { webhookUrl } from "@/lib/twilio/validate";

export function preflightPlaybackUrl() {
  return webhookUrl("/api/twilio/voice-preflight/playback");
}

/**
 * Entry TwiML for the dedicated `OBP_PREFLIGHT` TwiML app. The
 * preflight SDK test call connects here with no To/ObpCallId params; we ask
 * the operator to speak for five seconds, then hand the capture to the
 * playback endpoint. Never dials, never reads customer data, never touches
 * the calls table.
 */
export function buildPreflightEntryTwiml(): string {
  const response = new twilio.twiml.VoiceResponse();
  response.say(
    { voice: "alice" },
    "This is a call quality test. After the tone, please speak for five seconds.",
  );
  response.record({
    maxLength: 5,
    playBeep: true,
    trim: "do-not-trim",
    action: preflightPlaybackUrl(),
    method: "POST",
  });
  response.say({ voice: "alice" }, "We did not hear you. Test complete. Goodbye.");
  response.hangup();
  return response.toString();
}

/**
 * Only ever play back a Twilio-hosted recording that belongs to this
 * account. The playback endpoint must never fetch an arbitrary caller- or
 * request-supplied URL.
 */
export function isTrustedPreflightRecordingUrl(value: string | undefined, accountSid: string): boolean {
  if (!value || !accountSid) return false;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  if (parsed.hostname !== "api.twilio.com") return false;
  return parsed.pathname.startsWith(`/2010-04-01/Accounts/${accountSid}/Recordings/`);
}

/**
 * Play the captured recording back once so the operator can LISTEN to their
 * own SDK media path, then hold the call open with silence so the SDK keeps
 * collecting network samples before it ends the test. The SDK completes the
 * test when the call disconnects.
 */
export function buildPreflightPlaybackTwiml(recordingUrl: string): string {
  const response = new twilio.twiml.VoiceResponse();
  response.say({ voice: "alice" }, "Playing back your voice. Listen carefully.");
  response.play({}, recordingUrl);
  response.pause({ length: 20 });
  response.say({ voice: "alice" }, "Test complete. Goodbye.");
  response.hangup();
  return response.toString();
}

/** Clean termination when there is nothing (safe) to play back. */
export function buildPreflightEndTwiml(reason: "silent" | "disabled"): string {
  const response = new twilio.twiml.VoiceResponse();
  response.say(
    { voice: "alice" },
    reason === "disabled" ? "Voice calling is turned off. Goodbye." : "Test complete. Goodbye.",
  );
  response.hangup();
  return response.toString();
}

export async function preflightExpectedAccountSid(): Promise<string | undefined> {
  return (await getRuntimeTelecomConfig()).accountSid ?? undefined;
}
