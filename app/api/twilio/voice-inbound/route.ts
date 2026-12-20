import { logWarn } from "@/lib/logging";
import { assertWebhookRateLimit, RateLimitError } from "@/lib/security/rate-limit";
import { assertExpectedAccountAsync, parseFormParams, validateTwilioSignatureAsync, webhookUrl } from "@/lib/twilio/validate";
import { buildInboundTwiml } from "@/lib/voice/inbound";
import { EMPTY_TWIML } from "@/lib/constants";

export const dynamic = "force-dynamic";

function twiml(body: string) {
  return new Response(body, {
    status: 200,
    headers: { "Content-Type": "text/xml; charset=utf-8", "Cache-Control": "no-store" },
  });
}

/**
 * Inbound Voice webhook (TwiML App Voice URL or phone-number Voice URL when
 * the operator explicitly enables in-app incoming calling). Signature is
 * always verified. This route only answers: it never changes any Twilio
 * resource. In external_receptionist/disabled mode it returns empty TwiML.
 */
export async function POST(request: Request) {
  const raw = await request.text();
  const params = parseFormParams(new URLSearchParams(raw));
  try {
    assertWebhookRateLimit({ route: "voice-inbound", request, sid: params.CallSid ?? null });
  } catch (error) {
    if (error instanceof RateLimitError) {
      return new Response("Too Many Requests", { status: 429, headers: { "Retry-After": "60" } });
    }
    throw error;
  }
  const valid = await validateTwilioSignatureAsync({
    signature: request.headers.get("x-twilio-signature"),
    url: webhookUrl("/api/twilio/voice-inbound"),
    params,
  });
  if (!valid) {
    logWarn("twilio.voice-inbound.invalid_signature", {});
    return new Response("Forbidden", { status: 403 });
  }
  try {
    await assertExpectedAccountAsync(params);
  } catch {
    return new Response("Forbidden", { status: 403 });
  }
  const from = params.From;
  const to = params.To;
  const callSid = params.CallSid;
  if (!from || !to || !callSid) return twiml(EMPTY_TWIML);
  const body = await buildInboundTwiml({ fromE164: from, toE164: to, callSid });
  return twiml(body);
}

export async function GET() {
  return new Response("Method Not Allowed", { status: 405 });
}
