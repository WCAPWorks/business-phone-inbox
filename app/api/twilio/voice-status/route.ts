import { inboundFallback } from "@/lib/voice/inbound";
import { EMPTY_TWIML } from "@/lib/constants";
import { logWarn } from "@/lib/logging";
import { assertWebhookRateLimit, RateLimitError } from "@/lib/security/rate-limit";
import { assertExpectedAccountAsync, parseFormParams, validateTwilioSignatureAsync, webhookUrl } from "@/lib/twilio/validate";
import { applyVoiceStatusCallback } from "@/lib/voice/status";

export const dynamic = "force-dynamic";

/**
 * TwiML App StatusCallback + <Dial> action target. Records call progress into
 * the calls table. Always acknowledges validly-signed deliveries so Twilio
 * stops retrying, even for unknown legs.
 */
export async function POST(request: Request) {
  const raw = await request.text();
  const params = parseFormParams(new URLSearchParams(raw));
  try {
    assertWebhookRateLimit({
      route: "voice-status",
      request,
      sid: params.CallSid || params.DialCallSid || null,
    });
  } catch (error) {
    if (error instanceof RateLimitError) {
      return new Response("Too Many Requests", { status: 429, headers: { "Retry-After": "60" } });
    }
    throw error;
  }
  const query = new URL(request.url).search;
  if (query && query !== "?stage=browser" && query !== "?stage=forward") return new Response("Forbidden", { status: 403 });
  const signature = request.headers.get("x-twilio-signature");
  const valid = await validateTwilioSignatureAsync({
    signature,
    url: webhookUrl("/api/twilio/voice-status") + query,
    params,
  });
  if (!valid) {
    logWarn("twilio.voice-status.invalid_signature", {});
    return new Response("Forbidden", { status: 403 });
  }
  try {
    await assertExpectedAccountAsync(params);
  } catch {
    return new Response("Forbidden", { status: 403 });
  }
  try {
    const next = query ? await inboundFallback(params.CallSid, query.slice(7), params.DialCallStatus) : EMPTY_TWIML;
    // An unanswered first leg is not terminal while forwarding.
    if (!next.includes("<Dial")) await applyVoiceStatusCallback(params);
    return new Response(next, {
      status: 200,
      headers: { "Content-Type": "text/xml; charset=utf-8", "Cache-Control": "no-store" },
    });
  } catch {
    logWarn("twilio.voice-status.failed", {});
    return new Response("Unavailable", { status: 503 });
  }
}

export async function GET() {
  return new Response("Method Not Allowed", { status: 405 });
}
