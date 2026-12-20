import { EMPTY_TWIML } from "@/lib/constants";
import { logWarn } from "@/lib/logging";
import { applyStatusCallback } from "@/lib/messages/status-callback";
import { assertWebhookRateLimit, RateLimitError } from "@/lib/security/rate-limit";
import { assertExpectedAccountAsync, parseFormParams, validateTwilioSignatureAsync, webhookUrl } from "@/lib/twilio/validate";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const raw = await request.text();
  const params = parseFormParams(new URLSearchParams(raw));
  // Throttle before signature validation and DB work so floods cost ~nothing.
  // The signature check below stays fail-closed for every admitted request.
  try {
    assertWebhookRateLimit({
      route: "status",
      request,
      sid: params.MessageSid || params.SmsSid || null,
    });
  } catch (error) {
    if (error instanceof RateLimitError) {
      return new Response("Too Many Requests", { status: 429, headers: { "Retry-After": "60" } });
    }
    throw error;
  }
  const signature = request.headers.get("x-twilio-signature");
  const valid = await validateTwilioSignatureAsync({
    signature,
    url: webhookUrl("/api/twilio/status"),
    params,
  });
  if (!valid) {
    logWarn("twilio.status.invalid_signature", {});
    return new Response("Forbidden", { status: 403 });
  }
  try {
    await assertExpectedAccountAsync(params);
  } catch {
    return new Response("Forbidden", { status: 403 });
  }
  try {
    await applyStatusCallback(params);
    return new Response(EMPTY_TWIML, {
      status: 200,
      headers: { "Content-Type": "text/xml; charset=utf-8", "Cache-Control": "no-store" },
    });
  } catch {
    logWarn("twilio.status.failed", {});
    return new Response("Unavailable", { status: 503 });
  }
}

export async function GET() {
  return new Response("Method Not Allowed", { status: 405 });
}
