import { logWarn } from "@/lib/logging";
import { assertWebhookRateLimit, RateLimitError } from "@/lib/security/rate-limit";
import {
  assertExpectedAccount,
  parseFormParams,
  validateTwilioSignature,
  webhookUrl,
} from "@/lib/twilio/validate";
import { isVoiceEnabled } from "@/lib/env";
import { buildOutboundDialTwiml, buildRejectTwiml, claimDialForCall } from "@/lib/voice/twiml";

export const dynamic = "force-dynamic";

function twiml(body: string) {
  return new Response(body, {
    status: 200,
    headers: { "Content-Type": "text/xml; charset=utf-8", "Cache-Control": "no-store" },
  });
}

/**
 * TwiML App Voice URL for operator-placed calls. Twilio POSTs here when the
 * browser SDK connects; we answer with <Dial> to the call's own conversation
 * number, or <Reject> for anything unexpected (never billed, never dialed).
 */
export async function POST(request: Request) {
  const raw = await request.text();
  const params = parseFormParams(new URLSearchParams(raw));
  try {
    assertWebhookRateLimit({ route: "voice-outbound", request, sid: params.CallSid ?? null });
  } catch (error) {
    if (error instanceof RateLimitError) {
      return new Response("Too Many Requests", { status: 429, headers: { "Retry-After": "60" } });
    }
    throw error;
  }
  const signature = request.headers.get("x-twilio-signature");
  const valid = validateTwilioSignature({
    signature,
    url: webhookUrl("/api/twilio/voice-outbound"),
    params,
  });
  if (!valid) {
    logWarn("twilio.voice-outbound.invalid_signature", {});
    return new Response("Forbidden", { status: 403 });
  }
  try {
    assertExpectedAccount(params);
  } catch {
    return new Response("Forbidden", { status: 403 });
  }
  // Defense in depth: flipping the kill switch stops new dials even for
  // tokens minted moments earlier.
  if (!isVoiceEnabled()) {
    logWarn("voice.outbound.disabled", {});
    return twiml(buildRejectTwiml());
  }
  const parentSid = params.CallSid;
  const to = params.To;
  const clientCallId = params.ObpCallId;
  if (!parentSid || !to || !clientCallId) {
    logWarn("voice.outbound.missing_params", {});
    return twiml(buildRejectTwiml());
  }
  const claimed = await claimDialForCall({ clientCallId, parentSid, to });
  if (!claimed.ok) {
    return twiml(buildRejectTwiml());
  }
  return twiml(buildOutboundDialTwiml({ toE164: claimed.toE164, callerId: claimed.callerId }));
}

export async function GET() {
  return new Response("Method Not Allowed", { status: 405 });
}
