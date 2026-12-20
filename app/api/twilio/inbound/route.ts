import { after } from "next/server";
import { EMPTY_TWIML } from "@/lib/constants";
import { logWarn } from "@/lib/logging";
import { handleInboundSms } from "@/lib/messages/inbound";
import { assertWebhookRateLimit, RateLimitError } from "@/lib/security/rate-limit";
import {
  assertExpectedAccountAsync,
  parseFormParams,
  validateTwilioSignatureAsync,
  webhookUrl,
} from "@/lib/twilio/validate";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

function twiml(status = 200) {
  return new Response(EMPTY_TWIML, {
    status,
    headers: { "Content-Type": "text/xml; charset=utf-8", "Cache-Control": "no-store" },
  });
}

export async function POST(request: Request) {
  const raw = await request.text();
  const params = parseFormParams(new URLSearchParams(raw));
  // Throttle before signature validation and DB work so floods cost ~nothing.
  // The signature check below stays fail-closed for every admitted request.
  try {
    assertWebhookRateLimit({ route: "inbound", request, sid: params.MessageSid ?? null });
  } catch (error) {
    if (error instanceof RateLimitError) {
      return new Response("Too Many Requests", { status: 429, headers: { "Retry-After": "60" } });
    }
    throw error;
  }
  const signature = request.headers.get("x-twilio-signature");
  const valid = await validateTwilioSignatureAsync({
    signature,
    url: webhookUrl("/api/twilio/inbound"),
    params,
  });
  if (!valid) {
    logWarn("twilio.inbound.invalid_signature", {});
    return new Response("Forbidden", { status: 403 });
  }
  try {
    await assertExpectedAccountAsync(params);
  } catch {
    return new Response("Forbidden", { status: 403 });
  }
  try {
    await handleInboundSms(params, after);
    return twiml(200);
  } catch (error) {
    const status = (error as { status?: number }).status ?? 500;
    if (status >= 500) {
      logWarn("twilio.inbound.persist_failed", { status });
      return new Response("Unavailable", { status: 503 });
    }
    return new Response("Bad Request", { status });
  }
}

export async function GET() {
  return new Response("Method Not Allowed", { status: 405 });
}
