import { afterEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { businessMembershipInvites, businessMemberships } from "@/db/schema";
import { listMemberships, provisionUserAccess } from "@/lib/business/access";
import { claimInviteByToken, createInviteLink, revokeInvite } from "@/lib/business/invites";
import { changeMemberRole, removeMember } from "@/lib/business/members";
import { getDb } from "@/lib/db";
import { destinationRejection } from "@/lib/phone";
import { updateWorkspaceSettings } from "@/lib/business/settings";
import { buildCellularBridgeTwiml, buildConferenceTwiml } from "@/lib/voice/cellular";
import { buildOutboundDialTwiml } from "@/lib/voice/twiml";
import { DETAILING_BUSINESS_ID, DETAILING_PHONE_E164 } from "@/lib/business/ids";

const savedEnv = { ...process.env };
afterEach(() => {
  delete process.env.OBP_ALLOWED_DESTINATION_COUNTRIES;
  delete process.env.OBP_ALLOW_PREMIUM_DESTINATIONS;
  Object.assign(process.env, savedEnv);
});

async function memberRoles(userId: string) {
  const rows = await listMemberships(userId);
  return rows.filter((row) => row.businessId === DETAILING_BUSINESS_ID).map((row) => row.role);
}

describe("destination policy (toll-fraud control)", () => {
  it("allows CA/US ordinary numbers and refuses premium-rate destinations", () => {
    expect(destinationRejection("+19025550111")).toBeNull();
    expect(destinationRejection("+18005550100")).toBeNull(); // toll-free is ordinary for customers
    expect(destinationRejection("+19009001234")).toMatch(/not allowed/);
  });

  it("refuses other countries by default and honors an explicit allowlist", () => {
    expect(destinationRejection("+442071234567")).toMatch(/country are not enabled/);
    process.env.OBP_ALLOWED_DESTINATION_COUNTRIES = "CA,US,GB";
    expect(destinationRejection("+442071234567")).toBeNull();
    process.env.OBP_ALLOWED_DESTINATION_COUNTRIES = "*";
    expect(destinationRejection("+442071234567")).toBeNull();
    expect(destinationRejection("+19009001234")).toMatch(/not allowed/); // premium still refused
    process.env.OBP_ALLOW_PREMIUM_DESTINATIONS = "1";
    expect(destinationRejection("+19009001234")).toBeNull();
  });
});

describe("call duration caps", () => {
  it("caps every outbound, cellular-bridge, and conference dial", () => {
    expect(buildOutboundDialTwiml({ toE164: "+19025550111", callerId: "+19025550101" })).toContain('timeLimit="3600"');
    expect(buildCellularBridgeTwiml({ toE164: "+19025550111", callerId: "+19025550101" })).toContain('timeLimit="3600"');
    expect(buildConferenceTwiml({ name: "conf-test", callId: crypto.randomUUID(), buffer: "small" })).toContain('timeLimit="3600"');
  });
});

describe("invite revocation and verification (auto-claim path)", () => {
  it("never auto-claims revoked or expired invites on sign-in", async () => {
    const revoked = await createInviteLink({ businessId: DETAILING_BUSINESS_ID, email: "revoked-auto@example.com", role: "member" });
    await revokeInvite({ businessId: DETAILING_BUSINESS_ID, inviteId: revoked.id });
    await provisionUserAccess({ id: "user-revoked-auto", email: "revoked-auto@example.com" });
    expect(await memberRoles("user-revoked-auto")).toEqual([]);

    const expired = await createInviteLink({ businessId: DETAILING_BUSINESS_ID, email: "expired-auto@example.com", role: "member", expiresInDays: 1 });
    const db = await getDb();
    await db.update(businessMembershipInvites)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(businessMembershipInvites.id, expired.id));
    await provisionUserAccess({ id: "user-expired-auto", email: "expired-auto@example.com" });
    expect(await memberRoles("user-expired-auto")).toEqual([]);
  });

  it("does not auto-claim for explicitly unverified accounts, then claims once verified", async () => {
    await createInviteLink({ businessId: DETAILING_BUSINESS_ID, email: "squat-target@example.com", role: "member" });
    await provisionUserAccess({ id: "user-squatter", email: "squat-target@example.com", emailVerified: false });
    expect(await memberRoles("user-squatter")).toEqual([]);
    await provisionUserAccess({ id: "user-squatter", email: "squat-target@example.com", emailVerified: true });
    expect(await memberRoles("user-squatter")).toEqual(["member"]);
  });
});

describe("invite token email binding", () => {
  it("binds email-bound tokens to the invited address but not to provider verification", async () => {
    const invite = await createInviteLink({ businessId: DETAILING_BUSINESS_ID, email: "intended@example.com", role: "member" });
    await expect(
      claimInviteByToken({ token: invite.token, user: { id: "user-other", email: "other@example.com" } }),
    ).rejects.toMatchObject({ code: "BAD_INVITE_EMAIL" });
    // Ordinary installs have no mailer, so a fresh password account is
    // provider-unverified. The single-use token link plus the matching
    // signed-in email is the intended journey and must succeed; bare
    // sign-up squatting (no token) stays blocked by provisionUserAccess.
    const claimed = await claimInviteByToken({
      token: invite.token,
      user: { id: "user-intended", email: "intended@example.com", emailVerified: false },
    });
    expect(claimed.businessId).toBe(DETAILING_BUSINESS_ID);
  });
});

describe("member management hierarchy", () => {
  it("blocks admins from demoting owners or peer admins while owners retain control", async () => {
    const db = await getDb();
    const now = new Date();
    const seed = async (userId: string, role: string) =>
      db.insert(businessMemberships).values({
        id: crypto.randomUUID(), businessId: DETAILING_BUSINESS_ID, userId, role, status: "active", createdAt: now, updatedAt: now,
      }).onConflictDoNothing();
    await seed("hier-owner-1", "owner");
    await seed("hier-owner-2", "owner");
    await seed("hier-admin-1", "admin");
    await seed("hier-admin-2", "admin");

    await expect(
      removeMember({ businessId: DETAILING_BUSINESS_ID, actorUserId: "hier-admin-1", targetUserId: "hier-owner-1" }),
    ).rejects.toMatchObject({ code: "RANK_TOO_LOW" });
    await expect(
      changeMemberRole({ businessId: DETAILING_BUSINESS_ID, actorUserId: "hier-admin-1", targetUserId: "hier-admin-2", role: "member" }),
    ).rejects.toMatchObject({ code: "RANK_TOO_LOW" });
    // Owner managing another owner remains allowed (transfer flow intact).
    await changeMemberRole({ businessId: DETAILING_BUSINESS_ID, actorUserId: "hier-owner-1", targetUserId: "hier-owner-2", role: "admin" });
  });
});

describe("forwarding-number validation", () => {
  it("refuses the workspace's own number and premium destinations", async () => {
    await expect(
      updateWorkspaceSettings(DETAILING_BUSINESS_ID, { voiceForwardingE164: DETAILING_PHONE_E164 }),
    ).rejects.toMatchObject({ code: "BAD_FORWARDING_NUMBER" });
    await expect(
      updateWorkspaceSettings(DETAILING_BUSINESS_ID, { voiceForwardingE164: "+19009001234" }),
    ).rejects.toMatchObject({ code: "BAD_FORWARDING_NUMBER" });
    await expect(
      updateWorkspaceSettings(DETAILING_BUSINESS_ID, { voiceForwardingE164: "+442071234567" }),
    ).rejects.toMatchObject({ code: "BAD_FORWARDING_NUMBER" });
  });
});
