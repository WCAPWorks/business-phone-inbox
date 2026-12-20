import { eq } from "drizzle-orm";
import { installationTelecomConfig } from "@/db/schema";
import { getDb } from "@/lib/db";
import { getEnv, rawEnvBooleanOverride, registerEnvResetListener } from "@/lib/env";
import {
  CredentialVaultError,
  decryptCredential,
  getCredentialVaultStatus,
  maskSid,
  type CredentialVaultStatus,
} from "@/lib/security/credential-vault";

/**
 * Single source of truth for resolved Twilio runtime configuration used by
 * BOTH the web application and the background worker.
 *
 * Deterministic precedence:
 * 1. Environment-managed ("env"): If ANY core TWILIO_* credential variable is
 *    set in the process environment, ALL Twilio credentials resolve exclusively
 *    from process.env. Existing v1.1.x installs remain 100% unchanged.
 * 2. App-managed ("app"): When no core env Twilio credentials exist and a row
 *    is saved in `installation_telecom_config`, credentials decrypt via
 *    OBP_CREDENTIALS_KEY (fail-closed if key is missing/invalid).
 *    Kill switches use an explicit env override if set, otherwise DB booleans
 *    (defaulting to false).
 * 3. Unconfigured ("unconfigured"): No credentials, all live/voice flags false.
 */

export type TelecomConfigSource = "env" | "app" | "unconfigured";

export type RuntimeTelecomConfig = {
  source: TelecomConfigSource;
  accountSid: string | null;
  accountFriendlyName: string | null;
  accountType: string | null;
  accountStatus: string | null;
  authToken: string | null;
  apiKeySid: string | null;
  apiKeySecret: string | null;
  voiceApiKeySid: string | null;
  voiceApiKeySecret: string | null;
  voiceTwimlAppSid: string | null;
  voicePreflightTwimlAppSid: string | null;
  messagingServiceSid: string | null;
  liveSendEnabled: boolean;
  voiceEnabled: boolean;
  allowNewOutbound: boolean;
  allowLiveSmsCampaigns: boolean;
  managedResources: Record<string, unknown> | null;
  keyVersion: number | null;
  vaultError: { code: CredentialVaultError["code"]; message: string } | null;
  lastVerifiedAt: string | null;
  lastVerificationResult: Record<string, unknown> | null;
  overrides: {
    liveSendEnabled: boolean;
    voiceEnabled: boolean;
    allowNewOutbound: boolean;
    allowLiveSmsCampaigns: boolean;
  };
};

export type MaskedTelecomSummary = {
  source: TelecomConfigSource;
  credentialsConfigured: boolean;
  voiceConfigured: boolean;
  accountSidMasked: string | null;
  accountFriendlyName: string | null;
  accountType: string | null;
  accountStatus: string | null;
  hasAuthToken: boolean;
  apiKeySidMasked: string | null;
  hasApiKeySecret: boolean;
  voiceApiKeySidMasked: string | null;
  hasVoiceApiKeySecret: boolean;
  voiceTwimlAppSidMasked: string | null;
  voicePreflightTwimlAppSidMasked: string | null;
  messagingServiceSidMasked: string | null;
  liveSendEnabled: boolean;
  voiceEnabled: boolean;
  allowNewOutbound: boolean;
  allowLiveSmsCampaigns: boolean;
  vault: CredentialVaultStatus;
  vaultError: { code: CredentialVaultError["code"]; message: string } | null;
  keyVersion: number | null;
  lastVerifiedAt: string | null;
  overrides: RuntimeTelecomConfig["overrides"];
  webhookBaseUrl: string;
};

const CACHE_TTL_MS = 5_000;
let cachedConfig: { value: RuntimeTelecomConfig; expiresAt: number } | null = null;

export function invalidateRuntimeTelecomConfigCache() {
  cachedConfig = null;
}

registerEnvResetListener(() => {
  cachedConfig = null;
});

export function hasEnvTwilioCredentials(env = getEnv()): boolean {
  return Boolean(
    env.TWILIO_ACCOUNT_SID?.trim() ||
    env.TWILIO_AUTH_TOKEN?.trim() ||
    env.TWILIO_API_KEY_SID?.trim() ||
    env.TWILIO_API_KEY_SECRET?.trim() ||
    env.TWILIO_VOICE_API_KEY_SID?.trim() ||
    env.TWILIO_VOICE_API_KEY_SECRET?.trim() ||
    env.TWILIO_VOICE_TWIML_APP_SID?.trim(),
  );
}

export function getCanonicalWebhookBaseUrl(): string {
  const env = getEnv();
  return (env.TWILIO_WEBHOOK_BASE_URL || env.APP_ORIGIN).replace(/\/$/, "");
}

function resolveEnvModeConfig(): RuntimeTelecomConfig {
  const env = getEnv();
  return {
    source: "env",
    accountSid: env.TWILIO_ACCOUNT_SID?.trim() || null,
    accountFriendlyName: null,
    accountType: null,
    accountStatus: null,
    authToken: env.TWILIO_AUTH_TOKEN?.trim() || null,
    apiKeySid: env.TWILIO_API_KEY_SID?.trim() || null,
    apiKeySecret: env.TWILIO_API_KEY_SECRET?.trim() || null,
    voiceApiKeySid: env.TWILIO_VOICE_API_KEY_SID?.trim() || null,
    voiceApiKeySecret: env.TWILIO_VOICE_API_KEY_SECRET?.trim() || null,
    voiceTwimlAppSid: env.TWILIO_VOICE_TWIML_APP_SID?.trim() || null,
    voicePreflightTwimlAppSid: env.TWILIO_VOICE_PREFLIGHT_TWIML_APP_SID?.trim() || null,
    messagingServiceSid: env.TWILIO_MESSAGING_SERVICE_SID?.trim() || null,
    liveSendEnabled: env.TWILIO_LIVE_SEND_ENABLED === true,
    voiceEnabled: env.TWILIO_VOICE_ENABLED === true,
    allowNewOutbound: env.ALLOW_NEW_OUTBOUND === true,
    allowLiveSmsCampaigns: env.ALLOW_LIVE_SMS_CAMPAIGNS === true,
    managedResources: null,
    keyVersion: null,
    vaultError: null,
    lastVerifiedAt: null,
    lastVerificationResult: null,
    overrides: {
      liveSendEnabled: true,
      voiceEnabled: true,
      allowNewOutbound: true,
      allowLiveSmsCampaigns: true,
    },
  };
}

function unconfiguredConfig(): RuntimeTelecomConfig {
  const liveOverride = rawEnvBooleanOverride("TWILIO_LIVE_SEND_ENABLED");
  const voiceOverride = rawEnvBooleanOverride("TWILIO_VOICE_ENABLED");
  const outboundOverride = rawEnvBooleanOverride("ALLOW_NEW_OUTBOUND");
  const campaignOverride = rawEnvBooleanOverride("ALLOW_LIVE_SMS_CAMPAIGNS");
  return {
    source: "unconfigured",
    accountSid: null,
    accountFriendlyName: null,
    accountType: null,
    accountStatus: null,
    authToken: null,
    apiKeySid: null,
    apiKeySecret: null,
    voiceApiKeySid: null,
    voiceApiKeySecret: null,
    voiceTwimlAppSid: null,
    voicePreflightTwimlAppSid: null,
    messagingServiceSid: null,
    liveSendEnabled: false,
    voiceEnabled: false,
    allowNewOutbound: outboundOverride ?? false,
    allowLiveSmsCampaigns: false,
    managedResources: null,
    keyVersion: null,
    vaultError: null,
    lastVerifiedAt: null,
    lastVerificationResult: null,
    overrides: {
      liveSendEnabled: liveOverride !== undefined,
      voiceEnabled: voiceOverride !== undefined,
      allowNewOutbound: outboundOverride !== undefined,
      allowLiveSmsCampaigns: campaignOverride !== undefined,
    },
  };
}

export async function getRuntimeTelecomConfig(options?: { bypassCache?: boolean }): Promise<RuntimeTelecomConfig> {
  const env = getEnv();
  // Env-managed mode always reflects process.env immediately (zero stale cache issues in tests or restarts).
  if (hasEnvTwilioCredentials(env)) {
    return resolveEnvModeConfig();
  }

  if (!options?.bypassCache && cachedConfig && cachedConfig.expiresAt > Date.now()) {
    return cachedConfig.value;
  }

  let row: typeof installationTelecomConfig.$inferSelect | undefined;
  try {
    const db = await getDb();
    [row] = await db
      .select()
      .from(installationTelecomConfig)
      .where(eq(installationTelecomConfig.id, 1))
      .limit(1);
  } catch {
    // Database may not be migrated yet (e.g. during health check or pre-0018).
    return unconfiguredConfig();
  }

  if (!row || !row.accountSid) {
    const value = unconfiguredConfig();
    cachedConfig = { value, expiresAt: Date.now() + CACHE_TTL_MS };
    return value;
  }

  const liveOverride = rawEnvBooleanOverride("TWILIO_LIVE_SEND_ENABLED");
  const voiceOverride = rawEnvBooleanOverride("TWILIO_VOICE_ENABLED");
  const outboundOverride = rawEnvBooleanOverride("ALLOW_NEW_OUTBOUND");
  const campaignOverride = rawEnvBooleanOverride("ALLOW_LIVE_SMS_CAMPAIGNS");

  let authToken: string | null = null;
  let apiKeySecret: string | null = null;
  let voiceApiKeySecret: string | null = null;
  let vaultError: RuntimeTelecomConfig["vaultError"] = null;

  try {
    if (row.encryptedAuthToken) {
      authToken = decryptCredential(row.encryptedAuthToken, "auth_token");
    }
    if (row.encryptedApiKeySecret) {
      apiKeySecret = decryptCredential(row.encryptedApiKeySecret, "api_key_secret");
    }
    if (row.encryptedVoiceApiKeySecret) {
      voiceApiKeySecret = decryptCredential(row.encryptedVoiceApiKeySecret, "voice_api_key_secret");
    }
  } catch (error) {
    if (error instanceof CredentialVaultError) {
      vaultError = { code: error.code, message: error.message };
    } else {
      vaultError = {
        code: "DECRYPTION_FAILED",
        message: "Stored Twilio credentials could not be decrypted.",
      };
    }
    // Fail closed: never expose half-decrypted credentials or allow sends on vault failure.
    authToken = null;
    apiKeySecret = null;
    voiceApiKeySecret = null;
  }

  const value: RuntimeTelecomConfig = {
    source: "app",
    accountSid: row.accountSid,
    accountFriendlyName: row.accountFriendlyName,
    accountType: row.accountType,
    accountStatus: row.accountStatus,
    authToken,
    apiKeySid: row.apiKeySid,
    apiKeySecret,
    voiceApiKeySid: row.voiceApiKeySid,
    voiceApiKeySecret,
    voiceTwimlAppSid: row.voiceTwimlAppSid,
    voicePreflightTwimlAppSid: row.voicePreflightTwimlAppSid,
    messagingServiceSid: row.messagingServiceSid ?? (env.TWILIO_MESSAGING_SERVICE_SID?.trim() || null),
    liveSendEnabled: vaultError ? false : (liveOverride ?? row.liveSendEnabled),
    voiceEnabled: vaultError ? false : (voiceOverride ?? row.voiceEnabled),
    allowNewOutbound: outboundOverride ?? row.allowNewOutbound,
    allowLiveSmsCampaigns: vaultError ? false : (campaignOverride ?? row.allowLiveSmsCampaigns),
    managedResources: row.managedResources ?? null,
    keyVersion: row.keyVersion,
    vaultError,
    lastVerifiedAt: row.lastVerifiedAt ? row.lastVerifiedAt.toISOString() : null,
    lastVerificationResult: row.lastVerificationResult ?? null,
    overrides: {
      liveSendEnabled: liveOverride !== undefined,
      voiceEnabled: voiceOverride !== undefined,
      allowNewOutbound: outboundOverride !== undefined,
      allowLiveSmsCampaigns: campaignOverride !== undefined,
    },
  };

  cachedConfig = { value, expiresAt: Date.now() + CACHE_TTL_MS };
  return value;
}

export function isRuntimeVoiceConfigured(config: RuntimeTelecomConfig): boolean {
  return Boolean(
    config.accountSid &&
    config.voiceApiKeySid &&
    config.voiceApiKeySecret &&
    config.voiceTwimlAppSid,
  );
}

export function canRuntimeMintInboundVoiceToken(
  voiceMode: string | null | undefined,
  config: RuntimeTelecomConfig,
): boolean {
  return (
    voiceMode === "in_app" &&
    config.voiceEnabled &&
    Boolean(config.accountSid && config.voiceApiKeySid && config.voiceApiKeySecret)
  );
}

export async function getMaskedTelecomSummary(): Promise<MaskedTelecomSummary> {
  const config = await getRuntimeTelecomConfig();
  const credentialsConfigured = Boolean(
    config.accountSid &&
    config.authToken &&
    ((config.apiKeySid && config.apiKeySecret) || config.source === "app"),
  );
  return {
    source: config.source,
    credentialsConfigured,
    voiceConfigured: isRuntimeVoiceConfigured(config),
    accountSidMasked: maskSid(config.accountSid),
    accountFriendlyName: config.accountFriendlyName,
    accountType: config.accountType,
    accountStatus: config.accountStatus,
    hasAuthToken: Boolean(config.authToken),
    apiKeySidMasked: maskSid(config.apiKeySid),
    hasApiKeySecret: Boolean(config.apiKeySecret),
    voiceApiKeySidMasked: maskSid(config.voiceApiKeySid),
    hasVoiceApiKeySecret: Boolean(config.voiceApiKeySecret),
    voiceTwimlAppSidMasked: maskSid(config.voiceTwimlAppSid),
    voicePreflightTwimlAppSidMasked: maskSid(config.voicePreflightTwimlAppSid),
    messagingServiceSidMasked: maskSid(config.messagingServiceSid),
    liveSendEnabled: config.liveSendEnabled,
    voiceEnabled: config.voiceEnabled,
    allowNewOutbound: config.allowNewOutbound,
    allowLiveSmsCampaigns: config.allowLiveSmsCampaigns,
    vault: getCredentialVaultStatus(),
    vaultError: config.vaultError,
    keyVersion: config.keyVersion,
    lastVerifiedAt: config.lastVerifiedAt,
    overrides: config.overrides,
    webhookBaseUrl: getCanonicalWebhookBaseUrl(),
  };
}
