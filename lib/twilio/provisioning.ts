import twilio from "twilio";
import { and, desc, eq, lt, ne } from "drizzle-orm";
import { parsePhoneNumberFromString } from "libphonenumber-js";
import {
  auditEvents,
  businessPhoneNumbers,
  businesses,
  installationState,
  installationTelecomConfig,
  telecomProvisioningSnapshots,
} from "@/db/schema";
import { BusinessError } from "@/lib/business/access";
import { getDb } from "@/lib/db";
import { getEnv } from "@/lib/env";
import { newId, sha256Hex } from "@/lib/crypto";
import { logInfo, logWarn } from "@/lib/logging";
import { normalizeToE164 } from "@/lib/phone";
import {
  CredentialVaultError,
  encryptCredential,
  getPrimaryKeyVersion,
} from "@/lib/security/credential-vault";
import { classifyTwilioError } from "@/lib/twilio/error-classifier";
import {
  getCanonicalWebhookBaseUrl,
  getMaskedTelecomSummary,
  getRuntimeTelecomConfig,
  invalidateRuntimeTelecomConfigCache,
  type MaskedTelecomSummary,
} from "@/lib/twilio/runtime-config";
import { webhookUrl } from "@/lib/twilio/validate";

/**
 * The ONLY module permitted to modify Twilio routing/resources.
 *
 * Hard safety boundaries:
 * - NEVER purchases, creates, ports, transfers, or releases/deletes phone numbers.
 * - Requires an explicit plan + administrator confirmation + live re-read before writes.
 * - Preserves external receptionist / Studio Flow / SIP Trunk / Messaging Service
 *   routing unless explicitly acknowledged by the administrator.
 * - Records previous routing before changes and only rolls back fields still matching
 *   what this app applied (never overwrites subsequent external changes).
 */

export type TwilioClientLike = {
  api: {
    v2010: {
      accounts: (sid: string) => {
        fetch: () => Promise<{ sid: string; friendlyName?: string | null; type?: string | null; status?: string | null }>;
      };
    };
  };
  incomingPhoneNumbers: {
    list: (opts?: { limit?: number }) => Promise<Array<{
      sid: string;
      phoneNumber: string;
      friendlyName?: string | null;
      capabilities?: { sms?: boolean; mms?: boolean; voice?: boolean } | null;
      smsUrl?: string | null;
      smsMethod?: string | null;
      smsApplicationSid?: string | null;
      voiceUrl?: string | null;
      voiceMethod?: string | null;
      voiceApplicationSid?: string | null;
      trunkSid?: string | null;
      statusCallback?: string | null;
    }>>;
    (sid: string): {
      fetch: () => Promise<{
        sid: string;
        phoneNumber: string;
        friendlyName?: string | null;
        capabilities?: { sms?: boolean; mms?: boolean; voice?: boolean } | null;
        smsUrl?: string | null;
        smsMethod?: string | null;
        smsApplicationSid?: string | null;
        voiceUrl?: string | null;
        voiceMethod?: string | null;
        voiceApplicationSid?: string | null;
        trunkSid?: string | null;
        statusCallback?: string | null;
      }>;
      update: (params: Record<string, string | null | undefined>) => Promise<unknown>;
    };
  };
  applications: {
    list: (opts?: { limit?: number }) => Promise<Array<{
      sid: string;
      friendlyName?: string | null;
      voiceUrl?: string | null;
      voiceMethod?: string | null;
      statusCallback?: string | null;
    }>>;
    create: (params: Record<string, string>) => Promise<{ sid: string; friendlyName?: string | null }>;
  };
  newKeys: {
    create: (params: { friendlyName: string }) => Promise<{ sid: string; secret: string }>;
  };
  messaging?: {
    v1?: {
      services?: {
        list: (opts?: { limit?: number }) => Promise<Array<{
          sid: string;
          friendlyName?: string | null;
          inboundRequestUrl?: string | null;
        }>>;
      };
    };
  };
};

type ClientFactory = (auth: { accountSid: string; authToken?: string | null; apiKeySid?: string | null; apiKeySecret?: string | null }) => TwilioClientLike;

let clientFactoryOverride: ClientFactory | null = null;

export function setProvisioningClientFactoryForTests(factory: ClientFactory | null) {
  if (process.env.NODE_ENV === "production") {
    throw new Error("Cannot override provisioning client factory in production.");
  }
  clientFactoryOverride = factory;
}

export function createTwilioClient(auth: {
  accountSid: string;
  authToken?: string | null;
  apiKeySid?: string | null;
  apiKeySecret?: string | null;
}): TwilioClientLike {
  if (clientFactoryOverride) return clientFactoryOverride(auth);
  if (auth.authToken) {
    return twilio(auth.accountSid, auth.authToken) as unknown as TwilioClientLike;
  }
  if (auth.apiKeySid && auth.apiKeySecret) {
    return twilio(auth.apiKeySid, auth.apiKeySecret, { accountSid: auth.accountSid }) as unknown as TwilioClientLike;
  }
  throw new BusinessError(400, "TWILIO_INVALID_CREDENTIALS", "No Twilio credentials are available.");
}

function httpError(status: number, code: string, message: string) {
  return new BusinessError(status, code, message);
}

function assertAccountSidFormat(sid: string) {
  if (!/^AC[0-9a-fA-F]{32}$/.test(sid.trim())) {
    throw httpError(400, "INVALID_TWILIO_SID", "A Twilio Account SID starts with AC followed by 32 letters and numbers.");
  }
}

export type ConnectTwilioAccountInput = {
  accountSid: string;
  authToken: string;
  apiKeySid?: string | null;
  apiKeySecret?: string | null;
  voiceApiKeySid?: string | null;
  voiceApiKeySecret?: string | null;
  actorUserId: string;
  businessId: string;
};

export async function validateAndSaveTwilioAccount(input: ConnectTwilioAccountInput): Promise<{
  summary: MaskedTelecomSummary;
  warnings: string[];
}> {
  const current = await getRuntimeTelecomConfig();
  if (current.source === "env") {
    throw httpError(
      409,
      "ENV_MANAGED",
      "Your Twilio credentials are managed by your hosting environment. Update them there instead of in the app.",
    );
  }

  // Fail closed immediately if encryption key is missing or invalid.
  const keyVersion = getPrimaryKeyVersion();

  const accountSid = input.accountSid.trim();
  const authToken = input.authToken.trim();
  assertAccountSidFormat(accountSid);
  if (authToken.length < 16) {
    throw httpError(400, "TWILIO_INVALID_CREDENTIALS", "Enter the full Auth Token from your Twilio Console dashboard.");
  }

  const client = createTwilioClient({ accountSid, authToken });
  let account: { sid: string; friendlyName?: string | null; type?: string | null; status?: string | null };
  try {
    account = await client.api.v2010.accounts(accountSid).fetch();
  } catch (error) {
    const classified = classifyTwilioError(error);
    throw httpError(classified.httpStatus, classified.code, classified.plain.explanation);
  }

  const status = (account.status ?? "active").toLowerCase();
  if (status === "suspended" || status === "closed") {
    throw httpError(
      403,
      "ACCOUNT_SUSPENDED",
      `This Twilio account is currently ${status}. Check your Twilio Console billing or account notices, then try again.`,
    );
  }

  const warnings: string[] = [];
  const accountType = account.type ?? "Full";
  if (accountType.toLowerCase() === "trial") {
    warnings.push(
      "This is a Twilio free trial account. Trial accounts can only text or call verified personal phone numbers until you upgrade inside Twilio Console.",
    );
  }

  const encAuthToken = encryptCredential(authToken, "auth_token").ciphertext;
  const now = new Date();
  const values: typeof installationTelecomConfig.$inferInsert = {
    id: 1,
    accountSid: account.sid || accountSid,
    accountFriendlyName: account.friendlyName ?? null,
    accountType,
    accountStatus: status,
    encryptedAuthToken: encAuthToken,
    apiKeySid: input.apiKeySid?.trim() || null,
    encryptedApiKeySecret: input.apiKeySecret?.trim()
      ? encryptCredential(input.apiKeySecret.trim(), "api_key_secret").ciphertext
      : null,
    voiceApiKeySid: input.voiceApiKeySid?.trim() || null,
    encryptedVoiceApiKeySecret: input.voiceApiKeySecret?.trim()
      ? encryptCredential(input.voiceApiKeySecret.trim(), "voice_api_key_secret").ciphertext
      : null,
    keyVersion,
    lastVerifiedAt: now,
    lastVerificationResult: {
      credentialsOk: true,
      accountType,
      accountStatus: status,
      checkedAt: now.toISOString(),
    },
    updatedByUserId: input.actorUserId,
    createdAt: now,
    updatedAt: now,
  };

  const db = await getDb();
  await db
    .insert(installationTelecomConfig)
    .values(values)
    .onConflictDoUpdate({
      target: installationTelecomConfig.id,
      set: {
        accountSid: values.accountSid,
        accountFriendlyName: values.accountFriendlyName,
        accountType: values.accountType,
        accountStatus: values.accountStatus,
        encryptedAuthToken: values.encryptedAuthToken,
        ...(input.apiKeySid !== undefined ? { apiKeySid: values.apiKeySid } : {}),
        ...(input.apiKeySecret !== undefined ? { encryptedApiKeySecret: values.encryptedApiKeySecret } : {}),
        ...(input.voiceApiKeySid !== undefined ? { voiceApiKeySid: values.voiceApiKeySid } : {}),
        ...(input.voiceApiKeySecret !== undefined ? { encryptedVoiceApiKeySecret: values.encryptedVoiceApiKeySecret } : {}),
        keyVersion: values.keyVersion,
        lastVerifiedAt: now,
        lastVerificationResult: values.lastVerificationResult,
        updatedByUserId: input.actorUserId,
        updatedAt: now,
      },
    });

  await db.insert(auditEvents).values({
    id: newId(),
    businessId: input.businessId,
    userId: input.actorUserId,
    action: "telecom.credentials_saved",
    targetType: "installation_telecom_config",
    targetId: "1",
    outcome: accountType.toLowerCase(),
    createdAt: now,
  });

  invalidateRuntimeTelecomConfigCache();
  logInfo("telecom.credentials_saved", { businessId: input.businessId, accountType });
  return { summary: await getMaskedTelecomSummary(), warnings };
}

export async function updateAppTelecomFlags(input: {
  businessId: string;
  actorUserId: string;
  liveSendEnabled?: boolean;
  voiceEnabled?: boolean;
  allowNewOutbound?: boolean;
  allowLiveSmsCampaigns?: boolean;
}): Promise<MaskedTelecomSummary> {
  const current = await getRuntimeTelecomConfig();
  if (current.source === "env") {
    throw httpError(
      409,
      "ENV_MANAGED",
      "Your Twilio settings are managed by your hosting environment. Update those flags in your hosting dashboard.",
    );
  }
  if (current.source === "unconfigured") {
    throw httpError(409, "TWILIO_NOT_CONFIGURED", "Connect your Twilio account before turning on texting or calling.");
  }
  if (current.vaultError) {
    throw new CredentialVaultError(503, current.vaultError.code, current.vaultError.message);
  }

  const db = await getDb();
  const now = new Date();
  const patch: Partial<typeof installationTelecomConfig.$inferInsert> = {
    updatedByUserId: input.actorUserId,
    updatedAt: now,
  };
  if (input.liveSendEnabled !== undefined) patch.liveSendEnabled = input.liveSendEnabled;
  if (input.voiceEnabled !== undefined) patch.voiceEnabled = input.voiceEnabled;
  if (input.allowNewOutbound !== undefined) patch.allowNewOutbound = input.allowNewOutbound;
  if (input.allowLiveSmsCampaigns !== undefined) patch.allowLiveSmsCampaigns = input.allowLiveSmsCampaigns;

  await db.update(installationTelecomConfig).set(patch).where(eq(installationTelecomConfig.id, 1));
  await db.insert(auditEvents).values({
    id: newId(),
    businessId: input.businessId,
    userId: input.actorUserId,
    action: "telecom.flags_updated",
    targetType: "installation_telecom_config",
    targetId: "1",
    outcome: "ok",
    createdAt: now,
  });

  invalidateRuntimeTelecomConfigCache();
  return getMaskedTelecomSummary();
}

export async function disconnectAppTwilioAccount(input: { businessId: string; actorUserId: string }) {
  const current = await getRuntimeTelecomConfig();
  if (current.source === "env") {
    throw httpError(409, "ENV_MANAGED", "Remove Twilio variables from your hosting environment to disconnect.");
  }
  const db = await getDb();
  await db.delete(installationTelecomConfig).where(eq(installationTelecomConfig.id, 1));
  await db.insert(auditEvents).values({
    id: newId(),
    businessId: input.businessId,
    userId: input.actorUserId,
    action: "telecom.disconnected",
    targetType: "installation_telecom_config",
    targetId: "1",
    outcome: "ok",
    createdAt: new Date(),
  });
  invalidateRuntimeTelecomConfigCache();
  return { ok: true as const };
}

export type DiscoveredNumber = {
  sid: string;
  phoneNumber: string;
  friendlyName: string | null;
  country: string | null;
  sms: boolean;
  mms: boolean;
  voice: boolean;
  smsUrl: string | null;
  smsApplicationSid: string | null;
  voiceUrl: string | null;
  voiceApplicationSid: string | null;
  trunkSid: string | null;
  assignedToCurrentWorkspace: boolean;
  assignedToOtherWorkspace: boolean;
  hasExternalSms: boolean;
  hasExternalVoice: boolean;
  looksLikeStudioFlow: boolean;
};

function isAppWebhook(url: string | null | undefined, expectedBase: string): boolean {
  if (!url) return false;
  return url.replace(/\/$/, "").startsWith(`${expectedBase}/api/twilio/`);
}

function countryOf(e164: string): string | null {
  try {
    return parsePhoneNumberFromString(e164)?.country ?? null;
  } catch {
    return null;
  }
}

export async function discoverTwilioNumbers(
  businessId: string,
  options?: { page?: number; pageSize?: number },
): Promise<{
  numbers: DiscoveredNumber[];
  total: number;
  page: number;
  pageSize: number;
  hasMore: boolean;
  messagingServices: Array<{ sid: string; friendlyName: string | null }>;
}> {
  const config = await getRuntimeTelecomConfig();
  if (config.vaultError) {
    throw new CredentialVaultError(503, config.vaultError.code, config.vaultError.message);
  }
  if (!config.accountSid || (!config.authToken && !(config.apiKeySid && config.apiKeySecret))) {
    throw httpError(409, "TWILIO_NOT_CONFIGURED", "Connect your Twilio account first to view your phone numbers.");
  }

  const client = createTwilioClient({
    accountSid: config.accountSid,
    authToken: config.authToken,
    apiKeySid: config.apiKeySid,
    apiKeySecret: config.apiKeySecret,
  });

  let rawNumbers: Awaited<ReturnType<TwilioClientLike["incomingPhoneNumbers"]["list"]>>;
  try {
    rawNumbers = await client.incomingPhoneNumbers.list({ limit: 200 });
  } catch (error) {
    const classified = classifyTwilioError(error);
    throw httpError(classified.httpStatus, classified.code, classified.plain.explanation);
  }

  let messagingServices: Array<{ sid: string; friendlyName: string | null }> = [];
  try {
    const list = await client.messaging?.v1?.services?.list({ limit: 50 });
    if (list) {
      messagingServices = list.map((s) => ({ sid: s.sid, friendlyName: s.friendlyName ?? null }));
    }
  } catch {
    // Restricted keys may omit Messaging Service read scope; keep discovery working.
  }

  const db = await getDb();
  const existingPhones = await db
    .select({ businessId: businessPhoneNumbers.businessId, phoneE164: businessPhoneNumbers.phoneE164 })
    .from(businessPhoneNumbers);
  const byPhone = new Map<string, string>();
  for (const row of existingPhones) {
    byPhone.set(normalizeToE164(row.phoneE164) ?? row.phoneE164, row.businessId);
  }

  const expectedBase = getCanonicalWebhookBaseUrl();
  const mapped: DiscoveredNumber[] = rawNumbers.map((n) => {
    const normalized = normalizeToE164(n.phoneNumber) ?? n.phoneNumber;
    const ownerBusinessId = byPhone.get(normalized);
    const assignedToOtherWorkspace = Boolean(ownerBusinessId && ownerBusinessId !== businessId);
    const hasExternalSms = Boolean(
      (n.smsUrl && !isAppWebhook(n.smsUrl, expectedBase)) || n.smsApplicationSid,
    );
    const hasExternalVoice = Boolean(
      (n.voiceUrl && !isAppWebhook(n.voiceUrl, expectedBase)) ||
      n.voiceApplicationSid ||
      n.trunkSid,
    );
    const looksLikeStudioFlow = Boolean(
      /studio\.twilio\.com/i.test(n.voiceUrl ?? "") || /studio\.twilio\.com/i.test(n.smsUrl ?? ""),
    );
    if (assignedToOtherWorkspace) {
      // Never expose another workspace's webhook URLs, SIDs, or friendly labels.
      return {
        sid: n.sid,
        phoneNumber: normalized,
        friendlyName: null,
        country: countryOf(normalized),
        sms: Boolean(n.capabilities?.sms),
        mms: Boolean(n.capabilities?.mms),
        voice: Boolean(n.capabilities?.voice),
        smsUrl: null,
        smsApplicationSid: null,
        voiceUrl: null,
        voiceApplicationSid: null,
        trunkSid: null,
        assignedToCurrentWorkspace: false,
        assignedToOtherWorkspace: true,
        hasExternalSms: false,
        hasExternalVoice: false,
        looksLikeStudioFlow: false,
      };
    }
    return {
      sid: n.sid,
      phoneNumber: normalized,
      friendlyName: n.friendlyName ?? null,
      country: countryOf(normalized),
      sms: Boolean(n.capabilities?.sms),
      mms: Boolean(n.capabilities?.mms),
      voice: Boolean(n.capabilities?.voice),
      smsUrl: n.smsUrl ?? null,
      smsApplicationSid: n.smsApplicationSid ?? null,
      voiceUrl: n.voiceUrl ?? null,
      voiceApplicationSid: n.voiceApplicationSid ?? null,
      trunkSid: n.trunkSid ?? null,
      assignedToCurrentWorkspace: ownerBusinessId === businessId,
      assignedToOtherWorkspace: false,
      hasExternalSms,
      hasExternalVoice,
      looksLikeStudioFlow,
    };
  });

  const pageSize = Math.min(50, Math.max(1, options?.pageSize ?? 25));
  const page = Math.max(1, options?.page ?? 1);
  const start = (page - 1) * pageSize;
  const slice = mapped.slice(start, start + pageSize);
  return {
    numbers: slice,
    total: mapped.length,
    page,
    pageSize,
    hasMore: start + pageSize < mapped.length,
    messagingServices,
  };
}

export type RequestedCapabilities = {
  sms: boolean;
  outboundVoice: boolean;
  inboundVoice: boolean;
  externalReceptionist: boolean;
  enableLiveSendNow?: boolean;
  forwardingE164?: string | null;
};

export type PlanConflict = {
  id: string;
  field: "sms" | "voice";
  title: string;
  detail: string;
};

export type ProvisioningPlanView = {
  snapshotId: string;
  planHash: string;
  accountSidMasked: string;
  phoneNumber: string;
  twilioPhoneNumberSid: string;
  capabilities: RequestedCapabilities;
  existingRouting: {
    smsUrl: string | null;
    smsMethod: string | null;
    smsApplicationSid: string | null;
    voiceUrl: string | null;
    voiceMethod: string | null;
    voiceApplicationSid: string | null;
    trunkSid: string | null;
  };
  proposedChanges: Array<{ field: string; from: string; to: string; note: string }>;
  resourcesToCreate: Array<{ kind: string; reason: string }>;
  conflicts: PlanConflict[];
  warnings: string[];
  webhookUrls: {
    inboundSms: string;
    smsStatus: string;
    outboundVoice: string | null;
    inboundVoice: string | null;
    voiceStatus: string | null;
  };
};

function canonicalizeForHash(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalizeForHash);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = canonicalizeForHash((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

function computePlanHash(data: unknown): string {
  return sha256Hex(JSON.stringify(canonicalizeForHash(data)));
}

function assertProductionHttpsOrigin(base: string) {
  const env = getEnv();
  if (env.NODE_ENV === "production" && !base.startsWith("https://")) {
    throw httpError(
      400,
      "UNSUPPORTED_ORIGIN",
      "Your public app address must start with https:// before connecting a Twilio number in production.",
    );
  }
}

export async function createProvisioningPlan(input: {
  businessId: string;
  actorUserId: string;
  twilioPhoneNumberSid: string;
  capabilities: RequestedCapabilities;
}): Promise<ProvisioningPlanView> {
  const config = await getRuntimeTelecomConfig();
  if (config.source === "env") {
    throw httpError(
      409,
      "ENV_MANAGED",
      "Your Twilio settings are managed by your hosting environment. Update webhooks and flags there.",
    );
  }
  if (config.vaultError) {
    throw new CredentialVaultError(503, config.vaultError.code, config.vaultError.message);
  }
  if (!config.accountSid || !config.authToken) {
    throw httpError(409, "TWILIO_NOT_CONFIGURED", "Connect your Twilio account with your Account SID and Auth Token first.");
  }

  const webhookBase = getCanonicalWebhookBaseUrl();
  assertProductionHttpsOrigin(webhookBase);

  const client = createTwilioClient({ accountSid: config.accountSid, authToken: config.authToken });
  let remote: Awaited<ReturnType<ReturnType<TwilioClientLike["incomingPhoneNumbers"]>["fetch"]>>;
  try {
    remote = await client.incomingPhoneNumbers(input.twilioPhoneNumberSid).fetch();
  } catch (error) {
    const classified = classifyTwilioError(error);
    throw httpError(classified.httpStatus, classified.code, classified.plain.explanation);
  }

  const normalizedPhone = normalizeToE164(remote.phoneNumber) ?? remote.phoneNumber;
  const db = await getDb();
  const [owner] = await db
    .select({ businessId: businessPhoneNumbers.businessId })
    .from(businessPhoneNumbers)
    .where(eq(businessPhoneNumbers.phoneE164, normalizedPhone))
    .limit(1);
  if (owner && owner.businessId !== input.businessId) {
    throw httpError(409, "PHONE_TAKEN", "That phone number is already assigned to another workspace in this app.");
  }

  const caps = input.capabilities;
  if (caps.inboundVoice && caps.externalReceptionist) {
    throw httpError(
      400,
      "BAD_CAPABILITIES",
      "Choose either answering calls in this browser OR keeping your outside receptionist — not both.",
    );
  }
  const needsVoice = caps.outboundVoice || caps.inboundVoice;

  const inboundSmsUrl = webhookUrl("/api/twilio/inbound");
  const smsStatusUrl = webhookUrl("/api/twilio/status");
  const outboundVoiceUrl = needsVoice ? webhookUrl("/api/twilio/voice-outbound") : null;
  const inboundVoiceUrl = caps.inboundVoice ? webhookUrl("/api/twilio/voice-inbound") : null;
  const voiceStatusUrl = needsVoice ? webhookUrl("/api/twilio/voice-status") : null;

  const existingRouting = {
    smsUrl: remote.smsUrl ?? null,
    smsMethod: remote.smsMethod ?? null,
    smsApplicationSid: remote.smsApplicationSid ?? null,
    voiceUrl: remote.voiceUrl ?? null,
    voiceMethod: remote.voiceMethod ?? null,
    voiceApplicationSid: remote.voiceApplicationSid ?? null,
    trunkSid: remote.trunkSid ?? null,
  };

  const proposedChanges: ProvisioningPlanView["proposedChanges"] = [];
  const resourcesToCreate: ProvisioningPlanView["resourcesToCreate"] = [];
  const conflicts: PlanConflict[] = [];
  const warnings: string[] = [];

  if (caps.sms && remote.smsUrl !== inboundSmsUrl) {
    if ((remote.smsUrl && !isAppWebhook(remote.smsUrl, webhookBase)) || remote.smsApplicationSid) {
      conflicts.push({
        id: "external_sms",
        field: "sms",
        title: "Incoming texts currently go somewhere else",
        detail: remote.smsApplicationSid
          ? "This number is connected to an existing Twilio Messaging/TwiML App. Updating it may disconnect that service."
          : `Incoming texts currently point to ${remote.smsUrl}. Updating this will send new texts to Business Phone Inbox instead.`,
      });
    }
    proposedChanges.push({
      field: "Incoming text address",
      from: remote.smsUrl || remote.smsApplicationSid || "Not set",
      to: inboundSmsUrl,
      note: "Uses POST so incoming customer texts appear in your shared inbox.",
    });
  }

  if (caps.inboundVoice && remote.voiceUrl !== inboundVoiceUrl) {
    if (
      (remote.voiceUrl && !isAppWebhook(remote.voiceUrl, webhookBase)) ||
      remote.voiceApplicationSid ||
      remote.trunkSid
    ) {
      conflicts.push({
        id: "external_voice",
        field: "voice",
        title: "Incoming calls currently go somewhere else",
        detail: remote.trunkSid
          ? "This number uses an existing SIP phone trunk. Switching it could disconnect your office phone system."
          : remote.voiceApplicationSid
            ? "This number is connected to an existing Twilio Voice app."
            : `Incoming calls currently point to ${remote.voiceUrl}. Switching it will ring your team's browsers instead.`,
      });
    }
    proposedChanges.push({
      field: "Incoming call address",
      from: remote.voiceUrl || remote.voiceApplicationSid || remote.trunkSid || "Not set",
      to: inboundVoiceUrl!,
      note: "Only changed because you explicitly chose browser ringing.",
    });
  } else if (caps.externalReceptionist) {
    warnings.push("Your existing incoming call routing will not be touched — your outside receptionist keeps answering calls.");
  }

  if (caps.sms && !config.apiKeySid) {
    resourcesToCreate.push({
      kind: "Messaging API Key",
      reason: "Used for sending texts without keeping your main Auth Token on every request.",
    });
  }
  if (needsVoice && !config.voiceApiKeySid) {
    resourcesToCreate.push({
      kind: "Voice Standard API Key",
      reason: "Required by Twilio to create short-lived browser calling passes (Restricted keys cannot create them).",
    });
  }
  if (needsVoice && !config.voiceTwimlAppSid) {
    resourcesToCreate.push({
      kind: "Outbound Calling App (TwiML App)",
      reason: "Tells Twilio where to route outbound calls started from your inbox.",
    });
  }

  if ((config.accountType ?? "").toLowerCase() === "trial") {
    warnings.push("Trial account detected: you can only text or call verified personal numbers until you upgrade in Twilio Console.");
  }
  if (countryOf(normalizedPhone) === "US") {
    warnings.push("US numbers generally need A2P 10DLC registration (or toll-free verification) inside Twilio Console before carriers deliver business texts reliably.");
  }
  warnings.push("Emergency calling (911 / 112 / 999) is not supported. Always keep a regular phone available.");
  warnings.push("Twilio charges apply separately for phone numbers, text messages, and call minutes.");

  const planHash = computePlanHash({
    accountSid: config.accountSid,
    twilioPhoneNumberSid: remote.sid,
    existingRouting,
    capabilities: caps,
    webhookBase,
  });

  const snapshotId = newId();
  const now = new Date();
  await db.insert(telecomProvisioningSnapshots).values({
    id: snapshotId,
    businessId: input.businessId,
    phoneE164: normalizedPhone,
    twilioPhoneNumberSid: remote.sid,
    accountSid: config.accountSid,
    planHash,
    status: "planned",
    requestedCapabilities: caps,
    previousRouting: existingRouting,
    appliedRouting: null,
    createdResources: null,
    stepsLog: [],
    actorUserId: input.actorUserId,
    createdAt: now,
    updatedAt: now,
  });

  return {
    snapshotId,
    planHash,
    accountSidMasked: `${config.accountSid.slice(0, 2)}••••${config.accountSid.slice(-4)}`,
    phoneNumber: normalizedPhone,
    twilioPhoneNumberSid: remote.sid,
    capabilities: caps,
    existingRouting,
    proposedChanges,
    resourcesToCreate,
    conflicts,
    warnings,
    webhookUrls: {
      inboundSms: inboundSmsUrl,
      smsStatus: smsStatusUrl,
      outboundVoice: outboundVoiceUrl,
      inboundVoice: inboundVoiceUrl,
      voiceStatus: voiceStatusUrl,
    },
  };
}

export type ApplyResult = {
  status: "applied" | "partial_failure";
  snapshotId: string;
  phoneNumber: string;
  stepsLog: Array<{ step: string; status: string; detail: string; at: string }>;
  errorSummary: string | null;
  recoveryHint: string | null;
};

export async function applyProvisioningPlan(input: {
  businessId: string;
  actorUserId: string;
  snapshotId: string;
  planHash: string;
  confirmed: boolean;
  acknowledgeConflicts?: string[];
}): Promise<ApplyResult> {
  if (!input.confirmed) {
    throw httpError(400, "CONFIRMATION_REQUIRED", "Review and confirm the setup plan before applying changes.");
  }

  const config = await getRuntimeTelecomConfig();
  if (config.source === "env") {
    throw httpError(409, "ENV_MANAGED", "Your Twilio settings are managed by your hosting environment.");
  }
  if (config.vaultError) {
    throw new CredentialVaultError(503, config.vaultError.code, config.vaultError.message);
  }
  if (!config.accountSid || !config.authToken) {
    throw httpError(409, "TWILIO_NOT_CONFIGURED", "Connect your Twilio account first.");
  }

  const db = await getDb();
  const [snapshot] = await db
    .select()
    .from(telecomProvisioningSnapshots)
    .where(and(eq(telecomProvisioningSnapshots.id, input.snapshotId), eq(telecomProvisioningSnapshots.businessId, input.businessId)))
    .limit(1);
  if (!snapshot) throw httpError(404, "NOT_FOUND", "Setup plan not found. Generate a fresh plan.");
  if (snapshot.planHash !== input.planHash) {
    throw httpError(409, "STALE_PLAN", "This setup plan is out of date. Refresh and review a new plan.");
  }
  if (snapshot.status === "applied") {
    return {
      status: "applied",
      snapshotId: snapshot.id,
      phoneNumber: snapshot.phoneE164,
      stepsLog: snapshot.stepsLog ?? [],
      errorSummary: null,
      recoveryHint: null,
    };
  }

  // Recover stale interrupted runs (> 3 min stuck in "applying") so operators
  // are never permanently locked out after a crash or network drop.
  const staleCutoff = new Date(Date.now() - 3 * 60_000);
  await db
    .update(telecomProvisioningSnapshots)
    .set({
      status: "partial_failure",
      errorSummary: "A previous setup run stopped before finishing. Review a fresh plan or restore previous settings safely.",
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(telecomProvisioningSnapshots.twilioPhoneNumberSid, snapshot.twilioPhoneNumberSid),
        eq(telecomProvisioningSnapshots.status, "applying"),
        lt(telecomProvisioningSnapshots.updatedAt, staleCutoff),
      ),
    );

  // Prevent concurrent setup runs on the same phone number.
  const [inFlight] = await db
    .select({ id: telecomProvisioningSnapshots.id })
    .from(telecomProvisioningSnapshots)
    .where(
      and(
        eq(telecomProvisioningSnapshots.twilioPhoneNumberSid, snapshot.twilioPhoneNumberSid),
        eq(telecomProvisioningSnapshots.status, "applying"),
        ne(telecomProvisioningSnapshots.id, snapshot.id),
      ),
    )
    .limit(1);
  if (inFlight) {
    throw httpError(409, "PROVISIONING_IN_PROGRESS", "Another setup change is already running for this phone number.");
  }

  const claimed = await db
    .update(telecomProvisioningSnapshots)
    .set({ status: "applying", updatedAt: new Date() })
    .where(and(eq(telecomProvisioningSnapshots.id, snapshot.id), eq(telecomProvisioningSnapshots.status, "planned")))
    .returning({ id: telecomProvisioningSnapshots.id });
  if (!claimed[0]) {
    throw httpError(409, "PROVISIONING_IN_PROGRESS", "This setup plan has already started or expired. Create a fresh plan.");
  }

  const webhookBase = getCanonicalWebhookBaseUrl();
  assertProductionHttpsOrigin(webhookBase);

  const client = createTwilioClient({ accountSid: config.accountSid, authToken: config.authToken });
  const caps = snapshot.requestedCapabilities as RequestedCapabilities;
  const previous = snapshot.previousRouting as ProvisioningPlanView["existingRouting"];
  const acknowledged = new Set(input.acknowledgeConflicts ?? []);
  const stepsLog: ApplyResult["stepsLog"] = [];
  const createdResources: Record<string, string> = {};
  const appliedRouting: Record<string, string | null> = {};

  const addStep = (step: string, status: string, detail: string) => {
    stepsLog.push({ step, status, detail, at: new Date().toISOString() });
  };

  try {
    // Re-read live Twilio state before mutating anything (stale-plan protection).
    const live = await client.incomingPhoneNumbers(snapshot.twilioPhoneNumberSid).fetch();
    const observedHash = computePlanHash({
      accountSid: config.accountSid,
      twilioPhoneNumberSid: live.sid,
      existingRouting: {
        smsUrl: live.smsUrl ?? null,
        smsMethod: live.smsMethod ?? null,
        smsApplicationSid: live.smsApplicationSid ?? null,
        voiceUrl: live.voiceUrl ?? null,
        voiceMethod: live.voiceMethod ?? null,
        voiceApplicationSid: live.voiceApplicationSid ?? null,
        trunkSid: live.trunkSid ?? null,
      },
      capabilities: caps,
      webhookBase,
    });
    if (observedHash !== snapshot.planHash) {
      await db
        .update(telecomProvisioningSnapshots)
        .set({ status: "failed", errorSummary: "Twilio settings changed after the plan was created.", updatedAt: new Date() })
        .where(eq(telecomProvisioningSnapshots.id, snapshot.id));
      throw httpError(409, "STALE_PLAN", "Your Twilio settings changed after you previewed this plan. Review a fresh plan.");
    }

    // Refuse unacknowledged external conflicts.
    if (
      caps.sms &&
      ((live.smsUrl && !isAppWebhook(live.smsUrl, webhookBase)) || live.smsApplicationSid) &&
      !acknowledged.has("external_sms")
    ) {
      throw httpError(409, "CONFLICT_REQUIRES_CONFIRMATION", "Incoming texts currently point to another service. Confirm the conflict checkbox to continue.");
    }
    if (
      caps.inboundVoice &&
      ((live.voiceUrl && !isAppWebhook(live.voiceUrl, webhookBase)) || live.voiceApplicationSid || live.trunkSid) &&
      !acknowledged.has("external_voice")
    ) {
      throw httpError(409, "CONFLICT_REQUIRES_CONFIRMATION", "Incoming calls currently point to another service. Confirm the conflict checkbox to continue.");
    }

    const managed = { ...(config.managedResources ?? {}) };
    let apiKeySid = config.apiKeySid;
    let voiceApiKeySid = config.voiceApiKeySid;
    let voiceTwimlAppSid = config.voiceTwimlAppSid;

    const configPatch: Partial<typeof installationTelecomConfig.$inferInsert> = {
      updatedByUserId: input.actorUserId,
      updatedAt: new Date(),
    };

    // Step 1: Ensure dedicated Messaging API key (only if missing).
    if (caps.sms && !apiKeySid) {
      const createdKey = await client.newKeys.create({ friendlyName: "Business Phone Inbox - Messaging" });
      apiKeySid = createdKey.sid;
      createdResources.messagingApiKeySid = createdKey.sid;
      managed.messagingApiKeySid = createdKey.sid;
      configPatch.apiKeySid = createdKey.sid;
      configPatch.encryptedApiKeySecret = encryptCredential(createdKey.secret, "api_key_secret").ciphertext;
      await db.update(installationTelecomConfig).set({
        apiKeySid: configPatch.apiKeySid,
        encryptedApiKeySecret: configPatch.encryptedApiKeySecret,
        managedResources: managed,
        updatedAt: new Date(),
      }).where(eq(installationTelecomConfig.id, 1));
      addStep("messaging_api_key", "done", "Created a dedicated API key for sending texts.");
    }

    // Step 2: Voice resources ONLY if outbound or inbound voice was requested.
    const needsVoice = caps.outboundVoice || caps.inboundVoice;
    if (needsVoice && !voiceApiKeySid) {
      const createdVoiceKey = await client.newKeys.create({ friendlyName: "Business Phone Inbox - Voice" });
      voiceApiKeySid = createdVoiceKey.sid;
      createdResources.voiceApiKeySid = createdVoiceKey.sid;
      managed.voiceApiKeySid = createdVoiceKey.sid;
      configPatch.voiceApiKeySid = createdVoiceKey.sid;
      configPatch.encryptedVoiceApiKeySecret = encryptCredential(createdVoiceKey.secret, "voice_api_key_secret").ciphertext;
      await db.update(installationTelecomConfig).set({
        voiceApiKeySid: configPatch.voiceApiKeySid,
        encryptedVoiceApiKeySecret: configPatch.encryptedVoiceApiKeySecret,
        managedResources: managed,
        updatedAt: new Date(),
      }).where(eq(installationTelecomConfig.id, 1));
      addStep("voice_api_key", "done", "Created a Standard API key for browser calling.");
    }

    if (needsVoice && !voiceTwimlAppSid) {
      const targetVoiceUrl = webhookUrl("/api/twilio/voice-outbound");
      const targetStatusUrl = webhookUrl("/api/twilio/voice-status");
      const existingApps = await client.applications.list({ limit: 50 });
      const reusable = existingApps.find(
        (app) => app.voiceUrl === targetVoiceUrl && app.statusCallback === targetStatusUrl,
      );
      if (reusable) {
        voiceTwimlAppSid = reusable.sid;
        addStep("twiml_app", "done", "Reused your existing Business Phone Inbox calling app.");
      } else {
        const createdApp = await client.applications.create({
          friendlyName: "Business Phone Inbox - Outbound Voice",
          voiceUrl: targetVoiceUrl,
          voiceMethod: "POST",
          statusCallback: targetStatusUrl,
          statusCallbackMethod: "POST",
        });
        voiceTwimlAppSid = createdApp.sid;
        createdResources.voiceTwimlAppSid = createdApp.sid;
        managed.voiceTwimlAppSid = createdApp.sid;
        addStep("twiml_app", "done", "Created a dedicated outbound calling app in Twilio.");
      }
      configPatch.voiceTwimlAppSid = voiceTwimlAppSid;
      await db.update(installationTelecomConfig).set({
        voiceTwimlAppSid,
        managedResources: managed,
        updatedAt: new Date(),
      }).where(eq(installationTelecomConfig.id, 1));
    }

    // Re-check workspace ownership immediately before mutating Twilio webhooks
    // so a race cannot hijack another workspace's number or SID.
    const [phoneOwner] = await db
      .select({ businessId: businessPhoneNumbers.businessId })
      .from(businessPhoneNumbers)
      .where(eq(businessPhoneNumbers.phoneE164, snapshot.phoneE164))
      .limit(1);
    if (phoneOwner && phoneOwner.businessId !== input.businessId) {
      throw httpError(409, "PHONE_TAKEN", "That phone number is already assigned to another workspace in this app.");
    }
    const [sidOwner] = await db
      .select({ businessId: businessPhoneNumbers.businessId })
      .from(businessPhoneNumbers)
      .where(eq(businessPhoneNumbers.twilioPhoneNumberSid, snapshot.twilioPhoneNumberSid))
      .limit(1);
    if (sidOwner && sidOwner.businessId !== input.businessId) {
      throw httpError(409, "PHONE_TAKEN", "That Twilio phone number SID is already assigned to another workspace in this app.");
    }

    // Step 3: Update ONLY explicitly requested phone number webhooks.
    const numberPatch: Record<string, string | null> = {};
    if (caps.sms) {
      const inboundSms = webhookUrl("/api/twilio/inbound");
      numberPatch.smsUrl = inboundSms;
      numberPatch.smsMethod = "POST";
      if (live.smsApplicationSid) numberPatch.smsApplicationSid = "";
      appliedRouting.smsUrl = inboundSms;
      appliedRouting.smsMethod = "POST";
    }
    if (caps.inboundVoice) {
      const inboundVoice = webhookUrl("/api/twilio/voice-inbound");
      numberPatch.voiceUrl = inboundVoice;
      numberPatch.voiceMethod = "POST";
      if (live.voiceApplicationSid) numberPatch.voiceApplicationSid = "";
      appliedRouting.voiceUrl = inboundVoice;
      appliedRouting.voiceMethod = "POST";
    }
    if (Object.keys(numberPatch).length > 0) {
      await client.incomingPhoneNumbers(snapshot.twilioPhoneNumberSid).update(numberPatch);
      addStep("phone_webhooks", "done", "Updated your phone number's webhook address in Twilio.");
    } else {
      addStep("phone_webhooks", "skipped", "No Twilio phone number routing changes were needed.");
    }

    // Step 4: Save phone number and workspace voice mode locally.
    const now = new Date();
    const [existingPhone] = await db
      .select()
      .from(businessPhoneNumbers)
      .where(and(eq(businessPhoneNumbers.businessId, input.businessId), eq(businessPhoneNumbers.phoneE164, snapshot.phoneE164)))
      .limit(1);

    const businessPhoneNumberId = existingPhone?.id ?? newId();
    if (existingPhone) {
      await db.update(businessPhoneNumbers).set({
        twilioPhoneNumberSid: snapshot.twilioPhoneNumberSid,
        smsEnabled: caps.sms,
        voiceEnabled: needsVoice,
        isPrimary: true,
        updatedAt: now,
      }).where(eq(businessPhoneNumbers.id, existingPhone.id));
    } else {
      await db.update(businessPhoneNumbers).set({ isPrimary: false, updatedAt: now })
        .where(eq(businessPhoneNumbers.businessId, input.businessId));
      await db.insert(businessPhoneNumbers).values({
        id: businessPhoneNumberId,
        businessId: input.businessId,
        phoneE164: snapshot.phoneE164,
        twilioPhoneNumberSid: snapshot.twilioPhoneNumberSid,
        smsEnabled: caps.sms,
        voiceEnabled: needsVoice,
        isPrimary: true,
        createdAt: now,
        updatedAt: now,
      });
    }

    const nextVoiceMode = caps.inboundVoice
      ? "in_app"
      : caps.externalReceptionist
        ? "external_receptionist"
        : "disabled";
    const businessPatch: Partial<typeof businesses.$inferInsert> = {
      voiceMode: nextVoiceMode,
      updatedAt: now,
    };
    if (caps.forwardingE164 !== undefined) {
      businessPatch.voiceForwardingE164 = caps.forwardingE164
        ? normalizeToE164(caps.forwardingE164)
        : null;
    }
    await db.update(businesses).set(businessPatch).where(eq(businesses.id, input.businessId));

    // Step 5: Enable capabilities safely (live sending stays opt-in!).
    await db.update(installationTelecomConfig).set({
      ...configPatch,
      managedResources: managed,
      voiceEnabled: needsVoice,
      ...(caps.enableLiveSendNow ? { liveSendEnabled: true, allowNewOutbound: true } : {}),
      updatedAt: now,
    }).where(eq(installationTelecomConfig.id, 1));

    await db.update(installationState).set({
      onboardingStep: "verify",
    }).where(eq(installationState.id, 1));

    addStep("workspace_saved", "done", "Saved phone number and communication settings to your workspace.");

    await db.update(telecomProvisioningSnapshots).set({
      businessPhoneNumberId,
      status: "applied",
      appliedRouting,
      createdResources,
      stepsLog,
      errorSummary: null,
      updatedAt: now,
    }).where(eq(telecomProvisioningSnapshots.id, snapshot.id));

    await db.insert(auditEvents).values({
      id: newId(),
      businessId: input.businessId,
      userId: input.actorUserId,
      action: "telecom.provisioning_applied",
      targetType: "telecom_provisioning_snapshot",
      targetId: snapshot.id,
      outcome: "applied",
      createdAt: now,
    });

    invalidateRuntimeTelecomConfigCache();
    logInfo("telecom.provisioning_applied", { businessId: input.businessId, snapshotId: snapshot.id });
    return {
      status: "applied",
      snapshotId: snapshot.id,
      phoneNumber: snapshot.phoneE164,
      stepsLog,
      errorSummary: null,
      recoveryHint: null,
    };
  } catch (error) {
    if (error instanceof BusinessError && (error.code === "STALE_PLAN" || error.code === "CONFLICT_REQUIRES_CONFIRMATION" || error.code === "PHONE_TAKEN")) {
      await db.update(telecomProvisioningSnapshots).set({
        status: "failed",
        stepsLog,
        errorSummary: error.message,
        updatedAt: new Date(),
      }).where(eq(telecomProvisioningSnapshots.id, snapshot.id));
      throw error;
    }

    const classified = classifyTwilioError(error);
    const hasProgress = stepsLog.some((s) => s.status === "done");
    const status = hasProgress ? "partial_failure" : "failed";
    addStep("error", "failed", classified.plain.explanation);

    await db.update(telecomProvisioningSnapshots).set({
      status,
      previousRouting: previous,
      appliedRouting: Object.keys(appliedRouting).length > 0 ? appliedRouting : null,
      createdResources: Object.keys(createdResources).length > 0 ? createdResources : null,
      stepsLog,
      errorSummary: classified.plain.explanation,
      updatedAt: new Date(),
    }).where(eq(telecomProvisioningSnapshots.id, snapshot.id));

    invalidateRuntimeTelecomConfigCache();
    logWarn("telecom.provisioning_partial_failure", { businessId: input.businessId, snapshotId: snapshot.id, status });
    return {
      status: "partial_failure",
      snapshotId: snapshot.id,
      phoneNumber: snapshot.phoneE164,
      stepsLog,
      errorSummary: classified.plain.explanation,
      recoveryHint: hasProgress
        ? "Some steps finished before the error. Review what changed above, fix the issue in Twilio, then generate a fresh plan — any keys or apps already created will be reused safely."
        : classified.plain.action,
    };
  }
}

export async function rollbackProvisioningSnapshot(input: {
  businessId: string;
  actorUserId: string;
  snapshotId: string;
}): Promise<{ restoredFields: string[]; skippedFields: string[] }> {
  const config = await getRuntimeTelecomConfig();
  if (config.source === "env") {
    throw httpError(409, "ENV_MANAGED", "Your Twilio settings are managed by your hosting environment.");
  }
  if (config.vaultError) {
    throw new CredentialVaultError(503, config.vaultError.code, config.vaultError.message);
  }
  if (!config.accountSid || !config.authToken) {
    throw httpError(409, "TWILIO_NOT_CONFIGURED", "Connect your Twilio account before restoring previous settings.");
  }

  const db = await getDb();
  const [snapshot] = await db
    .select()
    .from(telecomProvisioningSnapshots)
    .where(and(eq(telecomProvisioningSnapshots.id, input.snapshotId), eq(telecomProvisioningSnapshots.businessId, input.businessId)))
    .limit(1);
  if (!snapshot) throw httpError(404, "NOT_FOUND", "Change snapshot not found.");
  if (snapshot.status !== "applied" && snapshot.status !== "partial_failure") {
    throw httpError(409, "NOT_ROLLBACKABLE", "Only applied or partially applied setup changes can be restored.");
  }

  const previous = snapshot.previousRouting as ProvisioningPlanView["existingRouting"];
  const applied = (snapshot.appliedRouting ?? {}) as Record<string, string | null>;
  const client = createTwilioClient({ accountSid: config.accountSid, authToken: config.authToken });
  const live = await client.incomingPhoneNumbers(snapshot.twilioPhoneNumberSid).fetch();

  const patch: Record<string, string | null> = {};
  const restoredFields: string[] = [];
  const skippedFields: string[] = [];

  // Only restore fields that STILL match what this app wrote (never clobber external edits!).
  if ("smsUrl" in applied) {
    if (live.smsUrl === applied.smsUrl) {
      patch.smsUrl = previous.smsUrl ?? "";
      patch.smsMethod = previous.smsMethod ?? "POST";
      if (previous.smsApplicationSid) patch.smsApplicationSid = previous.smsApplicationSid;
      restoredFields.push("Incoming text address");
    } else {
      skippedFields.push("Incoming text address (changed outside this app)");
    }
  }
  if ("voiceUrl" in applied) {
    if (live.voiceUrl === applied.voiceUrl) {
      patch.voiceUrl = previous.voiceUrl ?? "";
      patch.voiceMethod = previous.voiceMethod ?? "POST";
      if (previous.voiceApplicationSid) patch.voiceApplicationSid = previous.voiceApplicationSid;
      restoredFields.push("Incoming call address");
    } else {
      skippedFields.push("Incoming call address (changed outside this app)");
    }
  }

  if (Object.keys(patch).length > 0) {
    await client.incomingPhoneNumbers(snapshot.twilioPhoneNumberSid).update(patch);
  }

  const now = new Date();
  await db.update(telecomProvisioningSnapshots).set({
    status: "rolled_back",
    updatedAt: now,
  }).where(eq(telecomProvisioningSnapshots.id, snapshot.id));

  await db.insert(auditEvents).values({
    id: newId(),
    businessId: input.businessId,
    userId: input.actorUserId,
    action: "telecom.provisioning_rolled_back",
    targetType: "telecom_provisioning_snapshot",
    targetId: snapshot.id,
    outcome: restoredFields.length > 0 ? "restored" : "skipped",
    createdAt: now,
  });

  invalidateRuntimeTelecomConfigCache();
  return { restoredFields, skippedFields };
}

export async function listRecentProvisioningSnapshots(businessId: string, limit = 10) {
  const db = await getDb();
  const rows = await db
    .select({
      id: telecomProvisioningSnapshots.id,
      phoneE164: telecomProvisioningSnapshots.phoneE164,
      status: telecomProvisioningSnapshots.status,
      requestedCapabilities: telecomProvisioningSnapshots.requestedCapabilities,
      errorSummary: telecomProvisioningSnapshots.errorSummary,
      createdAt: telecomProvisioningSnapshots.createdAt,
      updatedAt: telecomProvisioningSnapshots.updatedAt,
    })
    .from(telecomProvisioningSnapshots)
    .where(eq(telecomProvisioningSnapshots.businessId, businessId))
    .orderBy(desc(telecomProvisioningSnapshots.createdAt))
    .limit(limit);
  return rows.map((r) => ({
    ...r,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  }));
}
