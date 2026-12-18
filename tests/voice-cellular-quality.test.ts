import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { calls, conversations } from "@/db/schema";
import { DETAILING_BUSINESS_ID } from "@/lib/business/ids";
import { newId } from "@/lib/crypto";
import { getDb } from "@/lib/db";
import { resetEnvCache } from "@/lib/env";
import { classifyCellularQuality, enrichCellularQuality, parseCarrierSummary, setInsightsFetcherForTests } from "@/lib/voice/cellular-quality";

const customerSid = `CA${"b".repeat(32)}`;
const summary = {
  processing_state: "complete", tags: ["high_jitter"],
  to: { carrier: "Example Carrier", connection: "mobile" },
  properties: { pdd_ms: 225, last_sip_response_num: 200 },
  carrier_edge: { properties: { media_region: "us1", edge_location: "ashburn", direction: "outbound" }, metrics: {
    inbound: { codec_name: "PCMU", packets_lost: 4, packets_loss_percentage: 0.4, jitter: { average: 9, max: 38 }, latency: { average: 15 } },
    outbound: { codec_name: "PCMU", packets_lost: 0, packets_loss_percentage: 0, jitter: { average: 2, max: 5 } },
  } },
};

async function callRow(childSid: string | null = customerSid, status = "completed") {
  const db = await getDb();
  const conversationId = newId();
  const id = newId();
  const operatorSid = `CA${newId().replace(/-/g, "")}`;
  const uniqueChildSid = childSid ? `CA${newId().replace(/-/g, "")}` : null;
  const now = new Date();
  await db.insert(conversations).values({ id: conversationId, businessId: DETAILING_BUSINESS_ID, remotePhoneE164: `+1902555${String(Math.floor(Math.random() * 9000) + 1000)}`, createdAt: now, updatedAt: now });
  await db.insert(calls).values({ id, businessId: DETAILING_BUSINESS_ID, conversationId, clientCallId: newId(), twilioParentSid: operatorSid, twilioChildSid: uniqueChildSid, remotePhoneE164: "+19025550123", mode: "cellular", status, createdAt: now, updatedAt: now, endedAt: status === "completed" ? now : null });
  const [row] = await db.select().from(calls).where(eq(calls.id, id));
  return row!;
}

beforeEach(() => { process.env.TWILIO_VOICE_INSIGHTS_ENABLED = "true"; resetEnvCache(); });
afterEach(() => { setInsightsFetcherForTests(null); process.env.TWILIO_VOICE_INSIGHTS_ENABLED = "false"; resetEnvCache(); });

describe("cellular Voice Insights", () => {
  it("extracts only documented carrier fields and identifies tagged issues", () => {
    const leg = parseCarrierSummary({ ...summary, to: { ...summary.to, callee: "+19025550111" }, secret: "ignore" });
    expect(leg?.inbound?.jitterMaxMs).toBe(38);
    expect(leg?.inbound?.packetLossPercent).toBe(0.4);
    expect(JSON.stringify(leg)).not.toContain("+19025550111");
    expect(classifyCellularQuality({ version: 1, state: "complete", analyzedAt: new Date().toISOString(), operatorLeg: leg, customerLeg: null })[0]?.title).toContain("operator carrier jitter");
    expect(parseCarrierSummary({ wrong: true })).toBeNull();
  });

  it("fetches both legs after a call and persists a compact summary", async () => {
    const seen: string[] = [];
    setInsightsFetcherForTests(async (sid) => { seen.push(sid); return summary; });
    const row = await callRow();
    const quality = await enrichCellularQuality(row);
    expect(seen).toEqual([row.twilioParentSid, row.twilioChildSid]);
    expect(quality?.state).toBe("complete");
    expect(quality?.operatorLeg?.inbound?.codec).toBe("PCMU");
    const db = await getDb();
    const [saved] = await db.select().from(calls).where(eq(calls.id, row.id));
    expect(saved?.cellularQuality?.customerLeg?.carrier).toBe("Example Carrier");
  });

  it("handles unavailable, delayed, malformed, and missing-child summaries without changing call state", async () => {
    const row = await callRow(null);
    setInsightsFetcherForTests(async () => { throw Object.assign(new Error("unavailable"), { status: 403 }); });
    expect((await enrichCellularQuality(row))?.state).toBe("unavailable");
    const delayed = await callRow();
    setInsightsFetcherForTests(async () => ({ ...summary, processing_state: "partial" }));
    expect((await enrichCellularQuality(delayed))?.state).toBe("partial");
    const malformed = await callRow();
    setInsightsFetcherForTests(async () => ({ nonsense: true }));
    expect((await enrichCellularQuality(malformed))?.state).toBe("pending");
    const db = await getDb();
    const [saved] = await db.select().from(calls).where(eq(calls.id, malformed.id));
    expect(saved?.status).toBe("completed");
  });

  it("never fetches during a live call and keeps API errors best effort", async () => {
    let callsToInsights = 0;
    setInsightsFetcherForTests(async () => { callsToInsights += 1; throw new Error("network down"); });
    const live = await callRow(null, "ringing");
    expect(await enrichCellularQuality(live)).toBeNull();
    expect(callsToInsights).toBe(0);
    const ended = await callRow(null);
    expect((await enrichCellularQuality(ended))?.state).toBe("error");
  });
});
