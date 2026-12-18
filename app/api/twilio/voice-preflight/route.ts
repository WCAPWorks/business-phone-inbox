import { logWarn } from "@/lib/logging";
import { assertWebhookRateLimit, RateLimitError } from "@/lib/security/rate-limit";
import {
  assertExpectedAccount,
  parseFormParams,
  validateTwilioSignature,
  webhookUrl,
} from "@/lib/twilio/validate";
import { isVoiceEnabled } from "@/lib/env";
import { buildPreflightEndTwiml, buildPreflightEntryTwiml } from "@/lib/voice/preflight-twiml";

export const dynamic = "force-dynamic";

function twiml(body: string) {
  return new Response(body, {
    status: 200,
    headers: { "Content-Type": "text/xml; charset=utf-8", "Cache-Control": "no-store" },
  });
}

/**
 * Voice URL of the dedicated `OBP_PREFLIGHT` TwiML app. Twilio
 * POSTs here when a preflight SDK test call connects (no To/ObpCallId).
 * Answers with a record/playback self-test loop, never a <Dial>, never a
 * calls-table write. Only Twilio's signed requests are honored.
 */
export async function POST(request: Request) {
  const raw = await request.text();
  const params = parseFormParams(new URLSearchParams(raw));
  try {
    assertWebhookRateLimit({ route: "voice-preflight", request, sid: params.CallSid ?? null });
  } catch (error) {
    if (error instanceof RateLimitError) {
      return new Response("Too Many Requests", { status: 429, headers: { "Retry-After": "60" } });
    }
    throw error;
  }
  const signature = request.headers.get("x-twilio-signature");
  const valid = validateTwilioSignature({
    signature,
    url: webhookUrl("/api/twilio/voice-preflight"),
    params,
  });
  if (!valid) {
    logWarn("twilio.voice-preflight.invalid_signature", {});
    return new Response("Forbidden", { status: 403 });
  }
  try {
    assertExpectedAccount(params);
  } catch {
    return new Response("Forbidden", { status: 403 });
  }
  if (!isVoiceEnabled()) {
    logWarn("voice.preflight.disabled", {});
    return twiml(buildPreflightEndTwiml("disabled"));
  }
  return twiml(buildPreflightEntryTwiml());
}

export async function GET() {
  return new Response("Method Not Allowed", { status: 405 });
}
