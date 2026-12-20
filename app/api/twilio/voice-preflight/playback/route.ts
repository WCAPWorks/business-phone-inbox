import { logWarn } from "@/lib/logging";
import { assertWebhookRateLimit, RateLimitError } from "@/lib/security/rate-limit";
import {
  assertExpectedAccountAsync,
  parseFormParams,
  validateTwilioSignatureAsync,
  webhookUrl,
} from "@/lib/twilio/validate";
import { getRuntimeTelecomConfig } from "@/lib/twilio/runtime-config";
import {
  buildPreflightEndTwiml,
  buildPreflightPlaybackTwiml,
  isTrustedPreflightRecordingUrl,
  preflightExpectedAccountSid,
} from "@/lib/voice/preflight-twiml";

export const dynamic = "force-dynamic";

function twiml(body: string) {
  return new Response(body, {
    status: 200,
    headers: { "Content-Type": "text/xml; charset=utf-8", "Cache-Control": "no-store" },
  });
}

/**
 * `<Record>` action target for the preflight self-test. Plays Twilio's own
 * `RecordingUrl` back once, then holds the call open with silence so the SDK
 * keeps collecting samples. Only signed Twilio requests are honored, and only
 * Twilio-hosted recordings for this account are ever played.
 */
export async function POST(request: Request) {
  const raw = await request.text();
  const params = parseFormParams(new URLSearchParams(raw));
  try {
    assertWebhookRateLimit({ route: "voice-preflight-playback", request, sid: params.CallSid ?? null });
  } catch (error) {
    if (error instanceof RateLimitError) {
      return new Response("Too Many Requests", { status: 429, headers: { "Retry-After": "60" } });
    }
    throw error;
  }
  const signature = request.headers.get("x-twilio-signature");
  const valid = await validateTwilioSignatureAsync({
    signature,
    url: webhookUrl("/api/twilio/voice-preflight/playback"),
    params,
  });
  if (!valid) {
    logWarn("twilio.voice-preflight-playback.invalid_signature", {});
    return new Response("Forbidden", { status: 403 });
  }
  try {
    await assertExpectedAccountAsync(params);
  } catch {
    return new Response("Forbidden", { status: 403 });
  }
  const config = await getRuntimeTelecomConfig();
  if (!config.voiceEnabled) {
    logWarn("voice.preflight.disabled", {});
    return twiml(buildPreflightEndTwiml("disabled"));
  }
  const accountSid = await preflightExpectedAccountSid();
  const recordingUrl = params.RecordingUrl;
  if (!accountSid || !isTrustedPreflightRecordingUrl(recordingUrl, accountSid)) {
    logWarn("voice.preflight.untrusted_recording", {});
    return twiml(buildPreflightEndTwiml("silent"));
  }
  return twiml(buildPreflightPlaybackTwiml(recordingUrl!));
}

export async function GET() {
  return new Response("Method Not Allowed", { status: 405 });
}
