import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { businessMembershipInvites } from "@/db/schema";
import {
  listMemberships,
  provisionUserAccess,
  requireBusinessMembership,
} from "@/lib/business/access";
import { DETAILING_BUSINESS_ID } from "@/lib/business/ids";
import {
  claimInviteByToken,
  createInviteLink,
  listInvites,
  revokeInvite,
} from "@/lib/business/invites";
import { getDb } from "@/lib/db";

/**
 * Fresh-account invitation journeys after the email-verification
 * hardening. Ordinary installs have no mailer, so fresh password
 * accounts are provider-unverified (emailVerified=false). The secure
 * ordinary journey is: inviter shares the single-use link over a
 * private channel → employee signs up with the invited email →
 * token claim binds membership. Bare sign-up with no token must
 * never gain membership (squatting protection).
 */
describe("fresh-account invitation journeys", () => {
  it("email-bound: sign-in alone grants nothing; token claim with the invited email joins", async () => {
    const invite = await createInviteLink({
      businessId: DETAILING_BUSINESS_ID,
      email: "newhire@example.com",
      role: "member",
    });
    // Fresh unverified account signs in (provisioning runs): no claim.
    await provisionUserAccess({ id: "journey-newhire", email: "newhire@example.com", emailVerified: false });
    expect(await listMemberships("journey-newhire")).toEqual([]);
    const [pending] = (await listInvites(DETAILING_BUSINESS_ID)).filter((row) => row.id === invite.id);
    expect(pending.claimedAt).toBeNull();

    // Employee opens the shared link while signed in: claim succeeds.
    const claimed = await claimInviteByToken({
      token: invite.token,
      user: { id: "journey-newhire", email: "newhire@example.com", emailVerified: false },
    });
    expect(claimed.role).toBe("member");
    const access = await requireBusinessMembership({ userId: "journey-newhire", businessId: DETAILING_BUSINESS_ID });
    expect(access.membership.status).toBe("active");
    expect(access.membership.role).toBe("member");
  });

  it("email-bound: a squatter who registered the address first cannot take the seat, and the real invite survives", async () => {
    const invite = await createInviteLink({
      businessId: DETAILING_BUSINESS_ID,
      email: "victim@example.com",
      role: "manager",
    });
    await provisionUserAccess({ id: "journey-squatter", email: "victim@example.com", emailVerified: false });
    expect(await listMemberships("journey-squatter")).toEqual([]);
    await expect(
      claimInviteByToken({ token: invite.token, user: { id: "journey-squatter", email: "someone-else@example.com" } }),
    ).rejects.toMatchObject({ code: "BAD_INVITE_EMAIL" });
    // The real employee (different account id, invited email, token) joins as manager.
    const claimed = await claimInviteByToken({
      token: invite.token,
      user: { id: "journey-real-employee", email: "victim@example.com", emailVerified: false },
    });
    expect(claimed.role).toBe("manager");
  });

  it("link-only: any fresh account holding the link joins with the invited role", async () => {
    const invite = await createInviteLink({
      businessId: DETAILING_BUSINESS_ID,
      role: "admin",
    });
    const claimed = await claimInviteByToken({
      token: invite.token,
      user: { id: "journey-link-user", email: "walkin@example.com", emailVerified: false },
    });
    expect(claimed.role).toBe("admin");
    const access = await requireBusinessMembership({ userId: "journey-link-user", businessId: DETAILING_BUSINESS_ID });
    expect(access.membership.status).toBe("active");
  });

  it("expired and revoked tokens never claim, even with the invited email", async () => {
    const db = await getDb();
    const expired = await createInviteLink({
      businessId: DETAILING_BUSINESS_ID,
      email: "late@example.com",
      role: "member",
      expiresInDays: 1,
    });
    await db.update(businessMembershipInvites)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(businessMembershipInvites.id, expired.id));
    await expect(
      claimInviteByToken({ token: expired.token, user: { id: "journey-late", email: "late@example.com" } }),
    ).rejects.toMatchObject({ code: "BAD_INVITE" });

    const revoked = await createInviteLink({
      businessId: DETAILING_BUSINESS_ID,
      email: "revoked-journey@example.com",
      role: "member",
    });
    await revokeInvite({ businessId: DETAILING_BUSINESS_ID, inviteId: revoked.id });
    await expect(
      claimInviteByToken({ token: revoked.token, user: { id: "journey-revoked", email: "revoked-journey@example.com" } }),
    ).rejects.toMatchObject({ code: "BAD_INVITE" });
    await provisionUserAccess({ id: "journey-revoked", email: "revoked-journey@example.com", emailVerified: true });
    expect(await listMemberships("journey-revoked")).toEqual([]);
  });
});
