import { getEnv } from "@/lib/env";
import { assertPreflightRateLimit, RateLimitError } from "@/lib/security/rate-limit";
import { getRuntimeTelecomConfig, isRuntimeVoiceConfigured } from "@/lib/twilio/runtime-config";
import { buildVoiceAccessToken, voiceIdentityForUser } from "@/lib/voice/token";

export type MintPreflightTokenResult =
  | { ok: true; token: string; expiresAt: string }
  | { ok: false; error: string; code: string; status: number };

/**
 * Mint a short-lived token for an operator-run preflight network/device
 * self-test (`Device.runPreflight()` / `voice.runPreflight()`). No calls row,
 * no rate-limit consumption: the preflight test call never touches the PSTN.
 * Still gated by the kill switch and voice configuration like every other
 * voice feature.
 *
 * The grant MUST use the dedicated `OBP_PREFLIGHT` TwiML app, whose
 * Voice URL runs the record/playback loop at `/api/twilio/voice-preflight`.
 * The production outbound app (`/api/twilio/voice-outbound`) requires To +
 * ObpCallId and <Reject>s anything else, which surfaces to the SDK as
 * Twilio error 31404, that is why the two SIDs must never collapse.
 */
export async function mintPreflightToken(user: { id: string; email: string }): Promise<MintPreflightTokenResult> {
  const env = getEnv();
  const config = await getRuntimeTelecomConfig();
  if (!config.voiceEnabled) {
    return { ok: false, error: "Phone calling is turned off.", code: "VOICE_DISABLED", status: 403 };
  }
  if (!isRuntimeVoiceConfigured(config) || !config.accountSid) {
    return { ok: false, error: "Phone calling isn't finished setting up yet.", code: "VOICE_NOT_CONFIGURED", status: 503 };
  }
  const preflightAppSid = config.voicePreflightTwimlAppSid;
  if (!preflightAppSid) {
    return {
      ok: false,
      error: "The call-quality test is not configured yet.",
      code: "PREFLIGHT_NOT_CONFIGURED",
      status: 503,
    };
  }
  if (preflightAppSid === config.voiceTwimlAppSid) {
    return {
      ok: false,
      error: "The call-quality test is misconfigured.",
      code: "PREFLIGHT_MISCONFIGURED",
      status: 503,
    };
  }
  try {
    await assertPreflightRateLimit(user.id);
  } catch (error) {
    if (error instanceof RateLimitError) {
      return { ok: false, error: error.message, code: "RATE_LIMIT", status: 429 };
    }
    throw error;
  }
  const ttlSeconds = Math.min(env.TWILIO_VOICE_TOKEN_TTL_SECONDS, 600);
  return {
    ok: true,
    token: buildVoiceAccessToken({
      accountSid: config.accountSid,
      apiKeySid: config.voiceApiKeySid!,
      apiKeySecret: config.voiceApiKeySecret!,
      identity: voiceIdentityForUser(user.id),
      twimlAppSid: preflightAppSid,
      ttlSeconds,
    }),
    expiresAt: new Date(Date.now() + ttlSeconds * 1000).toISOString(),
  };
}
