import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it, vi } from "vitest";

let currentUser = { id: "user-alex", email: "alex@example.test", name: "Alex" };
vi.mock("@/lib/auth/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth/session")>();
  return {
    ...actual,
    requireAllowlistedUser: async () => currentUser,
    getAppSession: async () => ({ user: currentUser }),
  };
});
import { DETAILING_BUSINESS_ID, DETAILING_SLUG } from "@/lib/business/ids";
import { businessMemberships } from "@/db/schema";
import { getDb } from "@/lib/db";
import { resetEnvCache } from "@/lib/env";
import { POST as createCampaignRoute } from "@/app/api/campaigns/route";
import { POST as transitionRoute } from "@/app/api/campaigns/[id]/transition/route";
import { approveCampaign } from "@/lib/campaigns/service";
import { ACTOR, APPROVER, seedCampaignWithImport, validRow } from "./campaign-helpers";

const ORIGIN = "http://127.0.0.1:3000";
const MIA = { id: "test:mia@example.test", email: "mia@example.test", name: "mia" };

function req(body: unknown) {
  return new Request(`http://127.0.0.1:3000/api/campaigns?business=${DETAILING_SLUG}`, {
    method: "POST",
    headers: { Origin: ORIGIN, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function seedMiaMember() {
  process.env.ALLOWED_USER_EMAILS = `${process.env.ALLOWED_USER_EMAILS ?? ""},mia@example.test`;
  resetEnvCache();
  const db = await getDb();
  const now = new Date();
  await db
    .insert(businessMemberships)
    .values({
      id: "90000000-0000-4000-8000-0000000000aa",
      businessId: DETAILING_BUSINESS_ID,
      userId: MIA.id,
      role: "member",
      status: "active",
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing();
}

afterAll(async () => {
  const db = await getDb().catch(() => null);
  if (db) {
    await db.delete(businessMemberships).where(eq(businessMemberships.userId, MIA.id));
  }
});

describe("campaign permission enforcement (regression)", () => {
  it("rejects campaign creation by a plain member", async () => {
    await seedMiaMember();
    currentUser = MIA;
    const res = await createCampaignRoute(req({ name: "Member campaign", bookingUrl: "https://example.com/book" }));
    expect(res.status).toBe(403);
  });

  it("rejects approval transitions by a plain member", async () => {
    await seedMiaMember();
    const { campaign } = await seedCampaignWithImport([validRow({ source_customer_id: "PERM-1" })]);
    currentUser = MIA;
    const res = await transitionRoute(
      new Request(`http://127.0.0.1:3000/api/campaigns/${campaign.id}/transition?business=${DETAILING_SLUG}`, {
        method: "POST",
        headers: { Origin: ORIGIN, "content-type": "application/json" },
        body: JSON.stringify({ action: "approve" }),
      }),
      { params: Promise.resolve({ id: campaign.id }) },
    );
    expect(res.status).toBe(403);
  });

  it("blocks creator self-approval while another approver exists, then allows the other approver", async () => {
    const { campaign } = await seedCampaignWithImport([validRow({ source_customer_id: "PERM-2" })]);
    await expect(approveCampaign(campaign.id, ACTOR)).rejects.toMatchObject({ code: "SELF_APPROVAL", status: 403 });
    const approved = await approveCampaign(campaign.id, APPROVER);
    expect(approved.status).toBe("approved");
  });

  it("allows solo-operator self-approval when no other approver exists", async () => {
    const { campaign } = await seedCampaignWithImport([validRow({ source_customer_id: "PERM-3" })]);
    const db = await getDb();
    // Remove every other membership: ACTOR becomes the sole member (and
    // therefore the sole possible approver) of this business.
    const before = await db.select().from(businessMemberships).where(eq(businessMemberships.businessId, DETAILING_BUSINESS_ID));
    await db.delete(businessMemberships).where(eq(businessMemberships.businessId, DETAILING_BUSINESS_ID));
    const now = new Date();
    await db.insert(businessMemberships).values({
      id: "90000000-0000-4000-8000-0000000000bb",
      businessId: DETAILING_BUSINESS_ID,
      userId: ACTOR.id,
      role: "owner",
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
    try {
      const approved = await approveCampaign(campaign.id, ACTOR);
      expect(approved.status).toBe("approved");
    } finally {
      // Restore the seeded memberships for any later tests in this file.
      await db.insert(businessMemberships).values(before).onConflictDoNothing();
    }
  });
});
