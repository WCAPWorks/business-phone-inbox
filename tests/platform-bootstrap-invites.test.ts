import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { businessMemberships, businesses, installationState } from "@/db/schema";
import { claimInstallation, getInstallationStatus } from "@/lib/install/bootstrap";
import { claimInviteByToken, createInviteLink, listInvites, revokeInvite } from "@/lib/business/invites";
import { changeMemberRole, removeMember, transferOwnership } from "@/lib/business/members";
import { normalizeRole, roleHasPermission } from "@/lib/business/permissions";
import { DETAILING_BUSINESS_ID } from "@/lib/business/ids";
import { NOTICE_VERSION } from "@/lib/notice";
import { getDb } from "@/lib/db";
import { resetEnvCache } from "@/lib/env";

const TOKEN = "test-install-token-0123456789abcdef";
const admin = { id: "bootstrap-admin", email: "owner@newbusiness.example", name: "Owner" };

async function resetInstallation() {
  const db = await getDb();
  await db.update(installationState).set({ initializedAt: null, initializedByUserId: null }).where(eq(installationState.id, 1));
}

beforeEach(async () => {
  process.env.OBP_INSTALL_TOKEN = TOKEN;
  resetEnvCache();
  await resetInstallation();
});

afterEach(() => {
  delete process.env.OBP_INSTALL_TOKEN;
  resetEnvCache();
});

describe("first-run bootstrap claim", () => {
  it("rejects a wrong token without initializing", async () => {
    await expect(claimInstallation({ token: "wrong-token-123456", user: admin, workspaceName: "New Biz" }))
      .rejects.toMatchObject({ status: 401, code: "BAD_INSTALL_TOKEN" });
    expect(await getInstallationStatus()).toEqual({ initialized: false });
  });

  it("claims once, creates the workspace and owner, then refuses re-claims", async () => {
    const result = await claimInstallation({
      token: TOKEN,
      user: admin,
      workspaceName: "New Biz",
      phoneE164: "+19025550177",
      timeZone: "America/Toronto",
    });
    expect(result.slug).toBe("new-biz");
    const [record] = await (await getDb()).select().from(installationState);
    expect(record).toMatchObject({ noticeVersion: NOTICE_VERSION, onboardingStep: "twilio", initializedByUserId: admin.id, initializedAt: expect.any(Date) });
    expect(await getInstallationStatus()).toEqual({ initialized: true });
    const db = await getDb();
    const [biz] = await db.select().from(businesses).where(eq(businesses.id, result.businessId));
    expect(biz?.name).toBe("New Biz");
    expect(biz?.voiceMode).toBe("disabled");
    const memberships = await db.select().from(businessMemberships).where(eq(businessMemberships.businessId, result.businessId));
    expect(memberships).toHaveLength(1);
    expect(memberships[0]).toMatchObject({ userId: admin.id, role: "owner", status: "active" });

    await expect(claimInstallation({ token: TOKEN, user: admin, workspaceName: "Second Biz" }))
      .rejects.toMatchObject({ status: 409, code: "ALREADY_INITIALIZED" });
  });

  it("lets only one of two concurrent claims win", async () => {
    const other = { id: "bootstrap-rival", email: "rival@example.com", name: "Rival" };
    const results = await Promise.allSettled([
      claimInstallation({ token: TOKEN, user: admin, workspaceName: "Race One" }),
      claimInstallation({ token: TOKEN, user: other, workspaceName: "Race Two" }),
    ]);
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({ code: "ALREADY_INITIALIZED" });
    expect(await getInstallationStatus()).toEqual({ initialized: true });
  });
});

describe("invitation links", () => {
  it("claims by token exactly once and creates membership", async () => {
    const invite = await createInviteLink({ businessId: DETAILING_BUSINESS_ID, email: "newhire@example.com", role: "member" });
    expect(invite.token.length).toBeGreaterThanOrEqual(32);
    const claimed = await claimInviteByToken({ token: invite.token, user: { id: "user-newhire", email: "newhire@example.com" } });
    expect(claimed.businessId).toBe(DETAILING_BUSINESS_ID);
    await expect(claimInviteByToken({ token: invite.token, user: { id: "user-second", email: "second@example.com" } }))
      .rejects.toMatchObject({ code: "BAD_INVITE" });
  });


  it("refuses expired and revoked invitations", async () => {
    const expired = await createInviteLink({ businessId: DETAILING_BUSINESS_ID, email: "late@example.com", role: "member", expiresInDays: 1 });
    const db = await getDb();
    const { businessMembershipInvites } = await import("@/db/schema");
    await db.update(businessMembershipInvites)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(businessMembershipInvites.id, expired.id));
    await expect(claimInviteByToken({ token: expired.token, user: { id: "user-late", email: "late@example.com" } }))
      .rejects.toMatchObject({ code: "BAD_INVITE" });

    const revoked = await createInviteLink({ businessId: DETAILING_BUSINESS_ID, email: "revoked@example.com", role: "member" });
    await revokeInvite({ businessId: DETAILING_BUSINESS_ID, inviteId: revoked.id });
    await expect(claimInviteByToken({ token: revoked.token, user: { id: "user-revoked", email: "revoked@example.com" } }))
      .rejects.toMatchObject({ code: "BAD_INVITE" });

    const listed = await listInvites(DETAILING_BUSINESS_ID);
    expect(listed.find((i) => i.id === revoked.id)?.revokedAt).toBeTruthy();
    expect(listed.every((i) => !("tokenHash" in i))).toBe(true);
  });

  it("link-only invites claim by token regardless of email", async () => {
    const invite = await createInviteLink({ businessId: DETAILING_BUSINESS_ID, email: null, role: "manager" });
    expect(invite.email).toContain("@invite.invalid");
    const claimed = await claimInviteByToken({ token: invite.token, user: { id: "user-linkonly", email: "someone@example.com" } });
    expect(claimed.role).toBe("manager");
  });
});

describe("roles and ownership guards", () => {
  it("maps legacy roles and enforces the permission matrix", () => {
    expect(normalizeRole("sales")).toBe("manager");
    expect(normalizeRole("owner")).toBe("owner");
    expect(normalizeRole("anything")).toBe("member");
    expect(roleHasPermission("owner", "manage_team")).toBe(true);
    expect(roleHasPermission("admin", "export_data")).toBe(true);
    expect(roleHasPermission("manager", "manage_team")).toBe(false);
    expect(roleHasPermission("sales", "approve_campaigns")).toBe(true);
    expect(roleHasPermission("member", "manage_campaigns")).toBe(false);
    expect(roleHasPermission("member", "send_messages")).toBe(true);
  });

  it("protects the last owner and transfers ownership safely", async () => {
    // Demo Detailing seed has several owners (test users). Use a fresh
    // single-owner workspace claimed above-style via direct insert.
    const db = await getDb();
    const bizId = crypto.randomUUID();
    const now = new Date();
    await db.insert(businesses).values({ id: bizId, name: "Guard Biz", slug: `guard-${bizId.slice(0, 8)}`, createdAt: now, updatedAt: now });
    await db.insert(businessMemberships).values([
      { id: crypto.randomUUID(), businessId: bizId, userId: "guard-owner", role: "owner", status: "active", createdAt: now, updatedAt: now },
      { id: crypto.randomUUID(), businessId: bizId, userId: "guard-member", role: "member", status: "active", createdAt: now, updatedAt: now },
    ]);

    await expect(changeMemberRole({ businessId: bizId, actorUserId: "guard-owner", targetUserId: "guard-owner", role: "member" }))
      .rejects.toMatchObject({ code: "LAST_OWNER" });
    await expect(removeMember({ businessId: bizId, actorUserId: "guard-member", targetUserId: "guard-owner" }))
      .rejects.toMatchObject({ code: "LAST_OWNER" });
    await expect(transferOwnership({ businessId: bizId, actorUserId: "guard-member", targetUserId: "guard-owner" }))
      .rejects.toMatchObject({ code: "NOT_OWNER" });

    await transferOwnership({ businessId: bizId, actorUserId: "guard-owner", targetUserId: "guard-member" });
    const rows = await db.select().from(businessMemberships).where(eq(businessMemberships.businessId, bizId));
    expect(rows.find((r) => r.userId === "guard-member")?.role).toBe("owner");
    expect(rows.find((r) => r.userId === "guard-owner")?.role).toBe("admin");

    await removeMember({ businessId: bizId, actorUserId: "guard-member", targetUserId: "guard-owner" });
    const after = await db.select().from(businessMemberships).where(eq(businessMemberships.businessId, bizId));
    expect(after).toHaveLength(1);
  });
});
