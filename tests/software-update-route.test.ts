import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

type TestUser = { id: string; email: string; name: string };
const OWNER: TestUser = { id: "user-update-owner", email: "update-owner@example.test", name: "Owner" };
const MEMBER: TestUser = { id: "user-update-member", email: "update-member@example.test", name: "Member" };

let currentUser: TestUser | null = OWNER;
vi.mock("@/lib/auth/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth/session")>();
  return {
    ...actual,
    getAppSession: async () => (currentUser ? { user: currentUser } : null),
  };
});
import { DETAILING_BUSINESS_ID } from "@/lib/business/ids";
import { businessMemberships } from "@/db/schema";
import { getDb } from "@/lib/db";
import { resetEnvCache } from "@/lib/env";
import { APP_VERSION } from "@/lib/constants";
import { GET } from "@/app/api/software-update/route";

async function seedMembership(user: TestUser, role: string, idSuffix: string) {
  const db = await getDb();
  const now = new Date();
  await db
    .insert(businessMemberships)
    .values({
      id: `91000000-0000-4000-8000-0000000000${idSuffix}`,
      businessId: DETAILING_BUSINESS_ID,
      userId: user.id,
      role,
      status: "active",
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing();
}

beforeAll(async () => {
  delete process.env.OBP_CHECK_FOR_UPDATES;
  delete process.env.CHECK_FOR_UPDATES;
  resetEnvCache();
  await seedMembership(OWNER, "owner", "01");
  await seedMembership(MEMBER, "member", "02");
});

afterAll(async () => {
  const db = await getDb().catch(() => null);
  if (db) {
    await db.delete(businessMemberships).where(eq(businessMemberships.userId, OWNER.id));
    await db.delete(businessMemberships).where(eq(businessMemberships.userId, MEMBER.id));
  }
});

describe("GET /api/software-update", () => {
  it("rejects signed-out requests", async () => {
    currentUser = null;
    const res = await GET();
    expect(res.status).toBe(401);
  });

  it("rejects plain members", async () => {
    currentUser = MEMBER;
    const res = await GET();
    expect(res.status).toBe(403);
  });

  it("reports the installed version to owners with checking off by default and no outbound call", async () => {
    currentUser = OWNER;
    const fetchSpy = vi.fn(async () => {
      throw new Error("outbound fetch must not happen while the check is disabled");
    });
    vi.stubGlobal("fetch", fetchSpy);
    try {
      const res = await GET();
      expect(res.status).toBe(200);
      const body = (await res.json()) as { enabled: boolean; current: string };
      expect(body.enabled).toBe(false);
      expect(body.current).toBe(APP_VERSION);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
