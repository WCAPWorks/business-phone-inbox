import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  businesses,
  businessPhoneNumbers,
  installationTelecomConfig,
  telecomProvisioningSnapshots,
} from "@/db/schema";
import { newId } from "@/lib/crypto";
import { getDb } from "@/lib/db";
import { resetEnvCache } from "@/lib/env";
import { invalidateRuntimeTelecomConfigCache } from "@/lib/twilio/runtime-config";
import {
  applyProvisioningPlan,
  createProvisioningPlan,
  discoverTwilioNumbers,
  rollbackProvisioningSnapshot,
  setProvisioningClientFactoryForTests,
  validateAndSaveTwilioAccount,
  type TwilioClientLike,
} from "@/lib/twilio/provisioning";

const KEY = randomBytes(32).toString("hex");
const ACCT = "AC" + "2".repeat(32);
const TOKEN = "tok_test_value_never_leaked_12345";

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

function makeMockClient(overrides?: {
  accountStatus?: string;
  accountType?: string;
  accountFetchError?: unknown;
  number?: Partial<{
    sid: string;
    phoneNumber: string;
    friendlyName: string;
    smsUrl: string | null;
    smsMethod: string | null;
    smsApplicationSid: string | null;
    voiceUrl: string | null;
    voiceMethod: string | null;
    voiceApplicationSid: string | null;
    trunkSid: string | null;
    statusCallback: string | null;
    capabilities: { sms?: boolean; mms?: boolean; voice?: boolean };
  }>;
  extraNumbers?: Array<{ sid: string; phoneNumber: string }>;
  onUpdate?: (params: Record<string, string | null | undefined>) => void | Promise<void>;
  onCreateApp?: (params: Record<string, string>) => { sid: string; friendlyName?: string };
  onCreateKey?: (params: { friendlyName: string }) => { sid: string; secret: string };
  existingApps?: Array<{ sid: string; friendlyName: string; voiceUrl?: string; voiceMethod?: string; statusCallback?: string }>;
  updateError?: unknown;
}) {
  const numState = {
    sid: overrides?.number?.sid ?? "PN11111111111111111111111111111111",
    phoneNumber: overrides?.number?.phoneNumber ?? "+19025550155",
    friendlyName: overrides?.number?.friendlyName ?? "Main Desk",
    capabilities: overrides?.number?.capabilities ?? { sms: true, mms: true, voice: true },
    smsUrl: overrides?.number?.smsUrl ?? null,
    smsMethod: overrides?.number?.smsMethod ?? "POST",
    smsApplicationSid: overrides?.number?.smsApplicationSid ?? null,
    voiceUrl: overrides?.number?.voiceUrl ?? null,
    voiceMethod: overrides?.number?.voiceMethod ?? "POST",
    voiceApplicationSid: overrides?.number?.voiceApplicationSid ?? null,
    trunkSid: overrides?.number?.trunkSid ?? null,
    statusCallback: overrides?.number?.statusCallback ?? null,
  };
  const appsCreated: Array<Record<string, string>> = [];
  const keysCreated: Array<{ friendlyName: string }> = [];
  const updates: Array<Record<string, string | null | undefined>> = [];

  const client: TwilioClientLike = {
    api: {
      v2010: {
        accounts: (sid) => ({
          fetch: async () => {
            if (overrides?.accountFetchError) throw overrides.accountFetchError;
            return {
              sid,
              friendlyName: "Harborview Test",
              type: overrides?.accountType ?? "Full",
              status: overrides?.accountStatus ?? "active",
            };
          },
        }),
      },
    },
    incomingPhoneNumbers: Object.assign(
      (sid: string) => ({
        fetch: async () => {
          if (sid !== numState.sid) throw Object.assign(new Error("Not found"), { status: 404, code: 20404 });
          return { ...numState };
        },
        update: async (params: Record<string, string | null | undefined>) => {
          updates.push(params);
          if (overrides?.onUpdate) await overrides.onUpdate(params);
          if (overrides?.updateError) throw overrides.updateError;
          if ("smsUrl" in params) numState.smsUrl = params.smsUrl ?? null;
          if ("smsMethod" in params && typeof params.smsMethod === "string") numState.smsMethod = params.smsMethod;
          if ("voiceUrl" in params) numState.voiceUrl = params.voiceUrl ?? null;
          if ("voiceMethod" in params && typeof params.voiceMethod === "string") numState.voiceMethod = params.voiceMethod;
          if ("voiceApplicationSid" in params) numState.voiceApplicationSid = params.voiceApplicationSid ?? null;
          if ("statusCallback" in params) numState.statusCallback = params.statusCallback ?? null;
          return { ...numState };
        },
      }),
      {
        list: async () => [
          { ...numState },
          ...(overrides?.extraNumbers ?? []).map((n) => ({
            sid: n.sid,
            phoneNumber: n.phoneNumber,
            friendlyName: "Other Line",
            capabilities: { sms: true, mms: true, voice: true },
          })),
        ],
      },
    ),
    applications: {
      list: async () => overrides?.existingApps ?? [],
      create: async (params) => {
        appsCreated.push(params);
        if (overrides?.onCreateApp) return overrides.onCreateApp(params);
        return { sid: "APnew0000000000000000000000000000", friendlyName: params.friendlyName };
      },
    },
    newKeys: {
      create: async (params) => {
        keysCreated.push(params);
        if (overrides?.onCreateKey) return overrides.onCreateKey(params);
        return { sid: "SKnew0000000000000000000000000000", secret: "sk_secret_new_value" };
      },
    },
    messaging: { v1: { services: { list: async () => [] } } },
  };

  return { client, numState, appsCreated, keysCreated, updates };
}

describe("safe automatic Twilio provisioning", () => {
  let bizId: string;
  let otherBizId: string;

  beforeEach(async () => {
    setEnv({
      OBP_CREDENTIALS_KEY: KEY,
      APP_ORIGIN: "https://phone.example.com",
      TWILIO_WEBHOOK_BASE_URL: "https://phone.example.com",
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
    await db.delete(telecomProvisioningSnapshots);
    await db.delete(installationTelecomConfig);
    await db.delete(businessPhoneNumbers);
    const now = new Date();
    bizId = newId();
    otherBizId = newId();
    await db.insert(businesses).values([
      { id: bizId, name: "Harborview", slug: `hv-${bizId.slice(0, 6)}`, timeZone: "America/Halifax", createdAt: now, updatedAt: now },
      { id: otherBizId, name: "Other Clinic", slug: `oc-${otherBizId.slice(0, 6)}`, timeZone: "America/Halifax", createdAt: now, updatedAt: now },
    ]);
  });

  afterEach(() => {
    setProvisioningClientFactoryForTests(null);
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    for (const k of Object.keys(savedEnv)) delete savedEnv[k];
    resetEnvCache();
    invalidateRuntimeTelecomConfigCache();
  });

  it("classifies invalid credentials, trial warnings, and suspended accounts clearly", async () => {
    setProvisioningClientFactoryForTests(() =>
      makeMockClient({ accountFetchError: Object.assign(new Error("Auth failed"), { status: 401, code: 20003 }) }).client,
    );
    await expect(
      validateAndSaveTwilioAccount({ businessId: bizId, actorUserId: "u1", accountSid: ACCT, authToken: TOKEN }),
    ).rejects.toThrow(/credentials|Account ID|secret/i);

    setProvisioningClientFactoryForTests(() => makeMockClient({ accountStatus: "suspended" }).client);
    await expect(
      validateAndSaveTwilioAccount({ businessId: bizId, actorUserId: "u1", accountSid: ACCT, authToken: TOKEN }),
    ).rejects.toThrow(/suspended/i);

    setProvisioningClientFactoryForTests(() => makeMockClient({ accountType: "Trial" }).client);
    const saved = await validateAndSaveTwilioAccount({
      businessId: bizId,
      actorUserId: "u1",
      accountSid: ACCT,
      authToken: TOKEN,
    });
    expect(saved.warnings.some((w) => /trial/i.test(w))).toBe(true);
    expect(JSON.stringify(saved.summary)).not.toContain(TOKEN);
  });

  it("discovers numbers, flags cross-workspace assignment, and detects external routing", async () => {
    const db = await getDb();
    const now = new Date();
    await db.insert(businessPhoneNumbers).values({
      id: newId(),
      businessId: otherBizId,
      phoneE164: "+19025550199",
      twilioPhoneNumberSid: "PN99999999999999999999999999999999",
      isPrimary: true,
      smsEnabled: true,
      voiceEnabled: false,
      createdAt: now,
      updatedAt: now,
    });
    const mock = makeMockClient({
      number: { voiceUrl: "https://receptionist.vendor.example/voice" },
      extraNumbers: [{ sid: "PN99999999999999999999999999999999", phoneNumber: "+19025550199" }],
    });
    setProvisioningClientFactoryForTests(() => mock.client);
    await validateAndSaveTwilioAccount({ businessId: bizId, actorUserId: "u1", accountSid: ACCT, authToken: TOKEN });

    const { numbers } = await discoverTwilioNumbers(bizId);
    const main = numbers.find((n) => n.phoneNumber === "+19025550155");
    const other = numbers.find((n) => n.phoneNumber === "+19025550199");
    expect(main?.hasExternalVoice).toBe(true);
    expect(other?.assignedToOtherWorkspace).toBe(true);
  });

  it("creates ZERO voice resources for messaging-only setup and preserves external receptionist routing", async () => {
    const mock = makeMockClient({
      number: { voiceUrl: "https://receptionist.vendor.example/voice" },
    });
    setProvisioningClientFactoryForTests(() => mock.client);
    await validateAndSaveTwilioAccount({ businessId: bizId, actorUserId: "u1", accountSid: ACCT, authToken: TOKEN });

    const plan = await createProvisioningPlan({
      businessId: bizId,
      actorUserId: "u1",
      twilioPhoneNumberSid: mock.numState.sid,
      capabilities: {
        sms: true,
        outboundVoice: false,
        inboundVoice: false,
        externalReceptionist: true,
      },
    });
    expect(plan.resourcesToCreate.filter((r) => /voice|twiml/i.test(r.kind))).toHaveLength(0);

    const applied = await applyProvisioningPlan({
      businessId: bizId,
      actorUserId: "u1",
      snapshotId: plan.snapshotId,
      planHash: plan.planHash,
      confirmed: true,
      acknowledgeConflicts: plan.conflicts.map((c) => c.id),
    });
    expect(applied.status).toBe("applied");
    expect(mock.appsCreated).toHaveLength(0);
    expect(mock.numState.voiceUrl).toBe("https://receptionist.vendor.example/voice");
    expect(mock.numState.smsUrl).toBe("https://phone.example.com/api/twilio/inbound");
  });

  it("rejects stale plans when Twilio state changed after review, and blocks unacknowledged conflicts", async () => {
    const mock = makeMockClient({
      number: { voiceUrl: "https://external.example/voice" },
    });
    setProvisioningClientFactoryForTests(() => mock.client);
    await validateAndSaveTwilioAccount({ businessId: bizId, actorUserId: "u1", accountSid: ACCT, authToken: TOKEN });

    const plan = await createProvisioningPlan({
      businessId: bizId,
      actorUserId: "u1",
      twilioPhoneNumberSid: mock.numState.sid,
      capabilities: {
        sms: true,
        outboundVoice: true,
        inboundVoice: true,
        externalReceptionist: false,
      },
    });
    expect(plan.conflicts.length).toBeGreaterThan(0);

    await expect(
      applyProvisioningPlan({
        businessId: bizId,
        actorUserId: "u1",
        snapshotId: plan.snapshotId,
        planHash: plan.planHash,
        confirmed: true,
        acknowledgeConflicts: [],
      }),
    ).rejects.toThrow(/conflict|external/i);

    // Fresh plan where Twilio state mutates externally between plan and apply -> STALE_PLAN.
    const stalePlan = await createProvisioningPlan({
      businessId: bizId,
      actorUserId: "u1",
      twilioPhoneNumberSid: mock.numState.sid,
      capabilities: {
        sms: true,
        outboundVoice: true,
        inboundVoice: true,
        externalReceptionist: false,
      },
    });
    mock.numState.smsUrl = "https://other.example/sms";
    await expect(
      applyProvisioningPlan({
        businessId: bizId,
        actorUserId: "u1",
        snapshotId: stalePlan.snapshotId,
        planHash: stalePlan.planHash,
        confirmed: true,
        acknowledgeConflicts: stalePlan.conflicts.map((c) => c.id),
      }),
    ).rejects.toThrow(/changed|STALE/i);
  });

  it("reports partial failure accurately and rolls back only unchanged app-applied fields", async () => {
    const mock = makeMockClient({
      updateError: Object.assign(new Error("Twilio outage"), { status: 500, code: 20500 }),
    });
    setProvisioningClientFactoryForTests(() => mock.client);
    await validateAndSaveTwilioAccount({ businessId: bizId, actorUserId: "u1", accountSid: ACCT, authToken: TOKEN });

    const plan = await createProvisioningPlan({
      businessId: bizId,
      actorUserId: "u1",
      twilioPhoneNumberSid: mock.numState.sid,
      capabilities: {
        sms: true,
        outboundVoice: false,
        inboundVoice: false,
        externalReceptionist: true,
      },
    });

    const partial = await applyProvisioningPlan({
      businessId: bizId,
      actorUserId: "u1",
      snapshotId: plan.snapshotId,
      planHash: plan.planHash,
      confirmed: true,
      acknowledgeConflicts: plan.conflicts.map((c) => c.id),
    });
    expect(partial.status).toBe("partial_failure");

    // Clean apply + rollback preserving subsequent external edit on voiceUrl.
    const okMock = makeMockClient({ number: { smsUrl: "https://old.example/sms", voiceUrl: null } });
    setProvisioningClientFactoryForTests(() => okMock.client);
    const plan2 = await createProvisioningPlan({
      businessId: bizId,
      actorUserId: "u1",
      twilioPhoneNumberSid: okMock.numState.sid,
      capabilities: {
        sms: true,
        outboundVoice: false,
        inboundVoice: false,
        externalReceptionist: true,
      },
    });
    const applied = await applyProvisioningPlan({
      businessId: bizId,
      actorUserId: "u1",
      snapshotId: plan2.snapshotId,
      planHash: plan2.planHash,
      confirmed: true,
      acknowledgeConflicts: plan2.conflicts.map((c) => c.id),
    });
    expect(applied.status).toBe("applied");

    // External operator later updates voiceUrl directly in Twilio Console.
    okMock.numState.voiceUrl = "https://later-external.example/voice";
    const rolled = await rollbackProvisioningSnapshot({
      businessId: bizId,
      actorUserId: "u1",
      snapshotId: applied.snapshotId,
    });
    expect(rolled.restoredFields).toContain("Incoming text address");
    expect(okMock.numState.smsUrl).toBe("https://old.example/sms");
    expect(okMock.numState.voiceUrl).toBe("https://later-external.example/voice");

    const db = await getDb();
    const [snap] = await db
      .select()
      .from(telecomProvisioningSnapshots)
      .where(eq(telecomProvisioningSnapshots.id, applied.snapshotId));
    expect(snap.status).toBe("rolled_back");
    vi.restoreAllMocks();
  });

  it("auto-recovers stale interrupted applying snapshots (> 3 min) so operators are never locked out", async () => {
    const db = await getDb();
    const mock = makeMockClient();
    setProvisioningClientFactoryForTests(() => mock.client);
    await validateAndSaveTwilioAccount({ businessId: bizId, actorUserId: "u1", accountSid: ACCT, authToken: TOKEN });

    const stuckId = newId();
    const staleAt = new Date(Date.now() - 5 * 60_000);
    await db.insert(telecomProvisioningSnapshots).values({
      id: stuckId,
      businessId: bizId,
      phoneE164: mock.numState.phoneNumber,
      twilioPhoneNumberSid: mock.numState.sid,
      accountSid: ACCT,
      planHash: "stale-hash",
      status: "applying",
      requestedCapabilities: { sms: true, outboundVoice: false, inboundVoice: false, externalReceptionist: true },
      previousRouting: {},
      stepsLog: [],
      actorUserId: "u1",
      createdAt: staleAt,
      updatedAt: staleAt,
    });

    const freshPlan = await createProvisioningPlan({
      businessId: bizId,
      actorUserId: "u1",
      twilioPhoneNumberSid: mock.numState.sid,
      capabilities: { sms: true, outboundVoice: false, inboundVoice: false, externalReceptionist: true },
    });
    const applied = await applyProvisioningPlan({
      businessId: bizId,
      actorUserId: "u1",
      snapshotId: freshPlan.snapshotId,
      planHash: freshPlan.planHash,
      confirmed: true,
      acknowledgeConflicts: freshPlan.conflicts.map((c) => c.id),
    });
    expect(applied.status).toBe("applied");

    const [recovered] = await db
      .select()
      .from(telecomProvisioningSnapshots)
      .where(eq(telecomProvisioningSnapshots.id, stuckId));
    expect(recovered.status).toBe("partial_failure");
    expect(recovered.errorSummary).toMatch(/stopped before finishing/i);
  });
});
