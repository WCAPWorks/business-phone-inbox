import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { businesses, businessMemberships, conversations, installationTelecomConfig, scheduledMessages } from "@/db/schema";
import { getDb } from "@/lib/db";
import { resetEnvCache } from "@/lib/env";
import { encryptCredential } from "@/lib/security/credential-vault";
import {
  getMaskedTelecomSummary,
  getRuntimeTelecomConfig,
  invalidateRuntimeTelecomConfigCache,
} from "@/lib/twilio/runtime-config";
import { processDueScheduledMessages } from "@/lib/jobs/scheduled";
import { newId } from "@/lib/crypto";

const KEY = randomBytes(32).toString("hex");
const APP_ACCOUNT = "AC" + "1".repeat(32);
const APP_TOKEN = "app_secret_auth_token_never_leak";
const APP_API_SID = "SK11111111111111111111111111111111";
const APP_API_SECRET = "app_secret_api_key_never_leak";

const savedEnv: Record<string, string | undefined> = {};
function setEnv(values: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(values)) {
    if (!(k in savedEnv)) savedEnv[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  resetEnvCache();
  invalidateRuntimeTelecomConfigCache();
}

describe("runtime telecom configuration precedence and job safety", () => {
  beforeEach(async () => {
    const db = await getDb();
    await db.delete(installationTelecomConfig);
    invalidateRuntimeTelecomConfigCache();
  });

  afterEach(async () => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    for (const k of Object.keys(savedEnv)) delete savedEnv[k];
    resetEnvCache();
    invalidateRuntimeTelecomConfigCache();
    const db = await getDb();
    await db.delete(installationTelecomConfig);
  });

  it("uses env precedence when any core TWILIO_* credential env var is set", async () => {
    setEnv({
      OBP_CREDENTIALS_KEY: KEY,
      TWILIO_ACCOUNT_SID: "ACaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      TWILIO_AUTH_TOKEN: "test_auth_token_unit",
    });
    const db = await getDb();
    const now = new Date();
    await db.insert(installationTelecomConfig).values({
      id: 1,
      accountSid: APP_ACCOUNT,
      encryptedAuthToken: encryptCredential(APP_TOKEN, "auth_token").ciphertext,
      keyVersion: 1,
      liveSendEnabled: true,
      voiceEnabled: true,
      allowNewOutbound: true,
      allowLiveSmsCampaigns: false,
      createdAt: now,
      updatedAt: now,
    });
    const resolved = await getRuntimeTelecomConfig({ bypassCache: true });
    expect(resolved.source).toBe("env");
    expect(resolved.accountSid).toBe("ACaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
  });

  it("resolves encrypted app-managed credentials and masks summaries cleanly", async () => {
    setEnv({
      OBP_CREDENTIALS_KEY: KEY,
      TWILIO_ACCOUNT_SID: undefined,
      TWILIO_AUTH_TOKEN: undefined,
      TWILIO_API_KEY_SID: undefined,
      TWILIO_API_KEY_SECRET: undefined,
      TWILIO_VOICE_API_KEY_SID: undefined,
      TWILIO_VOICE_API_KEY_SECRET: undefined,
      TWILIO_VOICE_TWIML_APP_SID: undefined,
      TWILIO_LIVE_SEND_ENABLED: undefined,
      TWILIO_VOICE_ENABLED: undefined,
      ALLOW_NEW_OUTBOUND: undefined,
    });
    const db = await getDb();
    const now = new Date();
    await db.insert(installationTelecomConfig).values({
      id: 1,
      accountSid: APP_ACCOUNT,
      accountFriendlyName: "Harborview Dental",
      accountType: "Full",
      accountStatus: "active",
      encryptedAuthToken: encryptCredential(APP_TOKEN, "auth_token").ciphertext,
      apiKeySid: APP_API_SID,
      encryptedApiKeySecret: encryptCredential(APP_API_SECRET, "api_key_secret").ciphertext,
      keyVersion: 1,
      liveSendEnabled: true,
      voiceEnabled: false,
      allowNewOutbound: true,
      allowLiveSmsCampaigns: false,
      createdAt: now,
      updatedAt: now,
    });

    const config = await getRuntimeTelecomConfig({ bypassCache: true });
    expect(config.source).toBe("app");
    expect(config.accountSid).toBe(APP_ACCOUNT);
    expect(config.authToken).toBe(APP_TOKEN);
    expect(config.apiKeySecret).toBe(APP_API_SECRET);
    expect(config.liveSendEnabled).toBe(true);
    expect(config.voiceEnabled).toBe(false);

    // Explicit env override takes precedence over DB flag.
    setEnv({ TWILIO_LIVE_SEND_ENABLED: "false" });
    const overridden = await getRuntimeTelecomConfig({ bypassCache: true });
    expect(overridden.liveSendEnabled).toBe(false);
    expect(overridden.overrides.liveSendEnabled).toBe(true);

    const summary = await getMaskedTelecomSummary();
    const serialized = JSON.stringify(summary);
    expect(serialized).not.toContain(APP_ACCOUNT);
    expect(serialized).not.toContain(APP_TOKEN);
    expect(serialized).not.toContain(APP_API_SID);
    expect(serialized).not.toContain(APP_API_SECRET);
    expect(summary.accountSidMasked).toMatch(/^AC•+1111$/);
    expect(summary.hasAuthToken).toBe(true);
  });

  it("fails closed when OBP_CREDENTIALS_KEY is missing for app-managed credentials", async () => {
    setEnv({
      OBP_CREDENTIALS_KEY: KEY,
      TWILIO_ACCOUNT_SID: undefined,
      TWILIO_AUTH_TOKEN: undefined,
      TWILIO_API_KEY_SID: undefined,
      TWILIO_API_KEY_SECRET: undefined,
      TWILIO_VOICE_API_KEY_SID: undefined,
      TWILIO_VOICE_API_KEY_SECRET: undefined,
      TWILIO_VOICE_TWIML_APP_SID: undefined,
    });
    const db = await getDb();
    const now = new Date();
    await db.insert(installationTelecomConfig).values({
      id: 1,
      accountSid: APP_ACCOUNT,
      encryptedAuthToken: encryptCredential(APP_TOKEN, "auth_token").ciphertext,
      keyVersion: 1,
      liveSendEnabled: true,
      voiceEnabled: false,
      allowNewOutbound: false,
      allowLiveSmsCampaigns: false,
      createdAt: now,
      updatedAt: now,
    });

    setEnv({ OBP_CREDENTIALS_KEY: undefined });
    const config = await getRuntimeTelecomConfig({ bypassCache: true });
    expect(config.source).toBe("app");
    expect(config.authToken).toBeNull();
    expect(config.liveSendEnabled).toBe(false);
    expect(config.vaultError?.code).toBe("ENCRYPTION_KEY_MISSING");
  });

  it("returns unconfigured when neither env nor app credentials exist", async () => {
    setEnv({
      OBP_CREDENTIALS_KEY: undefined,
      TWILIO_ACCOUNT_SID: undefined,
      TWILIO_AUTH_TOKEN: undefined,
      TWILIO_API_KEY_SID: undefined,
      TWILIO_API_KEY_SECRET: undefined,
      TWILIO_VOICE_API_KEY_SID: undefined,
      TWILIO_VOICE_API_KEY_SECRET: undefined,
      TWILIO_VOICE_TWIML_APP_SID: undefined,
    });
    const config = await getRuntimeTelecomConfig({ bypassCache: true });
    expect(config.source).toBe("unconfigured");
    expect(config.liveSendEnabled).toBe(false);
    expect(config.voiceEnabled).toBe(false);
  });

  it("refuses to run a scheduled message pinned to a different Twilio account", async () => {
    const db = await getDb();
    const now = new Date();
    const bizId = newId();
    const convId = newId();
    const schedId = newId();
    await db.insert(businesses).values({
      id: bizId,
      name: "Guard Test Biz",
      slug: `guard-${bizId.slice(0, 6)}`,
      timeZone: "America/Halifax",
      createdAt: now,
      updatedAt: now,
    });
    await db.insert(businessMemberships).values({
      id: newId(),
      businessId: bizId,
      userId: "user-guard-1",
      role: "owner",
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
    await db.insert(conversations).values({
      id: convId,
      businessId: bizId,
      remotePhoneE164: "+19025550177",
      status: "open",
      createdAt: now,
      updatedAt: now,
    });
    await db.insert(scheduledMessages).values({
      id: schedId,
      businessId: bizId,
      conversationId: convId,
      body: "Scheduled reminder",
      scheduledFor: new Date(Date.now() - 10_000),
      status: "pending",
      createdByUserId: "user-guard-1",
      createdByName: "Guard Tester",
      clientRequestId: `req-${schedId}`,
      accountSid: "AC" + "9".repeat(32),
      createdAt: now,
      updatedAt: now,
    });

    await processDueScheduledMessages();
    const [row] = await db.select().from(scheduledMessages).where(eq(scheduledMessages.id, schedId));
    expect(row.status).toBe("failed");
    expect(row.lastError).toMatch(/ACCOUNT_CHANGED|different Twilio account/i);
  });
});
