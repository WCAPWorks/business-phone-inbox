import { logWarn } from "@/lib/logging";
import { assertWebhookRateLimit, RateLimitError } from "@/lib/security/rate-limit";
import { assertExpectedAccountAsync, parseFormParams, validateTwilioSignatureAsync, webhookUrl } from "@/lib/twilio/validate";
import { saveVoicemailFromCallback } from "@/lib/voice/voicemail";

export const dynamic = "force-dynamic";

/**
 * Voicemail recording callback (<Record> action + recordingStatusCallback).
 * Signature-verified; deduplicated by RecordingSid in the save path.
 */
export async function POST(request: Request) {
  const raw = await request.text();
  const params = parseFormParams(new URLSearchParams(raw));
  try {
    assertWebhookRateLimit({ route: "voicemail-status", request, sid: params.CallSid ?? null });
  } catch (error) {
    if (error instanceof RateLimitError) {
      return new Response("Too Many Requests", { status: 429, headers: { "Retry-After": "60" } });
    }
    throw error;
  }
  const valid = await validateTwilioSignatureAsync({
    signature: request.headers.get("x-twilio-signature"),
    url: webhookUrl("/api/twilio/voicemail-status"),
    params,
  });
  if (!valid) {
    logWarn("twilio.voicemail-status.invalid_signature", {});
    return new Response("Forbidden", { status: 403 });
  }
  try {
    await assertExpectedAccountAsync(params);
  } catch {
    return new Response("Forbidden", { status: 403 });
  }
  await saveVoicemailFromCallback(params);
  return new Response("", { status: 200, headers: { "Cache-Control": "no-store" } });
}

export async function GET() {
  return new Response("Method Not Allowed", { status: 405 });
}
