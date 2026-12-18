import { DETAILING_BUSINESS_ID, DETAILING_PHONE_E164 } from "@/lib/business/ids";
import { describe, expect, it, vi } from "vitest";
import { calls, conversations } from "@/db/schema";
import { newId } from "@/lib/crypto";
import { getDb } from "@/lib/db";
import { aggregateRtcSamples } from "@/lib/voice/quality";
import { getCallDetailById, listRecentCalls } from "@/lib/voice/queries";
import { GET as callDetailGet } from "@/app/api/calls/[id]/route";

vi.mock("@/lib/auth/session", () => ({
  requireAllowlistedUser: vi.fn(async () => ({ id: "user-alex", email: "alex@example.test", name: "Alex" })),
}));

async function seedCall(input: { mode?: string; status?: string; withQuality?: boolean; displayName?: string | null }) {
  const db = await getDb();
  const conversationId = newId();
  const now = new Date();
  await db.insert(conversations).values({ businessId: DETAILING_BUSINESS_ID,
    id: conversationId,
    remotePhoneE164: `+1902555${String(Math.floor(Math.random() * 9000) + 1000)}`,
    displayName: input.displayName ?? "Test Customer",
    createdAt: now,
    updatedAt: now,
  });
  const callId = newId();
  await db.insert(calls).values({ businessId: DETAILING_BUSINESS_ID, callerIdE164: DETAILING_PHONE_E164,
    id: callId,
    conversationId,
    clientCallId: crypto.randomUUID(),
    twilioParentSid: `CA${newId().replace(/-/g, "").slice(0, 30)}`,
    remotePhoneE164: `+19025550142`,
    direction: "outbound",
    kind: "human",
    mode: input.mode ?? "browser",
    status: input.status ?? "completed",
    durationSeconds: 42,
    initiatedByUserId: "user-alex",
    initiatedByName: "Alex",
    qualitySummary: input.withQuality
      ? aggregateRtcSamples([{ codecName: "opus", mos: 4.1, rtt: 120, jitter: 9 }], { edge: "roaming" })
      : null,
    createdAt: now,
    updatedAt: now,
  });
  return { callId, conversationId };
}

describe("calls queries", () => {
  it("lists recent calls newest first with mode and attribution", async () => {
    const first = await seedCall({ mode: "browser" });
    const second = await seedCall({ mode: "cellular" });
    const list = await listRecentCalls(DETAILING_BUSINESS_ID, 50);
    const ids = list.map((call) => call.id);
    expect(ids).toContain(first.callId);
    expect(ids).toContain(second.callId);
    expect(ids.indexOf(second.callId)).toBeLessThan(ids.indexOf(first.callId));
    const cellular = list.find((call) => call.id === second.callId)!;
    expect(cellular.mode).toBe("cellular");
    expect(cellular.initiatedByName).toBe("Alex");
    expect(cellular.displayName).toBe("Test Customer");
  });

  it("returns full detail including quality for browser calls", async () => {
    const { callId } = await seedCall({ mode: "browser", withQuality: true });
    const detail = await getCallDetailById(DETAILING_BUSINESS_ID, callId);
    expect(detail?.qualitySummary?.codec.predominant).toBe("opus");
    expect(detail?.twilioParentSid).toMatch(/^CA/);
    expect(detail?.durationSeconds).toBe(42);
  });

  it("returns null for unknown calls", async () => {
    expect(await getCallDetailById(DETAILING_BUSINESS_ID, newId())).toBeNull();
  });
});

describe("call detail API", () => {
  it("returns a small workspace-scoped status response without diagnostics", async () => {
    const { callId } = await seedCall({ mode: "browser", status: "in-progress", withQuality: true });
    const response = await callDetailGet(new Request("http://127.0.0.1:3000/api/calls/x?business=detailing&statusOnly=1"), {
      params: Promise.resolve({ id: callId }),
    });
    expect(await response.json()).toEqual({ call: { id: callId, status: "in-progress" } });
    const other = await callDetailGet(new Request("http://127.0.0.1:3000/api/calls/x?business=works&statusOnly=1"), {
      params: Promise.resolve({ id: callId }),
    });
    expect(other.status).toBe(404);
  });
  it("serves internal detail to operators and 404s the rest", async () => {
    const { callId } = await seedCall({ mode: "cellular" });
    const response = await callDetailGet(new Request("http://127.0.0.1:3000/api/calls/x?business=detailing"), {
      params: Promise.resolve({ id: callId }),
    });
    expect(response.status).toBe(200);
    const json = (await response.json()) as { call: { id: string; mode: string } };
    expect(json.call.id).toBe(callId);
    expect(json.call.mode).toBe("cellular");

    const missing = await callDetailGet(new Request("http://127.0.0.1:3000/api/calls/x?business=detailing"), {
      params: Promise.resolve({ id: newId() }),
    });
    expect(missing.status).toBe(404);
    const malformed = await callDetailGet(new Request("http://127.0.0.1:3000/api/calls/x?business=detailing"), {
      params: Promise.resolve({ id: "not-a-uuid" }),
    });
    expect(malformed.status).toBe(404);
  });
});
