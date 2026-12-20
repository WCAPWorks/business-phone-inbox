import { EMPTY_TWIML } from "@/lib/constants";
import { logWarn } from "@/lib/logging";
import { assertWebhookRateLimit, RateLimitError } from "@/lib/security/rate-limit";
import { assertExpectedAccountAsync, parseFormParams, validateTwilioSignatureAsync, webhookUrl } from "@/lib/twilio/validate";
import { applyCellularStatus } from "@/lib/voice/cellular";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const url = new URL(request.url);
  const id = url.searchParams.get("id");
  const kind = url.searchParams.get("kind");
  if (!id || !kind || !["operator", "customer", "conference"].includes(kind) || url.searchParams.size !== 2 || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) return new Response("Not Found", { status: 404 });
  const params = parseFormParams(new URLSearchParams(await request.text()));
  try {
    assertWebhookRateLimit({ route: "cellular-status", request, sid: params.CallSid || params.ConferenceSid || null });
  } catch (error) {
    if (error instanceof RateLimitError) return new Response("Too Many Requests", { status: 429 });
    throw error;
  }
  if (!(await validateTwilioSignatureAsync({ signature: request.headers.get("x-twilio-signature"), url: `${webhookUrl("/api/twilio/cellular-status")}?id=${encodeURIComponent(id)}&kind=${kind}`, params }))) return new Response("Forbidden", { status: 403 });
  try {
    await assertExpectedAccountAsync(params);
    await applyCellularStatus(id, kind as "operator" | "customer" | "conference", params);
    return new Response(EMPTY_TWIML, { status: 200, headers: { "Content-Type": "text/xml; charset=utf-8", "Cache-Control": "no-store" } });
  } catch {
    logWarn("twilio.cellular-status.failed", { callId: id });
    return new Response("Unavailable", { status: 503 });
  }
}
