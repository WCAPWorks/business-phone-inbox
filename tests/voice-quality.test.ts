import { DETAILING_BUSINESS_ID, DETAILING_PHONE_E164 } from "@/lib/business/ids";
import { describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { calls, conversations } from "@/db/schema";
import { newId } from "@/lib/crypto";
import { getDb } from "@/lib/db";
import { resetEnvCache } from "@/lib/env";
import {
  aggregateRtcSamples,
  classifyCallIssues,
  type CallQualitySummary,
  type RtcSampleLike,
} from "@/lib/voice/quality";
import { POST as qualityPost } from "@/app/api/voice/quality/route";

vi.mock("@/lib/auth/session", () => ({
  requireAllowlistedUser: vi.fn(async () => ({ id: "user-alex", email: "alex@example.test", name: "Alex" })),
}));

const ORIGIN = "http://127.0.0.1:3000";

function qualityRequest(body: unknown) {
  return new Request("http://127.0.0.1:3000/api/voice/quality?business=detailing", {
    method: "POST",
    headers: { origin: ORIGIN, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function sample(overrides: Partial<RtcSampleLike> = {}): RtcSampleLike {
  return {
    codecName: "opus",
    jitter: 8,
    mos: 4.2,
    rtt: 90,
    packetsLost: 0,
    packetsLostFraction: 0,
    packetsSent: 50,
    packetsReceived: 50,
    bytesSent: 8000,
    bytesReceived: 8000,
    audioInputLevel: 5000,
    audioOutputLevel: 4000,
    ...overrides,
  };
}

async function seedCall(mode = "browser") {
  const db = await getDb();
  const conversationId = newId();
  const now = new Date();
  await db.insert(conversations).values({ businessId: DETAILING_BUSINESS_ID,
    id: conversationId,
    remotePhoneE164: `+1902555${String(Math.floor(Math.random() * 9000) + 1000)}`,
    createdAt: now,
    updatedAt: now,
  });
  const callId = newId();
  await db.insert(calls).values({ businessId: DETAILING_BUSINESS_ID, callerIdE164: DETAILING_PHONE_E164,
    id: callId,
    conversationId,
    clientCallId: crypto.randomUUID(),
    remotePhoneE164: `+19025550142`,
    direction: "outbound",
    kind: "human",
    mode,
    status: "completed",
    initiatedByUserId: "user-alex",
    initiatedByName: "Alex",
    createdAt: now,
    updatedAt: now,
  });
  return { callId, conversationId };
}

function summary(): CallQualitySummary {
  return aggregateRtcSamples([sample(), sample(), sample()], { edge: "roaming" });
}

describe("quality aggregation", () => {
  it("computes averages, minima, maxima and totals", () => {
    const result = aggregateRtcSamples(
      [sample({ mos: 4.0, rtt: 100 }), sample({ mos: 4.4, rtt: 200 }), sample({ mos: null, rtt: 300 })],
      { edge: "ashburn" },
    );
    expect(result.sampleCount).toBe(3);
    expect(result.edge).toBe("ashburn");
    expect(result.mos.avg).toBeCloseTo(4.2);
    expect(result.mos.min).toBe(4.0);
    expect(result.mos.max).toBe(4.4);
    expect(result.rtt.avg).toBe(200);
    expect(result.packets.sent).toBe(150);
    expect(result.bytes.received).toBe(24000);
  });

  it("picks the predominant codec and counts warning occurrences", () => {
    const result = aggregateRtcSamples([sample({ codecName: "opus" }), sample({ codecName: "opus" }), sample({ codecName: "pcmu" })], {
      warnings: [
        { name: "high-rtt", atOffsetMs: 2000 },
        { name: "high-rtt", atOffsetMs: 5000 },
        { name: "low-mos", atOffsetMs: null },
      ],
      warningsCleared: ["high-rtt"],
    });
    expect(result.codec.predominant).toBe("opus");
    expect(result.codec.samplesByCodec).toEqual({ opus: 2, pcmu: 1 });
    expect(result.warnings["high-rtt"]).toEqual({ count: 2, firstOffsetMs: 2000, lastOffsetMs: 5000 });
    expect(result.warnings["low-mos"]?.count).toBe(1);
    expect(result.warningsCleared["high-rtt"]).toBe(1);
  });

  it("counts silent mic/speaker samples for device diagnosis", () => {
    const result = aggregateRtcSamples([
      sample({ audioInputLevel: 0, audioOutputLevel: 4000 }),
      sample({ audioInputLevel: 5, audioOutputLevel: 0 }),
    ]);
    expect(result.silentInputSamples).toBe(2);
    expect(result.silentOutputSamples).toBe(1);
  });

  it("skips non-finite values instead of poisoning the summary", () => {
    const result = aggregateRtcSamples([sample({ mos: Number.NaN, rtt: Number.POSITIVE_INFINITY })]);
    expect(result.mos).toEqual({ avg: null, min: null, max: null });
    expect(result.rtt).toEqual({ avg: null, min: null, max: null });
  });
});

describe("quality classification", () => {
  it("flags salesman uplink vs downlink problems distinctly", () => {
    const uplink = classifyCallIssues(
      aggregateRtcSamples([sample(), sample(), sample(), sample(), sample(), sample()], {
        warnings: [{ name: "low-bytes-sent" }],
      }),
    );
    expect(uplink.map((issue) => issue.key)).toContain("uplink");
    expect(uplink.map((issue) => issue.key)).not.toContain("downlink");

    const downlink = classifyCallIssues(
      aggregateRtcSamples(
        [sample(), sample(), sample(), sample(), sample(), sample()].map((item) => ({ ...item, bytesReceived: 0 })),
        { warnings: [{ name: "low-bytes-received" }] },
      ),
    );
    expect(downlink.map((issue) => issue.key)).toContain("downlink");
  });

  it("flags loss, jitter, latency, low MOS and mic problems", () => {
    const issues = classifyCallIssues(
      aggregateRtcSamples(
        [sample({ packetsLostFraction: 0.2, jitter: 60, rtt: 900, mos: 2.8, audioInputLevel: 0, bytesSent: 100, bytesReceived: 100 })],
        { warnings: [{ name: "constant-audio-input-level" }, { name: "ice-connectivity-lost" }] },
      ),
    );
    const keys = issues.map((issue) => issue.key);
    expect(keys).toContain("packet-loss");
    expect(keys).toContain("jitter");
    expect(keys).toContain("latency");
    expect(keys).toContain("low-mos");
    expect(keys).toContain("audio-device");
    expect(keys).toContain("connectivity");
  });

  it("stays quiet for a clean call", () => {
    const issues = classifyCallIssues(summary());
    expect(issues).toEqual([]);
  });
});

describe("quality API", () => {
  it("stores one summary per browser call", async () => {
    resetEnvCache();
    const { callId } = await seedCall("browser");
    const body = summary();
    const response = await qualityPost(qualityRequest({ callId, summary: body }));
    expect(response.status).toBe(200);
    const db = await getDb();
    const [row] = await db.select().from(calls).where(eq(calls.id, callId));
    expect(row?.qualitySummary).toMatchObject({ version: 1, mode: "browser", sampleCount: 3 });
  });

  it("rejects quality for cellular calls and unknown calls", async () => {
    const cellular = await seedCall("cellular");
    const wrong = await qualityPost(qualityRequest({ callId: cellular.callId, summary: summary() }));
    expect(wrong.status).toBe(400);
    const missing = await qualityPost(qualityRequest({ callId: newId(), summary: summary() }));
    expect(missing.status).toBe(404);
  });

  it("rejects malformed summaries", async () => {
    const { callId } = await seedCall("browser");
    const response = await qualityPost(qualityRequest({ callId, summary: { version: 99 } }));
    expect(response.status).toBe(400);
  });
});
