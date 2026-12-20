import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { asc, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  authUsers,
  businessMembershipInvites,
  businessMemberships,
  businessPhoneNumbers,
  businesses,
  campaignImports,
  campaignRecipients,
  campaigns,
  conversations,
  installationState,
  installationTelecomConfig,
  mobileSessions,
  rateLimitEvents,
  scheduledMessages,
  telecomProvisioningSnapshots,
  voicemails,
} from "@/db/schema";
import { DETAILING_BUSINESS_ID, DETAILING_SLUG, WORKS_BUSINESS_ID, WORKS_SLUG } from "@/lib/business/ids";
import { newId } from "@/lib/crypto";
import { getDb } from "@/lib/db";
import { resetEnvCache } from "@/lib/env";
import { invalidateRuntimeTelecomConfigCache } from "@/lib/twilio/runtime-config";
import {
  discoverTwilioNumbers,
  setProvisioningClientFactoryForTests,
  validateAndSaveTwilioAccount,
  type TwilioClientLike,
} from "@/lib/twilio/provisioning";
import { assertCampaignImportRateLimit, RateLimitError, resetInMemoryRateLimitsForTests } from "@/lib/security/rate-limit";
import { mockSmsProvider } from "@/lib/twilio/mock-provider";
import { setSmsProviderForTests } from "@/lib/twilio/provider";

const ORIGIN = "http://127.0.0.1:3000";
const ROOT = resolve(process.cwd());

let activeUser = { id: "sec-member", email: "sec-member@example.test", name: "Sec Member", emailVerified: true };

vi.mock("@/lib/auth/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth/session")>();
  return {
    ...actual,
    requireAllowlistedUser: async () => activeUser,
    getAppSession: async () => ({ user: activeUser }),
  };
});

const redirectMock = vi.fn((url: string) => {
  throw Object.assign(new Error(`REDIRECT:${url}`), { digest: `NEXT_REDIRECT;${url}` });
});
const notFoundMock = vi.fn(() => {
  throw Object.assign(new Error("NOT_FOUND"), { digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
});

vi.mock("next/navigation", () => ({
  redirect: (url: string) => redirectMock(url),
  notFound: () => notFoundMock(),
}));

const mockedAccountNumbers = [
  {
    sid: "PN11111111111111111111111111111111",
    phoneNumber: "+19025550101",
    friendlyName: "Detailing Main",
    capabilities: { sms: true, voice: true, mms: true },
  },
  {
    sid: "PN22222222222222222222222222222222",
    phoneNumber: "+19025550189",
    friendlyName: "Unassigned Line",
    capabilities: { sms: true, voice: false, mms: false },
  },
];

vi.mock("twilio", async (importOriginal) => {
  const actual = await importOriginal<{ default: typeof import("twilio") }>();
  const origFn = actual.default;
  const wrapped = Object.assign(
    (sid: string, token: string, opts?: unknown) => {
      if (process.env.SEC_MOCK_TWILIO_LIST === "1") {
        return {
          incomingPhoneNumbers: {
            list: async () => mockedAccountNumbers,
          },
        };
      }
      return origFn(sid, token, opts as never);
    },
    origFn,
  );
  return { ...actual, default: wrapped };
});

import {
  exchangeMobileCode,
  issueMobileCode,
  refreshMobileSession,
  requireMobileUser,
} from "@/lib/auth/mobile";
import { provisionUserAccess, requireInstallationTelecomAdmin } from "@/lib/business/access";
import { createInviteLink } from "@/lib/business/invites";
import { addBusinessPhone, updateWorkspaceSettings } from "@/lib/business/settings";
import { listAccountNumbers } from "@/lib/twilio/connection";
import {
  approveCampaign,
  confirmCompliance,
  createCampaign,
  importRecipients,
  invalidateApproval,
  submitForReview,
  testSendCampaign,
} from "@/lib/campaigns/service";
import {
  checkLiveGates,
  pauseCampaign,
  pendingSendCount,
  processBatch,
  resumeCampaign,
  sendOneRecipient,
  startSending,
} from "@/lib/campaigns/sender";
import { suppressPhone, unsuppressPhone } from "@/lib/campaigns/suppression";
import {
  createScheduledMessage,
  MAX_PENDING_SCHEDULED_PER_BUSINESS,
  MAX_PENDING_SCHEDULED_PER_CONVERSATION,
  MAX_SCHEDULE_HORIZON_MS,
  processDueScheduledMessages,
} from "@/lib/jobs/scheduled";
import { mintPreflightToken } from "@/lib/voice/preflight";
import { POST as installClaimPost } from "@/app/api/install/claim/route";
import { POST as mobileExchangePost } from "@/app/api/mobile/auth/exchange/route";
import { POST as mobileRefreshPost } from "@/app/api/mobile/auth/refresh/route";
import { POST as mobilePreflightPost } from "@/app/api/mobile/voice/preflight/route";
import { POST as campaignTransitionPost } from "@/app/api/campaigns/[id]/transition/route";
import { GET as voicemailAudioGet } from "@/app/api/voicemails/[id]/audio/route";
import CampaignsListPage from "@/app/w/[slug]/campaigns/page";
import CampaignDetailPage from "@/app/w/[slug]/campaigns/[id]/page";
import { ACTOR, APPROVER, buildCsv, freshPhone, seedCampaignWithImport, validRow } from "./campaign-helpers";

const savedEnv = { ...process.env };
const createdUserIds: string[] = [];
const createdBizIds: string[] = [];

function postJson(url: string, body: unknown, headers: Record<string, string> = {}) {
  return new Request(url, {
    method: "POST",
    headers: { Origin: ORIGIN, "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

async function seedUserWithRole(businessId: string, role: string, prefix: string, emailVerified = true) {
  const db = await getDb();
  const id = `${prefix}-${newId().slice(0, 8)}`;
  const email = `${id}@example.test`;
  const now = new Date();
  createdUserIds.push(id);
  await db.insert(authUsers).values({
    id,
    name: prefix,
    email,
    emailVerified,
    createdAt: now,
    updatedAt: now,
  });
  await db.insert(businessMemberships).values({
    id: newId(),
    businessId,
    userId: id,
    role,
    status: "active",
    createdAt: now,
    updatedAt: now,
  });
  return { id, email, name: prefix, emailVerified };
}

beforeEach(() => {
  redirectMock.mockClear();
  notFoundMock.mockClear();
  resetInMemoryRateLimitsForTests();
  mockSmsProvider.reset();
  setSmsProviderForTests(mockSmsProvider);
  process.env.ALLOWED_USER_EMAILS = "";
  process.env.ALLOW_LIVE_SMS_CAMPAIGNS = "true";
  process.env.ALLOW_MOCK_SEND = "true";
  process.env.TWILIO_LIVE_SEND_ENABLED = "false";
  process.env.TWILIO_VOICE_ENABLED = "true";
  process.env.TWILIO_VOICE_TWIML_APP_SID = "APvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvv";
  process.env.TWILIO_VOICE_PREFLIGHT_TWIML_APP_SID = "APpppppppppppppppppppppppppppppppp";
  resetEnvCache();
  invalidateRuntimeTelecomConfigCache();
});

afterEach(() => {
  setProvisioningClientFactoryForTests(null);
  delete process.env.SEC_MOCK_TWILIO_LIST;
  delete process.env.OBP_INSTALL_TOKEN;
  delete process.env.OBP_CREDENTIALS_KEY;
  delete process.env.OBP_ALLOWED_DESTINATION_COUNTRIES;
  for (const [k, v] of Object.entries(savedEnv)) {
    process.env[k] = v;
  }
  resetEnvCache();
  invalidateRuntimeTelecomConfigCache();
});

afterAll(async () => {
  const db = await getDb().catch(() => null);
  if (!db) return;
  for (const uid of createdUserIds) {
    await db.delete(mobileSessions).where(eq(mobileSessions.userId, uid)).catch(() => undefined);
    await db.delete(businessMemberships).where(eq(businessMemberships.userId, uid)).catch(() => undefined);
    await db.delete(authUsers).where(eq(authUsers.id, uid)).catch(() => undefined);
  }
  for (const bid of createdBizIds) {
    await db.delete(businessPhoneNumbers).where(eq(businessPhoneNumbers.businessId, bid)).catch(() => undefined);
    await db.delete(businessMemberships).where(eq(businessMemberships.businessId, bid)).catch(() => undefined);
    await db.delete(businesses).where(eq(businesses.id, bid)).catch(() => undefined);
  }
});

describe("Finding 3: mobile auth, PKCE, allowlist revocation, absolute expiry, and email verification", () => {
  it("prevents unverified Better Auth accounts from auto-claiming email-bound invites via mobile sessions", async () => {
    const db = await getDb();
    const id = `unver-${newId().slice(0, 8)}`;
    const email = `${id}@example.test`;
    const now = new Date();
    createdUserIds.push(id);
    await db.insert(authUsers).values({ id, name: "Unverified", email, emailVerified: false, createdAt: now, updatedAt: now });
    await createInviteLink({ businessId: DETAILING_BUSINESS_ID, email, role: "admin" });

    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const code = await issueMobileCode({ id, email, name: "Unverified" }, challenge);
    const exchanged = await exchangeMobileCode(code, verifier);
    const user = await requireMobileUser(
      new Request(`${ORIGIN}/api/mobile/workspaces`, { headers: { authorization: `Bearer ${exchanged.accessToken}` } }),
    );
    await provisionUserAccess(user);
    const rows = await db.select().from(businessMemberships).where(eq(businessMemberships.userId, id));
    expect(rows).toHaveLength(0);
    await db.delete(businessMembershipInvites).where(eq(businessMembershipInvites.email, email));
  });

  it("revokes mobile sessions when removed from allowlist or past the 90-day absolute cap", async () => {
    const db = await getDb();
    const u = { id: `mob-${newId().slice(0, 8)}`, email: `mob-${newId().slice(0, 6)}@example.test`, name: "Mob" };
    createdUserIds.push(u.id);
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const code = await issueMobileCode(u, challenge);
    const session = await exchangeMobileCode(code, verifier);

    // Past 90-day absolute lifetime cannot refresh.
    const firstSessionRow = (await db.select().from(mobileSessions).where(eq(mobileSessions.userId, u.id)))[0];
    await db.update(mobileSessions)
      .set({ createdAt: new Date(Date.now() - 91 * 24 * 60 * 60_000) })
      .where(eq(mobileSessions.id, firstSessionRow.id));
    await expect(refreshMobileSession(session.refreshToken)).rejects.toThrow();

    // Removed from allowlist triggers revocation on use.
    const code2 = await issueMobileCode(u, challenge);
    const session2 = await exchangeMobileCode(code2, verifier);
    process.env.ALLOWED_USER_EMAILS = "only-admin@example.test";
    resetEnvCache();
    await expect(refreshMobileSession(session2.refreshToken)).rejects.toThrow();
    const stored = await db.select().from(mobileSessions).where(eq(mobileSessions.userId, u.id));
    const secondStored = stored.find((row) => row.id !== firstSessionRow.id);
    expect(secondStored?.revokedAt).not.toBeNull();
  });

  it("rate-limits mobile exchange and refresh endpoints", async () => {
    let exchange429 = 0;
    let refresh429 = 0;
    for (let i = 0; i < 25; i += 1) {
      const exRes = await mobileExchangePost(
        postJson(`${ORIGIN}/api/mobile/auth/exchange`, { code: "bad", codeVerifier: "bad" }, { "x-real-ip": "198.51.100.10" }),
      );
      if (exRes.status === 429) exchange429 += 1;
      const rfRes = await mobileRefreshPost(
        postJson(`${ORIGIN}/api/mobile/auth/refresh`, { refreshToken: "bad" }, { "x-real-ip": "198.51.100.11" }),
      );
      if (rfRes.status === 429) refresh429 += 1;
    }
    expect(exchange429).toBeGreaterThan(0);
    expect(refresh429).toBeGreaterThan(0);
  });
});

describe("Finding 4: cross-tenant isolation and telecom safeguards", () => {
  it("excludes other workspaces' Twilio numbers from listAccountNumbers(businessId)", async () => {
    process.env.SEC_MOCK_TWILIO_LIST = "1";
    const worksNumbers = await listAccountNumbers(WORKS_BUSINESS_ID);
    expect(worksNumbers.map((n) => n.phoneNumber)).not.toContain("+19025550101");
    expect(worksNumbers.map((n) => n.phoneNumber)).toContain("+19025550189");
  });

  it("redacts cross-workspace webhook metadata in discoverTwilioNumbers", async () => {
    const db = await getDb();
    const key = randomBytes(32).toString("hex");
    const savedSid = process.env.TWILIO_ACCOUNT_SID;
    const savedTok = process.env.TWILIO_AUTH_TOKEN;
    const savedKey = process.env.TWILIO_API_KEY_SID;
    const savedSec = process.env.TWILIO_API_KEY_SECRET;
    const savedVSid = process.env.TWILIO_VOICE_API_KEY_SID;
    const savedVSec = process.env.TWILIO_VOICE_API_KEY_SECRET;
    const savedVApp = process.env.TWILIO_VOICE_TWIML_APP_SID;
    try {
      delete process.env.TWILIO_ACCOUNT_SID;
      delete process.env.TWILIO_AUTH_TOKEN;
      delete process.env.TWILIO_API_KEY_SID;
      delete process.env.TWILIO_API_KEY_SECRET;
      delete process.env.TWILIO_VOICE_API_KEY_SID;
      delete process.env.TWILIO_VOICE_API_KEY_SECRET;
      delete process.env.TWILIO_VOICE_TWIML_APP_SID;
      process.env.OBP_CREDENTIALS_KEY = key;
      resetEnvCache();
      invalidateRuntimeTelecomConfigCache();

      const mockClient: TwilioClientLike = {
        api: { v2010: { accounts: (sid) => ({ fetch: async () => ({ sid, type: "Full", status: "active" }) }) } },
        incomingPhoneNumbers: Object.assign(
          () => ({ fetch: async () => { throw new Error("unused"); }, update: async () => ({}) }),
          {
            list: async () => [
              {
                sid: "PN33333333333333333333333333333333",
                phoneNumber: "+19025550101",
                friendlyName: "Secret Detailing Label",
                capabilities: { sms: true, mms: true, voice: true },
                smsUrl: "https://secret-tenant.example/sms",
                voiceUrl: "https://secret-tenant.example/voice",
                trunkSid: "TK11111111111111111111111111111111",
              },
            ],
          },
        ),
        applications: { list: async () => [], create: async () => ({ sid: "AP1" }) },
        newKeys: { create: async () => ({ sid: "SK1", secret: "sec" }) },
        messaging: { v1: { services: { list: async () => [] } } },
      };
      setProvisioningClientFactoryForTests(() => mockClient);
      await validateAndSaveTwilioAccount({
        businessId: DETAILING_BUSINESS_ID,
        actorUserId: ACTOR.id,
        accountSid: "AC" + "3".repeat(32),
        authToken: "tok_redaction_test_secret_1234",
      });
      const result = await discoverTwilioNumbers(WORKS_BUSINESS_ID);
      const other = result.numbers.find((n) => n.phoneNumber === "+19025550101");
      expect(other?.assignedToOtherWorkspace).toBe(true);
      expect(other?.friendlyName).toBeNull();
      expect(other?.smsUrl).toBeNull();
      expect(other?.voiceUrl).toBeNull();
      expect(other?.trunkSid).toBeNull();
    } finally {
      await db.delete(telecomProvisioningSnapshots).catch(() => undefined);
      await db.delete(installationTelecomConfig).catch(() => undefined);
      process.env.TWILIO_ACCOUNT_SID = savedSid;
      process.env.TWILIO_AUTH_TOKEN = savedTok;
      process.env.TWILIO_API_KEY_SID = savedKey;
      process.env.TWILIO_API_KEY_SECRET = savedSec;
      process.env.TWILIO_VOICE_API_KEY_SID = savedVSid;
      process.env.TWILIO_VOICE_API_KEY_SECRET = savedVSec;
      process.env.TWILIO_VOICE_TWIML_APP_SID = savedVApp;
      resetEnvCache();
      invalidateRuntimeTelecomConfigCache();
    }
  });

  it("rejects duplicate Twilio phone SIDs, invalid SID format, and unsafe greeting URLs", async () => {
    const validSid = "PN44444444444444444444444444444444";
    const firstPhone = freshPhone();
    const secondPhone = freshPhone();
    await expect(
      addBusinessPhone({ businessId: DETAILING_BUSINESS_ID, phoneE164: firstPhone, twilioPhoneNumberSid: "not-a-sid" }),
    ).rejects.toMatchObject({ code: "BAD_PHONE_SID", status: 400 });

    const added = await addBusinessPhone({ businessId: DETAILING_BUSINESS_ID, phoneE164: firstPhone, twilioPhoneNumberSid: validSid });
    try {
      await expect(
        addBusinessPhone({ businessId: WORKS_BUSINESS_ID, phoneE164: secondPhone, twilioPhoneNumberSid: validSid }),
      ).rejects.toMatchObject({ code: "PHONE_SID_TAKEN", status: 409 });
    } finally {
      const db = await getDb();
      await db.delete(businessPhoneNumbers).where(eq(businessPhoneNumbers.id, added.id));
    }

    await expect(
      updateWorkspaceSettings(DETAILING_BUSINESS_ID, { voicemailGreetingUrl: "https://127.0.0.1/greeting.mp3" }),
    ).rejects.toMatchObject({ code: "BAD_GREETING_URL", status: 400 });
    await expect(
      updateWorkspaceSettings(DETAILING_BUSINESS_ID, { voicemailGreetingUrl: "https://user:pass@cdn.example.com/a.mp3" }),
    ).rejects.toMatchObject({ code: "BAD_GREETING_URL", status: 400 });
    await expect(
      updateWorkspaceSettings(DETAILING_BUSINESS_ID, { voicemailGreetingUrl: "https://169.254.169.254/latest/meta-data" }),
    ).rejects.toMatchObject({ code: "BAD_GREETING_URL", status: 400 });
  });

  it("blocks secondary workspace admins while allowing owner, co-admin, and ownership-transfer fallback", async () => {
    const db = await getDb();
    // Installation owner and co-admin belong to Detailing; secondary admin belongs ONLY to Works.
    const installOwner = await seedUserWithRole(DETAILING_BUSINESS_ID, "owner", "sec-inst-owner");
    const coAdmin = await seedUserWithRole(DETAILING_BUSINESS_ID, "admin", "sec-inst-coadmin");
    const secAdmin = await seedUserWithRole(WORKS_BUSINESS_ID, "admin", "sec-works-admin");
    const [existingState] = await db.select().from(installationState).where(eq(installationState.id, 1)).limit(1);
    const savedInitBy = existingState?.initializedByUserId ?? null;
    try {
      if (existingState) {
        await db.update(installationState).set({ initializedByUserId: installOwner.id }).where(eq(installationState.id, 1));
      } else {
        await db.insert(installationState).values({
          id: 1,
          initializedAt: new Date(),
          initializedByUserId: installOwner.id,
          createdAt: new Date(),
        });
      }
      // Positive: installation owner can manage shared telecom config.
      await expect(
        requireInstallationTelecomAdmin(installOwner.id, {
          business: { id: DETAILING_BUSINESS_ID, name: "Detailing", slug: DETAILING_SLUG },
          membership: { id: "m0", role: "owner", status: "active" },
        }),
      ).resolves.toBeUndefined();

      // Positive: co-admin sharing the owner's primary workspace can manage shared telecom config.
      await expect(
        requireInstallationTelecomAdmin(coAdmin.id, {
          business: { id: DETAILING_BUSINESS_ID, name: "Detailing", slug: DETAILING_SLUG },
          membership: { id: "m0b", role: "admin", status: "active" },
        }),
      ).resolves.toBeUndefined();

      // Negative: secondary-only admin is blocked.
      await expect(
        requireInstallationTelecomAdmin(secAdmin.id, {
          business: { id: WORKS_BUSINESS_ID, name: "Works", slug: WORKS_SLUG },
          membership: { id: "m1", role: "admin", status: "active" },
        }),
      ).rejects.toMatchObject({ code: "INSTALLATION_ADMIN_REQUIRED", status: 403 });

      // Ownership transfer + removal fallback: removed original initializer falls back to earliest-created workspace.
      const [earliestBiz] = await db.select({ id: businesses.id }).from(businesses).orderBy(asc(businesses.createdAt), asc(businesses.id)).limit(1);
      const removedOwnerId = `removed-owner-${newId().slice(0, 8)}`;
      const fallbackAdmin = await seedUserWithRole(earliestBiz.id, "owner", "sec-fallback-owner");
      const laterBizId = newId();
      createdBizIds.push(laterBizId);
      await db.insert(businesses).values({
        id: laterBizId,
        name: "Later Secondary",
        slug: `later-sec-${laterBizId.slice(0, 8)}`,
        createdAt: new Date(Date.now() + 60_000),
        updatedAt: new Date(Date.now() + 60_000),
      });
      const laterAdmin = await seedUserWithRole(laterBizId, "admin", "sec-later-admin");
      await db.update(installationState).set({ initializedByUserId: removedOwnerId }).where(eq(installationState.id, 1));

      await expect(
        requireInstallationTelecomAdmin(fallbackAdmin.id, {
          business: { id: earliestBiz.id, name: "Primary", slug: "primary" },
          membership: { id: "m2", role: "owner", status: "active" },
        }),
      ).resolves.toBeUndefined();

      await expect(
        requireInstallationTelecomAdmin(laterAdmin.id, {
          business: { id: laterBizId, name: "Later Secondary", slug: "later-sec" },
          membership: { id: "m3", role: "admin", status: "active" },
        }),
      ).rejects.toMatchObject({ code: "INSTALLATION_ADMIN_REQUIRED", status: 403 });
    } finally {
      if (existingState) {
        await db.update(installationState).set({ initializedByUserId: savedInitBy }).where(eq(installationState.id, 1));
      } else {
        await db.delete(installationState).where(eq(installationState.id, 1));
      }
    }
  });

  it("isolates suppression lists per workspace inside pendingSendCount", async () => {
    const phone = freshPhone();
    const { campaign } = await seedCampaignWithImport([validRow({ phone_e164: phone, source_customer_id: "ISO-1" })], "SuppressionIso");
    await approveCampaign(campaign.id, APPROVER);
    await suppressPhone({ businessId: WORKS_BUSINESS_ID, phone, reason: "other biz", source: "manual" });
    try {
      expect(await pendingSendCount(campaign.id, DETAILING_BUSINESS_ID)).toBe(1);
    } finally {
      await unsuppressPhone({ businessId: WORKS_BUSINESS_ID, phone, reason: "cleanup", source: "manual" });
    }
  });
});

describe("Finding 5: workspace page and API RBAC enforcement", () => {
  it("redirects plain members away from campaign pages and hides non-existent IDs behind 403 on transition", async () => {
    const member = await seedUserWithRole(DETAILING_BUSINESS_ID, "member", "sec-plain-member");
    activeUser = member;

    await expect(
      CampaignsListPage({ params: Promise.resolve({ slug: DETAILING_SLUG }) }),
    ).rejects.toThrow(/REDIRECT:\/w\/detailing\/inbox/);

    await expect(
      CampaignDetailPage({ params: Promise.resolve({ slug: DETAILING_SLUG, id: newId() }) }),
    ).rejects.toThrow(/REDIRECT:\/w\/detailing\/inbox/);

    const transitionRes = await campaignTransitionPost(
      postJson(`${ORIGIN}/api/campaigns/${newId()}/transition?business=${DETAILING_SLUG}`, { action: "approve" }),
      { params: Promise.resolve({ id: newId() }) },
    );
    expect(transitionRes.status).toBe(403);
  });

  it("blocks mobile preflight requests from accounts with no workspace memberships", async () => {
    const db = await getDb();
    const orphanId = `orphan-${newId().slice(0, 8)}`;
    const orphanEmail = `${orphanId}@example.test`;
    const now = new Date();
    createdUserIds.push(orphanId);
    await db.insert(authUsers).values({ id: orphanId, name: "Orphan", email: orphanEmail, emailVerified: true, createdAt: now, updatedAt: now });
    const verifier = randomBytes(32).toString("base64url");
    const code = await issueMobileCode({ id: orphanId, email: orphanEmail, name: "Orphan" }, createHash("sha256").update(verifier).digest("base64url"));
    const session = await exchangeMobileCode(code, verifier);
    const res = await mobilePreflightPost(
      postJson(`${ORIGIN}/api/mobile/voice/preflight`, {}, { authorization: `Bearer ${session.accessToken}` }),
    );
    expect(res.status).toBe(403);
  });
});

describe("Findings 6 & 8: persistent rate limits, spoofed IP resistance, and scheduling bounds", () => {
  it("throttles repeated failed install claims per user without locking out a legitimate founder", async () => {
    const db = await getDb();
    const attacker = await seedUserWithRole(DETAILING_BUSINESS_ID, "member", "sec-claimant");
    const founderId = `sec-founder-${newId().slice(0, 8)}`;
    const founderEmail = `${founderId}@example.test`;
    const now = new Date();
    createdUserIds.push(founderId);
    await db.insert(authUsers).values({ id: founderId, name: "Founder", email: founderEmail, emailVerified: true, createdAt: now, updatedAt: now });
    const installToken = "x".repeat(40);
    process.env.OBP_INSTALL_TOKEN = installToken;
    resetEnvCache();
    const [existingState] = await db.select().from(installationState).where(eq(installationState.id, 1)).limit(1);
    if (existingState) {
      await db.update(installationState).set({ initializedAt: null, initializedByUserId: null }).where(eq(installationState.id, 1));
    }
    let claimedBizId: string | null = null;
    try {
      const { NOTICE_VERSION } = await import("@/lib/notice");
      // Account A fails 6 times across rotating X-Forwarded-For headers and gets 429.
      activeUser = attacker;
      let saw429 = false;
      for (let i = 0; i < 8; i += 1) {
        const res = await installClaimPost(
          postJson(
            `${ORIGIN}/api/install/claim`,
            { noticeVersion: NOTICE_VERSION, token: "wrong-token-12345", workspaceName: "Test Co" },
            { "x-forwarded-for": `203.0.113.${i + 1}` },
          ),
        );
        if (res.status === 429) {
          saw429 = true;
          break;
        }
      }
      expect(saw429).toBe(true);

      // Account B (distinct IP, valid token) must NOT be locked out by Account A's failures.
      activeUser = { id: founderId, email: founderEmail, name: "Founder", emailVerified: true };
      const okRes = await installClaimPost(
        postJson(
          `${ORIGIN}/api/install/claim`,
          { noticeVersion: NOTICE_VERSION, token: installToken, workspaceName: "Legit Co" },
          { "x-real-ip": "198.51.100.77" },
        ),
      );
      expect(okRes.status).toBe(200);
      const body = (await okRes.json()) as { ok: boolean; businessId?: string };
      expect(body.ok).toBe(true);
      claimedBizId = body.businessId ?? null;
    } finally {
      if (claimedBizId) createdBizIds.push(claimedBizId);
      await db.delete(rateLimitEvents).where(eq(rateLimitEvents.userId, attacker.id)).catch(() => undefined);
      if (existingState) {
        await db.update(installationState)
          .set({ initializedAt: existingState.initializedAt, initializedByUserId: existingState.initializedByUserId })
          .where(eq(installationState.id, 1));
      }
    }
  });

  it("enforces scheduled message horizon and per-conversation pending caps", async () => {
    const db = await getDb();
    const convId = newId();
    const now = new Date();
    await db.insert(conversations).values({
      id: convId,
      businessId: DETAILING_BUSINESS_ID,
      remotePhoneE164: freshPhone(),
      createdAt: now,
      updatedAt: now,
    });

    await expect(
      createScheduledMessage({
        user: ACTOR,
        businessId: DETAILING_BUSINESS_ID,
        businessSlug: DETAILING_SLUG,
        conversationId: convId,
        body: "Too far out",
        scheduledFor: new Date(Date.now() + MAX_SCHEDULE_HORIZON_MS + 86_400_000),
      }),
    ).rejects.toMatchObject({ code: "TIME_TOO_FAR", status: 400 });

    const rows = Array.from({ length: MAX_PENDING_SCHEDULED_PER_CONVERSATION }, (_, i) => ({
      id: newId(),
      businessId: DETAILING_BUSINESS_ID,
      conversationId: convId,
      createdByUserId: ACTOR.id,
      createdByName: ACTOR.name,
      body: `msg ${i}`,
      scheduledFor: new Date(Date.now() + 3600_000),
      status: "pending",
      clientRequestId: newId(),
      attempts: 0,
      createdAt: now,
      updatedAt: now,
    }));
    await db.insert(scheduledMessages).values(rows);
    await expect(
      createScheduledMessage({
        user: ACTOR,
        businessId: DETAILING_BUSINESS_ID,
        businessSlug: DETAILING_SLUG,
        conversationId: convId,
        body: "One too many",
        scheduledFor: new Date(Date.now() + 3600_000),
      }),
    ).rejects.toMatchObject({ code: "SCHEDULE_LIMIT_REACHED", status: 429 });
    await db.delete(scheduledMessages).where(eq(scheduledMessages.conversationId, convId));
  });

  it("rate-limits preflight token minting and campaign imports under concurrent requests via Postgres", async () => {
    const preflightUser = { id: `pf-conc-${newId().slice(0, 8)}`, email: "pf-conc@example.test" };
    const preflightResults = await Promise.all(
      Array.from({ length: 10 }, () => mintPreflightToken(preflightUser)),
    );
    const admittedPreflight = preflightResults.filter((r) => r.ok);
    const blockedPreflight = preflightResults.filter((r) => !r.ok && r.code === "RATE_LIMIT" && r.status === 429);
    expect(admittedPreflight).toHaveLength(6);
    expect(blockedPreflight).toHaveLength(4);

    const freshActorId = `imp-conc-${newId().slice(0, 8)}`;
    const freshCampaignId = newId();
    const importResults = await Promise.allSettled(
      Array.from({ length: 14 }, () => assertCampaignImportRateLimit(freshActorId, freshCampaignId)),
    );
    const admittedImports = importResults.filter((r) => r.status === "fulfilled");
    const blockedImports = importResults.filter(
      (r) => r.status === "rejected" && r.reason instanceof RateLimitError,
    );
    expect(admittedImports).toHaveLength(10);
    expect(blockedImports).toHaveLength(4);
  });

  it("cancels scheduled messages when creator loses membership or permission, delivers when authorized, and enforces concurrent cap", async () => {
    const db = await getDb();
    const now = new Date();
    const convId = newId();
    await db.insert(conversations).values({
      id: convId,
      businessId: DETAILING_BUSINESS_ID,
      remotePhoneE164: freshPhone(),
      createdAt: now,
      updatedAt: now,
    });
    const revokedMember = await seedUserWithRole(DETAILING_BUSINESS_ID, "member", "sched-revoked");
    const activeMember = await seedUserWithRole(DETAILING_BUSINESS_ID, "member", "sched-active");
    const dueRevokedId = newId();
    const dueActiveId = newId();

    await db.insert(scheduledMessages).values([
      {
        id: dueRevokedId,
        businessId: DETAILING_BUSINESS_ID,
        conversationId: convId,
        createdByUserId: revokedMember.id,
        createdByName: revokedMember.name,
        body: "Should not send after revocation",
        scheduledFor: new Date(Date.now() - 5_000),
        status: "pending",
        clientRequestId: newId(),
        attempts: 0,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: dueActiveId,
        businessId: DETAILING_BUSINESS_ID,
        conversationId: convId,
        createdByUserId: activeMember.id,
        createdByName: activeMember.name,
        body: "Authorized scheduled message",
        scheduledFor: new Date(Date.now() - 4_000),
        status: "pending",
        clientRequestId: newId(),
        attempts: 0,
        createdAt: now,
        updatedAt: now,
      },
    ]);
    await db.update(businessMemberships)
      .set({ status: "inactive" })
      .where(eq(businessMemberships.userId, revokedMember.id));

    try {
      await processDueScheduledMessages(25);
      const [revokedAfter] = await db.select().from(scheduledMessages).where(eq(scheduledMessages.id, dueRevokedId));
      const [activeAfter] = await db.select().from(scheduledMessages).where(eq(scheduledMessages.id, dueActiveId));
      expect(revokedAfter?.status).toBe("cancelled");
      expect(activeAfter?.status).toBe("sent");
      expect(mockSmsProvider.sends.some((m) => m.body === "Should not send after revocation")).toBe(false);
      expect(mockSmsProvider.sends.some((m) => m.body === "Authorized scheduled message")).toBe(true);

      // Concurrent queue cap: seed 48 pending, fire 5 concurrently -> exactly 2 succeed, 3 hit 429.
      await db.insert(scheduledMessages).values(
        Array.from({ length: MAX_PENDING_SCHEDULED_PER_CONVERSATION - 2 }, (_, i) => ({
          id: newId(),
          businessId: DETAILING_BUSINESS_ID,
          conversationId: convId,
          createdByUserId: activeMember.id,
          createdByName: activeMember.name,
          body: `seed ${i}`,
          scheduledFor: new Date(Date.now() + 3600_000),
          status: "pending",
          clientRequestId: newId(),
          attempts: 0,
          createdAt: now,
          updatedAt: now,
        })),
      );
      const race = await Promise.allSettled(
        Array.from({ length: 5 }, (_, i) =>
          createScheduledMessage({
            user: activeMember,
            businessId: DETAILING_BUSINESS_ID,
            businessSlug: DETAILING_SLUG,
            conversationId: convId,
            body: `race ${i}`,
            scheduledFor: new Date(Date.now() + 3600_000),
          }),
        ),
      );
      expect(race.filter((r) => r.status === "fulfilled")).toHaveLength(2);
      expect(
        race.filter((r) => r.status === "rejected" && (r.reason as { code?: string; status?: number }).code === "SCHEDULE_LIMIT_REACHED" && (r.reason as { status?: number }).status === 429),
      ).toHaveLength(3);
    } finally {
      await db.delete(scheduledMessages).where(eq(scheduledMessages.conversationId, convId));
    }
  });

  it("enforces workspace-wide pending scheduled message cap atomically across distinct conversations", async () => {
    const db = await getDb();
    const now = new Date();
    const bizId = newId();
    createdBizIds.push(bizId);
    await db.insert(businesses).values({
      id: bizId,
      name: "Scheduled Cap Biz",
      slug: `sched-cap-${bizId.slice(0, 8)}`,
      createdAt: now,
      updatedAt: now,
    });
    const member = await seedUserWithRole(bizId, "member", "sched-bizcap");
    const convIds = Array.from({ length: 6 }, () => newId());
    await db.insert(conversations).values(
      convIds.map((id) => ({
        id,
        businessId: bizId,
        remotePhoneE164: freshPhone(),
        createdAt: now,
        updatedAt: now,
      })),
    );
    // Seed 41, 41, 41, 41, 41, 42 = 247 pending rows (every conversation stays under 50).
    const seedCounts = [41, 41, 41, 41, 41, 42];
    const seedRows = seedCounts.flatMap((n, idx) =>
      Array.from({ length: n }, (_, i) => ({
        id: newId(),
        businessId: bizId,
        conversationId: convIds[idx],
        createdByUserId: member.id,
        createdByName: member.name,
        body: `biz-seed-${idx}-${i}`,
        scheduledFor: new Date(Date.now() + 3600_000),
        status: "pending",
        clientRequestId: newId(),
        attempts: 0,
        createdAt: now,
        updatedAt: now,
      })),
    );
    expect(seedRows).toHaveLength(MAX_PENDING_SCHEDULED_PER_BUSINESS - 3);
    await db.insert(scheduledMessages).values(seedRows);

    try {
      const results = await Promise.allSettled(
        convIds.map((conversationId, idx) =>
          createScheduledMessage({
            user: member,
            businessId: bizId,
            businessSlug: `sched-cap-${bizId.slice(0, 8)}`,
            conversationId,
            body: `biz-race-${idx}`,
            scheduledFor: new Date(Date.now() + 3600_000),
          }),
        ),
      );
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(3);
      expect(
        results.filter(
          (r) =>
            r.status === "rejected" &&
            (r.reason as { code?: string; status?: number }).code === "SCHEDULE_LIMIT_REACHED" &&
            (r.reason as { status?: number }).status === 429,
        ),
      ).toHaveLength(3);
      const remaining = await db.select({ id: scheduledMessages.id }).from(scheduledMessages).where(eq(scheduledMessages.businessId, bizId));
      expect(remaining).toHaveLength(MAX_PENDING_SCHEDULED_PER_BUSINESS);
    } finally {
      await db.delete(scheduledMessages).where(eq(scheduledMessages.businessId, bizId));
      await db.delete(conversations).where(eq(conversations.businessId, bizId));
    }
  });
});

describe("Finding 7: campaign business logic safeguards", () => {
  it("enforces post-approval timestamps, clears test sends on invalidation, pauses when disabled, and blocks manifest drift on resume", async () => {
    const db = await getDb();
    const { campaign } = await seedCampaignWithImport([validRow({ source_customer_id: "BL-1" })], "BizLogic1");
    await approveCampaign(campaign.id, APPROVER);
    const past = new Date(Date.now() - 60 * 60_000);
    await db.update(campaigns)
      .set({ complianceConfirmedAt: past, testSendStatus: "sent", testSendAt: past })
      .where(eq(campaigns.id, campaign.id));
    const gates = await checkLiveGates(campaign.id, DETAILING_BUSINESS_ID);
    expect(gates.find((g) => g.code === "COMPLIANCE")?.ok).toBe(false);
    expect(gates.find((g) => g.code === "TEST_SEND")?.ok).toBe(false);

    const invalidated = await invalidateApproval(campaign.id, APPROVER, "test invalidation");
    expect(invalidated.testSendStatus).toBeNull();
    expect(invalidated.testSendAt).toBeNull();

    // Start, pause, drift manifest, then resume must fail.
    await approveCampaign(campaign.id, APPROVER);
    await confirmCompliance(campaign.id, ACTOR, true);
    await testSendCampaign({ campaignId: campaign.id, to: freshPhone(), actor: ACTOR });
    await db.update(campaigns).set({ status: "paused" }).where(eq(campaigns.id, campaign.id));
    const [recipient] = await db.select().from(campaignRecipients).where(eq(campaignRecipients.campaignId, campaign.id));
    await db.update(campaignRecipients).set({ renderedBodyHash: "tampered" }).where(eq(campaignRecipients.id, recipient.id));
    await expect(resumeCampaign({ campaignId: campaign.id, actor: ACTOR })).rejects.toMatchObject({ code: "MANIFEST_DRIFT" });

    // Re-running processBatch after campaign flag is turned off auto-pauses.
    const { campaign: c2 } = await seedCampaignWithImport([validRow({ source_customer_id: "BL-2" })], "BizLogic2");
    await approveCampaign(c2.id, APPROVER);
    await confirmCompliance(c2.id, ACTOR, true);
    await testSendCampaign({ campaignId: c2.id, to: freshPhone(), actor: ACTOR });
    await db.update(campaigns).set({ status: "sending" }).where(eq(campaigns.id, c2.id));
    process.env.ALLOW_LIVE_SMS_CAMPAIGNS = "false";
    resetEnvCache();
    const res = await processBatch({ campaignId: c2.id, actor: ACTOR });
    expect(res.status).toBe("paused");
    expect(res.sent).toBe(0);
  });

  it("blocks self-approval by the latest CSV importer and blocks disallowed destinations at send time", async () => {
    const { campaign } = await seedCampaignWithImport([validRow({ source_customer_id: "IMP-SOD-1" })], "ImportSod");
    // Move back to draft so APPROVER imports the replacement list.
    const db = await getDb();
    await db.update(campaigns).set({ status: "draft" }).where(eq(campaigns.id, campaign.id));
    await importRecipients({
      campaignId: campaign.id,
      csvText: buildCsv([validRow({ source_customer_id: "IMP-SOD-2" })]),
      filename: "replacement.csv",
      actor: APPROVER,
    });
    await db.update(campaigns).set({ status: "review" }).where(eq(campaigns.id, campaign.id));
    await expect(approveCampaign(campaign.id, APPROVER)).rejects.toMatchObject({ code: "SELF_APPROVAL", status: 403 });

    // Disallowed destination rejected even if a recipient row was modified post-import.
    const [r] = await db.select().from(campaignRecipients).where(eq(campaignRecipients.campaignId, campaign.id));
    const outcome = await sendOneRecipient({
      campaignId: campaign.id,
      recipient: { ...r, phoneE164: "+19009001234", renderedBody: "Test msg", renderedBodyHash: createHash("sha256").update("Test msg").digest("hex") },
      actor: ACTOR,
    });
    expect(outcome).toBe("failed");
  });

  it("serializes concurrent distinct and duplicate campaign recipient imports cleanly", async () => {
    const db = await getDb();
    const freshCampaign = await createCampaign({
      businessId: DETAILING_BUSINESS_ID,
      name: "Concurrent Import Campaign",
      actor: ACTOR,
    });
    const csvA = buildCsv([
      validRow({ source_customer_id: "CA-1", first_name: "Ana" }),
      validRow({ source_customer_id: "CA-2", first_name: "Ben" }),
    ]);
    const csvB = buildCsv([
      validRow({ source_customer_id: "CB-1", first_name: "Cara" }),
      validRow({ source_customer_id: "CB-2", first_name: "Dan" }),
      validRow({ source_customer_id: "CB-3", first_name: "Eli" }),
    ]);

    const distinctRace = await Promise.allSettled([
      importRecipients({ campaignId: freshCampaign.id, csvText: csvA, filename: "a.csv", actor: ACTOR }),
      importRecipients({ campaignId: freshCampaign.id, csvText: csvB, filename: "b.csv", actor: ACTOR }),
    ]);
    expect(distinctRace.every((r) => r.status === "fulfilled")).toBe(true);
    const [afterDistinct] = await db.select().from(campaigns).where(eq(campaigns.id, freshCampaign.id));
    const storedRows = await db.select().from(campaignRecipients).where(eq(campaignRecipients.campaignId, freshCampaign.id));
    expect(storedRows).toHaveLength(afterDistinct.sourceRowCount);
    const prefixes = new Set(storedRows.map((row) => row.sourceCustomerId?.slice(0, 2)));
    expect(prefixes.size).toBe(1);

    const csvDup = buildCsv([validRow({ source_customer_id: "DUP-1", first_name: "Same" })]);
    const dupRace = await Promise.allSettled([
      importRecipients({ campaignId: freshCampaign.id, csvText: csvDup, filename: "dup1.csv", actor: ACTOR }),
      importRecipients({ campaignId: freshCampaign.id, csvText: csvDup, filename: "dup2.csv", actor: ACTOR }),
    ]);
    expect(dupRace.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(
      dupRace.filter((r) => r.status === "rejected" && (r.reason as { code?: string }).code === "DUPLICATE_IMPORT"),
    ).toHaveLength(1);

    await db.delete(campaignImports).where(eq(campaignImports.campaignId, freshCampaign.id));
    await db.delete(campaignRecipients).where(eq(campaignRecipients.campaignId, freshCampaign.id));
    await db.delete(campaigns).where(eq(campaigns.id, freshCampaign.id));
  });

  it("supports the full legitimate campaign lifecycle and solo-operator self-approval", async () => {
    const db = await getDb();
    const targetPhone1 = freshPhone();
    const targetPhone2 = freshPhone();
    const testPhone = freshPhone();
    const campaign = await createCampaign({
      businessId: DETAILING_BUSINESS_ID,
      name: "Legitimate Lifecycle",
      actor: ACTOR,
    });
    await importRecipients({
      campaignId: campaign.id,
      csvText: buildCsv([
        validRow({ source_customer_id: "LC-1", phone_e164: targetPhone1 }),
        validRow({ source_customer_id: "LC-2", phone_e164: targetPhone2 }),
      ]),
      filename: "lifecycle.csv",
      actor: ACTOR,
    });
    await submitForReview(campaign.id, ACTOR);
    await approveCampaign(campaign.id, APPROVER);
    await confirmCompliance(campaign.id, ACTOR, true);
    const testResult = await testSendCampaign({ campaignId: campaign.id, to: testPhone, actor: ACTOR });
    expect(testResult.ok).toBe(true);
    const firstBatch = await startSending({ campaignId: campaign.id, actor: ACTOR, confirmation: "SEND 2", batchSize: 1 });
    expect(firstBatch.sent).toBe(1);
    await pauseCampaign(campaign.id, ACTOR);
    const resumed = await resumeCampaign({ campaignId: campaign.id, actor: ACTOR, batchSize: 5 });
    expect(resumed.status).toBe("completed");
    expect(resumed.sent).toBe(1);
    expect(mockSmsProvider.sends.filter((m) => m.to === targetPhone1 || m.to === targetPhone2)).toHaveLength(2);

    // Solo-operator workspace can still self-approve.
    const soloBizId = newId();
    createdBizIds.push(soloBizId);
    const now = new Date();
    await db.insert(businesses).values({
      id: soloBizId,
      name: "Solo Shop",
      slug: `solo-${soloBizId.slice(0, 8)}`,
      createdAt: now,
      updatedAt: now,
    });
    await db.insert(businessPhoneNumbers).values({
      id: newId(),
      businessId: soloBizId,
      phoneE164: freshPhone(),
      smsEnabled: true,
      voiceEnabled: true,
      isPrimary: true,
      createdAt: now,
      updatedAt: now,
    });
    const soloOwner = await seedUserWithRole(soloBizId, "owner", "sec-solo-owner");
    const soloCampaign = await createCampaign({ businessId: soloBizId, name: "Solo Campaign", actor: soloOwner });
    await importRecipients({
      campaignId: soloCampaign.id,
      csvText: buildCsv([validRow({ source_customer_id: "SOLO-1" })]),
      filename: "solo.csv",
      actor: soloOwner,
    });
    await submitForReview(soloCampaign.id, soloOwner);
    const approvedSolo = await approveCampaign(soloCampaign.id, soloOwner);
    expect(approvedSolo.status).toBe("approved");

    await db.delete(campaignImports).where(eq(campaignImports.campaignId, soloCampaign.id));
    await db.delete(campaignRecipients).where(eq(campaignRecipients.campaignId, soloCampaign.id));
    await db.delete(campaigns).where(eq(campaigns.id, soloCampaign.id));
  });
});

describe("Findings 9–13: service worker, workflow, voicemail CSRF, and Python assert", () => {
  it("makes GET /api/voicemails/[id]/audio strictly read-only, rejects cross-site, and sets CORP same-origin", async () => {
    const member = await seedUserWithRole(DETAILING_BUSINESS_ID, "member", "sec-vm-user");
    activeUser = member;
    const db = await getDb();
    const vmId = newId();
    const now = new Date();
    await db.insert(voicemails).values({
      id: vmId,
      businessId: DETAILING_BUSINESS_ID,
      fromE164: freshPhone(),
      toE164: "+19025550101",
      recordingSid: "RE" + "1".repeat(32),
      durationSeconds: 5,
      status: "new",
      createdAt: now,
      updatedAt: now,
    });

    const crossSite = await voicemailAudioGet(
      new Request(`${ORIGIN}/api/voicemails/${vmId}/audio?business=${DETAILING_SLUG}`, {
        headers: { "sec-fetch-site": "cross-site" },
      }),
      { params: Promise.resolve({ id: vmId }) },
    );
    expect(crossSite.status).toBe(403);

    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 })) as unknown as typeof fetch;
    try {
      const okRes = await voicemailAudioGet(
        new Request(`${ORIGIN}/api/voicemails/${vmId}/audio?business=${DETAILING_SLUG}`, {
          headers: { "sec-fetch-site": "same-origin" },
        }),
        { params: Promise.resolve({ id: vmId }) },
      );
      expect(okRes.status).toBe(200);
      expect(okRes.headers.get("cross-origin-resource-policy")).toBe("same-origin");
      expect(okRes.headers.get("cache-control")).toContain("no-store");
    } finally {
      globalThis.fetch = origFetch;
    }
    const [after] = await db.select().from(voicemails).where(eq(voicemails.id, vmId));
    expect(after?.status).toBe("new");
    await db.delete(voicemails).where(eq(voicemails.id, vmId));
  });

  it("enforces service worker caching, header guards, legacy cleanup, and cross-origin push isolation behaviourally", async () => {
    const handlers = new Map<string, (event: Record<string, unknown>) => void>();
    const stores = new Map<string, Map<string, Response>>();
    stores.set("obp-shell-v4", new Map());
    stores.set("obp-push-state-v1", new Map([["/__obp_push_owner", new Response("account-a")]]));
    const openCache = async (name: string) => {
      if (!stores.has(name)) stores.set(name, new Map());
      const store = stores.get(name)!;
      return {
        match: async (req: Request | string) => store.get(typeof req === "string" ? req : req.url),
        put: async (req: Request | string, res: Response) => {
          store.set(typeof req === "string" ? req : req.url, res);
        },
        addAll: async () => undefined,
      };
    };
    const matchAll = async (req: Request) => {
      for (const store of stores.values()) {
        const hit = store.get(req.url);
        if (hit) return hit;
      }
      return undefined;
    };
    const makeBasicResponse = (body: string, headers: Record<string, string> = {}, status = 200) => {
      const res = new Response(body, { status, headers });
      Object.defineProperty(res, "type", { value: "basic" });
      return res;
    };
    let nextFetchResponse = makeBasicResponse("console.log(1)", { "cache-control": "public, max-age=31536000" });
    const fetchMock = vi.fn(async () => nextFetchResponse);
    const sameOriginPost = vi.fn();
    const crossOriginPost = vi.fn();
    const showNotification = vi.fn(async () => undefined);
    const setAppBadge = vi.fn(async () => undefined);

    runInNewContext(readFileSync(resolve(ROOT, "public/sw.js"), "utf8"), {
      URL,
      Headers,
      Response,
      Request,
      navigator: { setAppBadge },
      fetch: fetchMock,
      caches: {
        open: openCache,
        match: matchAll,
        keys: async () => Array.from(stores.keys()),
        delete: async (k: string) => stores.delete(k),
      },
      self: {
        location: { origin: "https://messages.test" },
        addEventListener: (name: string, cb: (event: Record<string, unknown>) => void) => handlers.set(name, cb),
        clients: {
          claim: async () => undefined,
          matchAll: async () => [
            { url: "https://messages.test/w/works/inbox", postMessage: sameOriginPost },
            { url: "https://other.test/phish", postMessage: crossOriginPost },
          ],
        },
        registration: { showNotification },
      },
    });

    const dispatchFetch = async (url: string, init: RequestInit & { mode?: RequestMode } = {}) => {
      const req = new Request(url, init);
      let responded: Promise<Response> | undefined;
      handlers.get("fetch")!({ request: req, respondWith: (p: Promise<Response>) => { responded = p; } });
      if (responded) await responded;
      return Boolean(responded);
    };

    // Non-cacheable paths/requests are bypassed entirely.
    expect(await dispatchFetch("https://messages.test/api/conversations")).toBe(false);
    expect(await dispatchFetch("https://messages.test/media/private.png")).toBe(false);
    expect(await dispatchFetch("https://messages.test/w/works/inbox", { headers: { accept: "text/html" } })).toBe(false);
    expect(await dispatchFetch("https://evil.test/_next/static/app.js")).toBe(false);
    expect(await dispatchFetch("https://messages.test/_next/static/app.js", { headers: { authorization: "Bearer secret" } })).toBe(false);

    // Clean static responses ARE cached in obp-shell-v5.
    nextFetchResponse = makeBasicResponse("ok", { "cache-control": "public, max-age=31536000" });
    expect(await dispatchFetch("https://messages.test/_next/static/app.js")).toBe(true);
    nextFetchResponse = makeBasicResponse("icon", { "cache-control": "public, max-age=31536000" });
    expect(await dispatchFetch("https://messages.test/icons/icon-192.png")).toBe(true);
    const v5 = stores.get("obp-shell-v5")!;
    expect(v5.has("https://messages.test/_next/static/app.js")).toBe(true);
    expect(v5.has("https://messages.test/icons/icon-192.png")).toBe(true);

    // Static responses carrying Set-Cookie, no-store, or private are NOT cached.
    nextFetchResponse = makeBasicResponse("a", { "set-cookie": "sid=secret" });
    await dispatchFetch("https://messages.test/_next/static/cookie.js");
    nextFetchResponse = makeBasicResponse("b", { "cache-control": "no-store" });
    await dispatchFetch("https://messages.test/_next/static/nostore.js");
    nextFetchResponse = makeBasicResponse("c", { "cache-control": "private, max-age=60" });
    await dispatchFetch("https://messages.test/_next/static/private.js");
    expect(v5.has("https://messages.test/_next/static/cookie.js")).toBe(false);
    expect(v5.has("https://messages.test/_next/static/nostore.js")).toBe(false);
    expect(v5.has("https://messages.test/_next/static/private.js")).toBe(false);

    // activate removes legacy obp-shell-v4 while preserving obp-shell-v5 and obp-push-state-v1.
    let activateWork: Promise<unknown> | undefined;
    handlers.get("activate")!({ waitUntil: (p: Promise<unknown>) => { activateWork = p; } });
    await activateWork;
    expect(stores.has("obp-shell-v4")).toBe(false);
    expect(stores.has("obp-shell-v5")).toBe(true);
    expect(stores.has("obp-push-state-v1")).toBe(true);

    // push sanitizes malicious URL/conversationId and ignores cross-origin WindowClients.
    let pushWork: Promise<unknown> | undefined;
    handlers.get("push")!({
      data: {
        json: () => ({
          recipient: "account-a",
          title: "New message",
          body: "Open app",
          url: "https://evil.test/steal",
          conversationId: "not-a-uuid",
        }),
      },
      waitUntil: (p: Promise<unknown>) => { pushWork = p; },
    });
    await pushWork;
    expect(crossOriginPost).not.toHaveBeenCalled();
    expect(sameOriginPost).toHaveBeenCalledWith({
      type: "obp:push",
      kind: "inbound",
      conversationId: null,
      url: "/",
    });
  });
});

describe("Static configuration and script hygiene checks", () => {
  it("disables checkout credential persistence in dependency-checks.yml and avoids bare assert in efficiency-concurrency.py", () => {
    const workflow = readFileSync(resolve(ROOT, ".github/workflows/dependency-checks.yml"), "utf8");
    const checkoutMatches = workflow.match(/uses:\s*actions\/checkout@/g) ?? [];
    const persistFalseMatches = workflow.match(/persist-credentials:\s*false/g) ?? [];
    expect(checkoutMatches.length).toBeGreaterThan(0);
    expect(persistFalseMatches.length).toBeGreaterThanOrEqual(checkoutMatches.length);

    const py = readFileSync(resolve(ROOT, "scripts/efficiency-concurrency.py"), "utf8");
    expect(py).not.toMatch(/^\s*assert\s+/m);
    expect(py).toContain("raise RuntimeError(");
  });
});
