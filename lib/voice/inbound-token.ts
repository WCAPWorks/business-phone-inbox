import twilio from "twilio";
import { BusinessError } from "@/lib/business/access";
import { getWorkspaceSettings } from "@/lib/business/settings";
import { getEnv, isVoiceEnabled } from "@/lib/env";
import { getRuntimeTelecomConfig, canRuntimeMintInboundVoiceToken } from "@/lib/twilio/runtime-config";
import { voiceIdentityForUser } from "@/lib/voice/token";

/**
 * The ONLY place an inbound-capable VoiceGrant is minted. tests/voice-guard
 * enforces that `incomingAllow: true` appears nowhere else: outbound tokens
 * (lib/voice/token.ts) stay outbound-only, and this builder is gated on the
 * workspace voice mode being explicitly "in_app" by an owner/admin. In
 * "external_receptionist" or "disabled" mode no inbound token is ever made.
 */
export function buildInboundAccessToken(input: {
  accountSid: string;
  apiKeySid: string;
  apiKeySecret: string;
  identity: string;
  ttlSeconds: number;
}): string {
  const token = new twilio.jwt.AccessToken(input.accountSid, input.apiKeySid, input.apiKeySecret, {
    identity: input.identity,
    ttl: input.ttlSeconds,
  });
  token.addGrant(new twilio.jwt.AccessToken.VoiceGrant({ incomingAllow: true }));
  return token.toJwt();
}

export function canMintInboundVoiceToken(
  voiceMode: string | null | undefined,
  env: ReturnType<typeof getEnv>,
): boolean {
  return (
    voiceMode === "in_app" &&
    isVoiceEnabled(env) &&
    Boolean(env.TWILIO_ACCOUNT_SID && env.TWILIO_VOICE_API_KEY_SID && env.TWILIO_VOICE_API_KEY_SECRET)
  );
}

export async function mintInboundVoiceToken(input: {
  user: { id: string; email: string };
  businessId: string;
}): Promise<{ token: string; expiresAt: string; incomingEnabled: boolean }> {
  const env = getEnv();
  const config = await getRuntimeTelecomConfig();
  const settings = await getWorkspaceSettings(input.businessId);
  if (settings.voiceMode !== "in_app") {
    throw new BusinessError(403, "VOICE_INBOUND_DISABLED", "Incoming browser calls are turned off for this business.");
  }
  if (!config.voiceEnabled) {
    throw new BusinessError(403, "VOICE_DISABLED", "Phone calling is turned off.");
  }
  if (!canRuntimeMintInboundVoiceToken(settings.voiceMode, config)) {
    throw new BusinessError(503, "VOICE_NOT_CONFIGURED", "Phone calling isn't finished setting up yet.");
  }
  const token = buildInboundAccessToken({
    accountSid: config.accountSid!,
    apiKeySid: config.voiceApiKeySid!,
    apiKeySecret: config.voiceApiKeySecret!,
    identity: voiceIdentityForUser(input.user.id),
    ttlSeconds: env.TWILIO_VOICE_TOKEN_TTL_SECONDS,
  });
  return {
    token,
    expiresAt: new Date(Date.now() + env.TWILIO_VOICE_TOKEN_TTL_SECONDS * 1000).toISOString(),
    incomingEnabled: true,
  };
}
