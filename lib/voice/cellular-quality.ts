import { eq } from "drizzle-orm";
import { calls } from "@/db/schema";
import { getDb } from "@/lib/db";
import { getEnv } from "@/lib/env";
import { logInfo, logWarn } from "@/lib/logging";
import { TERMINAL_VOICE_STATUSES } from "@/lib/voice/types";

export type CarrierStream = {
  codec: string | null;
  packetsLost: number | null;
  packetLossPercent: number | null;
  jitterAverageMs: number | null;
  jitterMaxMs: number | null;
  internalLatencyAverageMs: number | null;
};
export type CarrierLeg = {
  state: "partial" | "complete";
  carrier: string | null;
  connection: string | null;
  mediaRegion: string | null;
  signalingRegion: string | null;
  edgeLocation: string | null;
  direction: string | null;
  q850Cause: number | null;
  postDialDelayMs: number | null;
  lastSipResponse: number | null;
  tags: string[];
  inbound: CarrierStream | null;
  outbound: CarrierStream | null;
};
export type CellularQuality = {
  version: 1;
  state: "pending" | "partial" | "complete" | "unavailable" | "error";
  analyzedAt: string;
  operatorLeg: CarrierLeg | null;
  customerLeg: CarrierLeg | null;
};

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
function field(value: unknown, key: string): unknown { return object(value)?.[key]; }
function str(value: unknown): string | null { return typeof value === "string" && value.length <= 128 ? value : null; }
function num(value: unknown): number | null { return typeof value === "number" && Number.isFinite(value) ? value : null; }
function metric(value: unknown, key: string): number | null { return num(field(value, key)); }
function stream(value: unknown): CarrierStream | null {
  if (!object(value)) return null;
  return {
    codec: str(field(value, "codec_name")),
    packetsLost: metric(value, "packets_lost"),
    packetLossPercent: metric(value, "packets_loss_percentage"),
    jitterAverageMs: metric(field(value, "jitter"), "average"),
    jitterMaxMs: metric(field(value, "jitter"), "max"),
    internalLatencyAverageMs: metric(field(value, "latency"), "average"),
  };
}

/** Whitelist documented Voice Insights summary fields; never persist numbers or raw payloads. */
export function parseCarrierSummary(value: unknown): CarrierLeg | null {
  const root = object(value);
  if (!root) return null;
  const edge = object(root.carrier_edge);
  if (!edge) return null;
  const metrics = field(edge, "metrics");
  const properties = field(edge, "properties");
  const to = field(root, "to");
  const tags = Array.isArray(root.tags) ? root.tags.filter((v): v is string => typeof v === "string" && v.length <= 64).slice(0, 20) : [];
  return {
    state: root.processing_state === "complete" ? "complete" : "partial",
    carrier: str(field(to, "carrier")),
    connection: str(field(to, "connection")),
    mediaRegion: str(field(properties, "media_region")),
    signalingRegion: str(field(properties, "signaling_region")),
    edgeLocation: str(field(properties, "edge_location")),
    direction: str(field(properties, "direction")),
    q850Cause: metric(properties, "q850_cause"),
    postDialDelayMs: metric(root.properties, "pdd_ms"),
    lastSipResponse: metric(root.properties, "last_sip_response_num"),
    tags,
    inbound: stream(field(metrics, "inbound")),
    outbound: stream(field(metrics, "outbound")),
  };
}

export type CellularQualityFinding = { title: string; detail: string };
export function classifyCellularQuality(quality: CellularQuality | null): CellularQualityFinding[] {
  if (!quality || quality.state === "pending") return [{ title: "Diagnostics pending", detail: "Twilio may need up to 30 minutes to finish both call summaries." }];
  if (quality.state === "unavailable") return [{ title: "Diagnostics unavailable", detail: "Voice Insights Advanced may be disabled or these call summaries are unavailable." }];
  if (quality.state === "error") return [{ title: "Diagnostics could not be retrieved", detail: "Retry by opening this call later; calling was unaffected." }];
  const findings: CellularQualityFinding[] = [];
  for (const [label, leg] of [["Operator", quality.operatorLeg], ["Customer", quality.customerLeg]] as const) {
    if (!leg) continue;
    const tags = leg.tags;
    if (tags.includes("high_jitter")) findings.push({ title: `Possible ${label.toLowerCase()} carrier jitter`, detail: "Twilio tagged this carrier edge for high jitter; this can sound robotic or choppy." });
    if (tags.includes("high_packet_loss")) findings.push({ title: `Possible ${label.toLowerCase()} carrier packet loss`, detail: "Twilio tagged this carrier edge for more than 5% packet loss." });
    if (tags.includes("high_latency")) findings.push({ title: `Possible ${label.toLowerCase()} path delay`, detail: "Twilio tagged internal RTP traversal latency above 150 ms for this call SID." });
    if (tags.includes("silence")) findings.push({ title: `Silence on ${label.toLowerCase()} leg`, detail: "Twilio detected silence; this alone does not identify the phone or network that caused it." });
    if (!tags.includes("high_jitter") && leg.inbound?.jitterAverageMs != null && leg.inbound.jitterMaxMs != null && leg.inbound.jitterAverageMs > 5 && leg.inbound.jitterMaxMs > 30) findings.push({ title: `Possible ${label.toLowerCase()} carrier jitter`, detail: "Inbound carrier-edge average jitter exceeded 5 ms and maximum exceeded 30 ms, one of Twilio's documented tag conditions." });
    if (!tags.includes("high_packet_loss") && leg.inbound?.packetLossPercent != null && leg.inbound.packetLossPercent > 5) findings.push({ title: `Possible ${label.toLowerCase()} carrier packet loss`, detail: "Inbound carrier-edge loss exceeded Twilio's 5% tag threshold." });
  }
  const operatorCodec = quality.operatorLeg?.inbound?.codec;
  const customerCodec = quality.customerLeg?.outbound?.codec;
  if (operatorCodec && customerCodec && operatorCodec !== customerCodec) findings.push({ title: "Different leg codecs", detail: `Twilio reports ${operatorCodec} from the operator carrier and ${customerCodec} toward the customer carrier. This suggests a codec conversion may be needed; it does not prove conversion caused poor audio.` });
  if (findings.length === 0) findings.push({ title: "No tagged transport issue detected", detail: "Twilio did not tag these available carrier summaries for jitter, loss, latency, or silence. This does not rule out handset, codec, or carrier audio problems." });
  return findings;
}

type FetchSummary = (sid: string) => Promise<unknown>;
let fetchOverride: FetchSummary | null = null;
export function setInsightsFetcherForTests(fetcher: FetchSummary | null) {
  if (process.env.NODE_ENV === "production") throw new Error("Cannot override Insights in production.");
  fetchOverride = fetcher;
}
async function fetchSummary(sid: string): Promise<unknown> {
  if (fetchOverride) return fetchOverride(sid);
  const env = getEnv();
  if (!env.TWILIO_ACCOUNT_SID || !env.TWILIO_AUTH_TOKEN) throw new Error("Insights credentials unavailable");
  const response = await fetch(`https://insights.twilio.com/v1/Voice/${encodeURIComponent(sid)}/Summary`, {
    headers: { Authorization: `Basic ${Buffer.from(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`).toString("base64")}` },
    signal: AbortSignal.timeout(6000),
    cache: "no-store",
  });
  if (!response.ok) throw Object.assign(new Error("Insights request failed"), { status: response.status });
  return response.json();
}

/** Lazy, best-effort enrichment on an authenticated call detail read. Never on media setup. */
export async function enrichCellularQuality(row: typeof calls.$inferSelect): Promise<CellularQuality | null> {
  if (row.mode !== "cellular" || !TERMINAL_VOICE_STATUSES.has(row.status)) return row.cellularQuality;
  const env = getEnv();
  if (!env.TWILIO_VOICE_INSIGHTS_ENABLED) return row.cellularQuality;
  const existing = row.cellularQuality;
  const elapsed = existing ? Date.now() - Date.parse(existing.analyzedAt) : Number.POSITIVE_INFINITY;
  if (existing?.state === "complete" || elapsed < 5 * 60_000) return existing;
  if (row.endedAt && Date.now() - row.endedAt.getTime() > 24 * 60 * 60_000 && existing?.state === "unavailable") return existing;
  logInfo("voice.insights.started", { callId: row.id });
  const sidPattern = /^CA[0-9a-fA-F]{32}$/;
  const retrieve = async (sid: string | null): Promise<{ leg: CarrierLeg | null; unavailable: boolean; error: boolean }> => {
    if (!sid || !sidPattern.test(sid)) return { leg: null, unavailable: false, error: false };
    try { return { leg: parseCarrierSummary(await fetchSummary(sid)), unavailable: false, error: false }; }
    catch (error) {
      const status = (error as { status?: number }).status;
      return { leg: null, unavailable: status === 401 || status === 403 || status === 404, error: status !== 401 && status !== 403 && status !== 404 };
    }
  };
  const [operator, customer] = await Promise.all([retrieve(row.twilioParentSid), retrieve(row.twilioChildSid)]);
  const operatorLeg = operator.leg ?? existing?.operatorLeg ?? null;
  const customerLeg = customer.leg ?? existing?.customerLeg ?? null;
  const legs = [operatorLeg, customerLeg].filter((leg): leg is CarrierLeg => leg !== null);
  const state: CellularQuality["state"] = legs.length > 0
    ? legs.every((leg) => leg.state === "complete") && (!row.twilioChildSid || customerLeg !== null) ? "complete" : "partial"
    : operator.unavailable || customer.unavailable ? "unavailable" : operator.error || customer.error ? "error" : "pending";
  const quality: CellularQuality = { version: 1, state, analyzedAt: new Date().toISOString(), operatorLeg, customerLeg };
  try {
    const db = await getDb();
    await db.update(calls).set({ cellularQuality: quality, updatedAt: new Date() }).where(eq(calls.id, row.id));
    logInfo("voice.insights.finished", { callId: row.id, state });
  } catch { logWarn("voice.insights.save_failed", { callId: row.id }); }
  return quality;
}
