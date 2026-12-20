import twilio from "twilio";
import { resolveInboundBusinessByPhone } from "@/lib/business/access";
import { getEnv } from "@/lib/env";
import { getRuntimeTelecomConfig } from "@/lib/twilio/runtime-config";

export type TwilioFormParams = Record<string, string>;

export function webhookUrl(
  path:
    | ""
    | "/api/twilio/inbound"
    | "/api/twilio/status"
    | "/api/twilio/campaign-status"
    | "/api/twilio/voice-outbound"
    | "/api/twilio/voice-status"
    | "/api/twilio/voice-preflight"
    | "/api/twilio/voice-preflight/playback"
    | "/api/twilio/cellular-status"
    | "/api/twilio/voice-inbound"
    | "/api/twilio/voicemail-status",
) {
  const env = getEnv();
  const base = (env.TWILIO_WEBHOOK_BASE_URL ?? env.APP_ORIGIN).replace(/\/$/, "");
  return `${base}${path}`;
}

export function parseFormParams(body: URLSearchParams): TwilioFormParams {
  const params: TwilioFormParams = {};
  for (const [key, value] of body.entries()) {
    params[key] = value;
  }
  return params;
}

export function validateTwilioSignature(input: {
  signature: string | null;
  url: string;
  params: TwilioFormParams;
}): boolean {
  const env = getEnv();
  if (!env.TWILIO_AUTH_TOKEN) return false;
  if (!input.signature) return false;
  return twilio.validateRequest(env.TWILIO_AUTH_TOKEN, input.signature, input.url, input.params);
}

/**
 * Validates X-Twilio-Signature against the active runtime auth token (env or
 * encrypted DB config). Retries once bypassing the 5s cache on mismatch so
 * credential rotations never drop legitimate webhooks.
 */
export async function validateTwilioSignatureAsync(input: {
  signature: string | null;
  url: string;
  params: TwilioFormParams;
}): Promise<boolean> {
  if (!input.signature) return false;
  const first = await getRuntimeTelecomConfig();
  if (first.authToken && twilio.validateRequest(first.authToken, input.signature, input.url, input.params)) {
    return true;
  }
  if (first.source === "env") return false;
  const refreshed = await getRuntimeTelecomConfig({ bypassCache: true });
  if (!refreshed.authToken) return false;
  return twilio.validateRequest(refreshed.authToken, input.signature, input.url, input.params);
}

export function assertExpectedAccount(params: TwilioFormParams) {
  const env = getEnv();
  if (!env.TWILIO_ACCOUNT_SID) return;
  if (params.AccountSid && params.AccountSid !== env.TWILIO_ACCOUNT_SID) {
    throw Object.assign(new Error("Unexpected AccountSid."), { status: 403 });
  }
}

export async function assertExpectedAccountAsync(params: TwilioFormParams) {
  const config = await getRuntimeTelecomConfig();
  if (!config.accountSid) return;
  if (params.AccountSid && params.AccountSid !== config.accountSid) {
    throw Object.assign(new Error("Unexpected AccountSid."), { status: 403 });
  }
}

export async function assertExpectedToNumber(params: TwilioFormParams) {
  await resolveInboundBusinessByPhone(params.To ?? "");
}

export function inboundMedia(params: TwilioFormParams) {
  const count = Number(params.NumMedia ?? "0");
  if (!Number.isFinite(count) || count <= 0) return { numMedia: 0, media: [] as Array<{ contentType: string; index: number }> };
  const media: Array<{ contentType: string; index: number }> = [];
  for (let i = 0; i < Math.min(count, 10); i += 1) {
    media.push({
      index: i,
      contentType: params[`MediaContentType${i}`] ?? "application/octet-stream",
    });
  }
  return { numMedia: count, media };
}
