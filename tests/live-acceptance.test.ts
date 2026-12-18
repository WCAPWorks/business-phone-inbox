import { afterEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { authUsers, businessMemberships } from "@/db/schema";
import { provisionUserAccess } from "@/lib/business/access";
import {
  DETAILING_BUSINESS_ID,
  DETAILING_PHONE_E164,
  WORKS_BUSINESS_ID,
  WORKS_PHONE_E164,
} from "@/lib/business/ids";
import { listMembers } from "@/lib/business/members";
import { conversationCollabDto, updateConversationCollab } from "@/lib/messages/collaboration";
import { startOutboundConversation } from "@/lib/messages/new-outbound";
import { getDb } from "@/lib/db";
import { newId } from "@/lib/crypto";
import { updateWorkspaceSettings, getWorkspaceSettings } from "@/lib/business/settings";
import { validateAccentColor, normalizeAccentColor } from "@/lib/branding";
import { summarizeCampaignCounts } from "@/lib/campaigns/counts";
import { resetEnvCache } from "@/lib/env";

const savedAllow = process.env.ALLOW_NEW_OUTBOUND;
afterEach(() => {
  process.env.ALLOW_NEW_OUTBOUND = savedAllow;
  resetEnvCache();
});

describe("employee identity resolution (Neon + Better Auth)", () => {
  it("mirrors a Neon-style identity into the local user table at provisioning", async () => {
    await provisionUserAccess({
      id: "live-neon-user-1",
      email: "renee@shop.example.com",
      name: "Renee Alvarez",
      emailVerified: undefined,
    });
    const db = await getDb();
    const [row] = await db.select().from(authUsers).where(eq(authUsers.id, "live-neon-user-1")).limit(1);
    expect(row?.name).toBe("Renee Alvarez");
    expect(row?.email).toBe("renee@shop.example.com");
  });

  it("member directory shows the real name, never a UUID", async () => {
    const now = new Date();
    const db = await getDb();
    await db.insert(businessMemberships).values({
      id: newId(), businessId: DETAILING_BUSINESS_ID, userId: "live-neon-user-1",
      role: "member", status: "active", createdAt: now, updatedAt: now,
    }).onConflictDoNothing();
    await db.insert(businessMemberships).values({
      id: newId(), businessId: DETAILING_BUSINESS_ID, userId: "live-ghost-user-9",
      role: "member", status: "active", createdAt: now, updatedAt: now,
    }).onConflictDoNothing();
    const members = await listMembers(DETAILING_BUSINESS_ID);
    const mirrored = members.find((m) => m.userId === "live-neon-user-1");
    expect(mirrored?.displayName).toBe("Renee Alvarez");
    const ghost = members.find((m) => m.userId === "live-ghost-user-9");
    expect(ghost?.displayName).toBe("Team member");
    for (const member of members) {
      expect(member.displayName).not.toMatch(/^[0-9a-f]{8}-[0-9a-f-]{27,}$/i);
    }
  });

  it("assignment DTO resolves the assignee's display name", async () => {
    process.env.ALLOW_NEW_OUTBOUND = "true";
    resetEnvCache();
    const conv = await startOutboundConversation(DETAILING_BUSINESS_ID, "+19025550142");
    const updated = await updateConversationCollab({
      businessId: DETAILING_BUSINESS_ID,
      conversationId: conv!.id,
      patch: { assignedToUserId: "live-neon-user-1" },
    });
    const dto = await conversationCollabDto(updated);
    expect(dto.assignedToName).toBe("Renee Alvarez");
  });
});

describe("business-number communication scoping", () => {
  it("allows messaging another workspace's business number, refuses only the identical sending number", async () => {
    process.env.ALLOW_NEW_OUTBOUND = "true";
    resetEnvCache();
    // Different workspace (WORKS) number from DETAILING: legitimate distinct-number messaging.
    const conv = await startOutboundConversation(DETAILING_BUSINESS_ID, WORKS_PHONE_E164);
    expect(conv.businessId).toBe(DETAILING_BUSINESS_ID);
    expect(conv.remotePhoneE164).toBe(WORKS_PHONE_E164);
    // Own primary sending number (identical source/destination): refused.
    await expect(startOutboundConversation(DETAILING_BUSINESS_ID, DETAILING_PHONE_E164))
      .rejects.toMatchObject({ code: "INVALID_PHONE" });
    // And the reverse direction for the other workspace.
    const reverse = await startOutboundConversation(WORKS_BUSINESS_ID, DETAILING_PHONE_E164);
    expect(reverse.remotePhoneE164).toBe(DETAILING_PHONE_E164);
  });
});

describe("workspace accent colour", () => {
  it("validates presets and custom hex with a contrast floor", () => {
    expect(validateAccentColor("#2563EB")).toBe("#2563eb");
    expect(validateAccentColor("#0e7c5b")).toBe("#0e7c5b");
    expect(validateAccentColor("#eeeeee")).toBeNull(); // too pale for white button text
    expect(validateAccentColor("blue")).toBeNull();
    expect(validateAccentColor("#fff")).toBeNull();
    expect(normalizeAccentColor(" #AABBCC ")).toBe("#aabbcc");
  });

  it("persists per workspace and rejects invalid values", async () => {
    await updateWorkspaceSettings(DETAILING_BUSINESS_ID, { accentColor: "#2563eb" });
    expect((await getWorkspaceSettings(DETAILING_BUSINESS_ID)).accentColor).toBe("#2563eb");
    expect((await getWorkspaceSettings(WORKS_BUSINESS_ID)).accentColor).toBe("#0e7c5b");
    await expect(updateWorkspaceSettings(DETAILING_BUSINESS_ID, { accentColor: "#f5f5f5" }))
      .rejects.toMatchObject({ code: "BAD_ACCENT_COLOR" });
    await expect(updateWorkspaceSettings(DETAILING_BUSINESS_ID, { accentColor: "red; } body { display:none" }))
      .rejects.toMatchObject({ code: "BAD_ACCENT_COLOR" });
  });
});

describe("campaign totals presentation", () => {
  it("aggregates mutually exclusive statuses into sent/delivered/failed/pending", () => {
    const summary = summarizeCampaignCounts({
      total: 69, pending: 0, sending: 0, sent: 0, delivered: 69,
      undelivered: 0, failed: 0, needsReconciliation: 0,
    });
    expect(summary).toEqual({ total: 69, sent: 69, delivered: 69, failed: 0, pending: 0 });
    const mixed = summarizeCampaignCounts({
      total: 100, pending: 10, sending: 2, sent: 5, delivered: 70,
      undelivered: 3, failed: 7, needsReconciliation: 3,
    });
    expect(mixed.sent).toBe(78);
    expect(mixed.failed).toBe(10);
    expect(mixed.pending).toBe(15);
  });
});
