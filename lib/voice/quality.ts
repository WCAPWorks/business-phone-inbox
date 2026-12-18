/**
 * Browser-call quality aggregation. Pure functions shared by the softphone
 * hook (which collects SDK `sample`/`warning` events) and the internal Calls
 * UI (which renders the stored summary). No server imports: safe for the
 * client bundle.
 *
 * Storage model: one compact summary per call, written once when the call
 * ends. Raw per-second samples are never persisted.
 */

/** Subset of the SDK RTCSample fields we aggregate. All optional: the hook
 *  passes through whatever the SDK emitted and the aggregator skips gaps. */
export type RtcSampleLike = {
  codecName?: string | null;
  jitter?: number | null;
  mos?: number | null;
  rtt?: number | null;
  packetsLost?: number | null;
  packetsLostFraction?: number | null;
  packetsSent?: number | null;
  packetsReceived?: number | null;
  bytesSent?: number | null;
  bytesReceived?: number | null;
  audioInputLevel?: number | null;
  audioOutputLevel?: number | null;
  timestamp?: number | null;
};

export const CALL_QUALITY_WARNING_NAMES = [
  "high-rtt",
  "low-mos",
  "high-jitter",
  "high-packet-loss",
  "low-bytes-received",
  "low-bytes-sent",
  "ice-connectivity-lost",
  "constant-audio-input-level",
  "constant-audio-output-level",
] as const;

export type CallQualityWarningName = (typeof CALL_QUALITY_WARNING_NAMES)[number];

export type WarningEventLike = {
  name: string;
  /** Milliseconds since the call started, for "when did it go bad". */
  atOffsetMs?: number | null;
};

export type MetricStats = { avg: number | null; min: number | null; max: number | null };

export type WarningSummary = {
  count: number;
  firstOffsetMs: number | null;
  lastOffsetMs: number | null;
};

export type CallQualitySummary = {
  version: 1;
  mode: "browser";
  sampleCount: number;
  /** Twilio edge the Device was connected to (`device.edge`), if known. */
  edge: string | null;
  codec: { predominant: string | null; samplesByCodec: Record<string, number> };
  mos: MetricStats;
  rtt: MetricStats;
  jitter: MetricStats;
  packetLossFraction: MetricStats;
  packets: { lost: number; sent: number; received: number };
  bytes: { sent: number; received: number };
  audioInputLevel: MetricStats;
  audioOutputLevel: MetricStats;
  silentInputSamples: number;
  silentOutputSamples: number;
  warnings: Partial<Record<string, WarningSummary>>;
  warningsCleared: Partial<Record<string, number>>;
};

export type CallQualityIssueKey =
  | "uplink"
  | "downlink"
  | "packet-loss"
  | "jitter"
  | "latency"
  | "low-mos"
  | "audio-device"
  | "connectivity";

export type CallQualityIssue = {
  key: CallQualityIssueKey;
  severity: "info" | "warning" | "critical";
  title: string;
  detail: string;
};

/** Audio levels run 0..32767 (-100..-30 dB). At or below this the mic/speaker
 *  path is effectively silent for that second. */
export const SILENCE_LEVEL_THRESHOLD = 10;

/** Classification thresholds. Conservative: flag only clear degradation. */
export const QUALITY_THRESHOLDS = {
  rttAvgMs: 400,
  rttMaxMs: 1000,
  jitterAvgMs: 30,
  mosAvgLow: 3.5,
  lossFractionAvg: 0.05,
  lossFractionMax: 0.25,
  quietInputLevelAvg: 50,
} as const;

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function stats(values: Array<number | null | undefined>): MetricStats {
  const present = values.filter((value): value is number => typeof value === "number" && Number.isFinite(value));
  if (present.length === 0) return { avg: null, min: null, max: null };
  let sum = 0;
  let min = present[0]!;
  let max = present[0]!;
  for (const value of present) {
    sum += value;
    if (value < min) min = value;
    if (value > max) max = value;
  }
  return { avg: sum / present.length, min, max };
}

function total(values: Array<number | null | undefined>): number {
  let sum = 0;
  for (const value of values) {
    if (typeof value === "number" && Number.isFinite(value) && value > 0) sum += value;
  }
  return Math.round(sum);
}

export function aggregateRtcSamples(
  samples: RtcSampleLike[],
  opts?: {
    edge?: string | null;
    warnings?: WarningEventLike[];
    warningsCleared?: string[];
  },
): CallQualitySummary {
  const samplesByCodec: Record<string, number> = {};
  for (const sample of samples) {
    const name = typeof sample.codecName === "string" && sample.codecName ? sample.codecName.toLowerCase() : "unknown";
    samplesByCodec[name] = (samplesByCodec[name] ?? 0) + 1;
  }
  let predominant: string | null = null;
  let predominantCount = 0;
  for (const [name, count] of Object.entries(samplesByCodec)) {
    if (name !== "unknown" && count > predominantCount) {
      predominant = name;
      predominantCount = count;
    }
  }

  const warnings: CallQualitySummary["warnings"] = {};
  for (const event of opts?.warnings ?? []) {
    const name = String(event.name ?? "").slice(0, 64) || "unknown";
    const at = finite(event.atOffsetMs);
    const existing = warnings[name];
    if (!existing) {
      warnings[name] = { count: 1, firstOffsetMs: at, lastOffsetMs: at };
    } else {
      existing.count += 1;
      if (at != null) {
        existing.firstOffsetMs = existing.firstOffsetMs == null ? at : Math.min(existing.firstOffsetMs, at);
        existing.lastOffsetMs = existing.lastOffsetMs == null ? at : Math.max(existing.lastOffsetMs, at);
      }
    }
  }
  const warningsCleared: CallQualitySummary["warningsCleared"] = {};
  for (const name of opts?.warningsCleared ?? []) {
    const key = String(name ?? "").slice(0, 64) || "unknown";
    warningsCleared[key] = (warningsCleared[key] ?? 0) + 1;
  }

  const inputLevels = samples.map((sample) => finite(sample.audioInputLevel));
  const outputLevels = samples.map((sample) => finite(sample.audioOutputLevel));

  return {
    version: 1,
    mode: "browser",
    sampleCount: samples.length,
    edge: typeof opts?.edge === "string" && opts.edge ? opts.edge.slice(0, 64) : null,
    codec: { predominant, samplesByCodec },
    mos: stats(samples.map((sample) => finite(sample.mos))),
    rtt: stats(samples.map((sample) => finite(sample.rtt))),
    jitter: stats(samples.map((sample) => finite(sample.jitter))),
    packetLossFraction: stats(samples.map((sample) => finite(sample.packetsLostFraction))),
    packets: {
      lost: total(samples.map((sample) => finite(sample.packetsLost))),
      sent: total(samples.map((sample) => finite(sample.packetsSent))),
      received: total(samples.map((sample) => finite(sample.packetsReceived))),
    },
    bytes: {
      sent: total(samples.map((sample) => finite(sample.bytesSent))),
      received: total(samples.map((sample) => finite(sample.bytesReceived))),
    },
    audioInputLevel: stats(inputLevels),
    audioOutputLevel: stats(outputLevels),
    silentInputSamples: inputLevels.filter((level) => level != null && level <= SILENCE_LEVEL_THRESHOLD).length,
    silentOutputSamples: outputLevels.filter((level) => level != null && level <= SILENCE_LEVEL_THRESHOLD).length,
    warnings,
    warningsCleared,
  };
}

function warned(summary: CallQualitySummary, name: string): boolean {
  return (summary.warnings[name]?.count ?? 0) > 0;
}

/**
 * Turn a stored summary into plain-language issues for the internal Calls
 * UI. Warnings are the primary signal; metric thresholds back them up when
 * the SDK never raised (or the operator's SDK is old).
 */
export function classifyCallIssues(summary: CallQualitySummary): CallQualityIssue[] {
  const issues: CallQualityIssue[] = [];
  const n = summary.sampleCount;

  if (warned(summary, "ice-connectivity-lost")) {
    issues.push({
      key: "connectivity",
      severity: "critical",
      title: "Connection to Twilio dropped",
      detail: "ICE connectivity was lost mid-call: the operator network dropped the media path, not the customer's phone.",
    });
  }

  const sentNothing = n >= 5 && summary.bytes.sent === 0;
  if (warned(summary, "low-bytes-sent") || sentNothing) {
    issues.push({
      key: "uplink",
      severity: "critical",
      title: "Salesman uplink problem",
      detail:
        "Twilio received little or no audio from the operator's device. Suspect operator Wi-Fi/cell upload, VPN, or a muted/blocked mic, not the customer's line.",
    });
  }

  const receivedNothing = n >= 5 && summary.bytes.received === 0;
  if (warned(summary, "low-bytes-received") || receivedNothing) {
    issues.push({
      key: "downlink",
      severity: "critical",
      title: "Salesman downlink problem",
      detail:
        "The operator's device received little or no audio from Twilio. Suspect operator Wi-Fi/cell download or firewall blocking UDP media.",
    });
  }

  const lossAvg = summary.packetLossFraction.avg;
  const lossMax = summary.packetLossFraction.max;
  if (
    warned(summary, "high-packet-loss") ||
    (lossAvg != null && lossAvg > QUALITY_THRESHOLDS.lossFractionAvg) ||
    (lossMax != null && lossMax > QUALITY_THRESHOLDS.lossFractionMax)
  ) {
    issues.push({
      key: "packet-loss",
      severity: "warning",
      title: "Packet loss",
      detail: `Lost media packets on the operator leg${lossAvg != null ? ` (avg ${(lossAvg * 100).toFixed(1)}% per second)` : ""}. Choppy/robotic audio; try LTE instead of Wi-Fi or move closer to the router.`,
    });
  }

  if (warned(summary, "high-jitter") || (summary.jitter.avg != null && summary.jitter.avg > QUALITY_THRESHOLDS.jitterAvgMs)) {
    issues.push({
      key: "jitter",
      severity: "warning",
      title: "High jitter",
      detail: `Packet delay varied on the operator leg${summary.jitter.avg != null ? ` (avg ${summary.jitter.avg.toFixed(0)} ms)` : ""}. Sounds choppy even without outright loss; usually Wi-Fi congestion.`,
    });
  }

  if (
    warned(summary, "high-rtt") ||
    (summary.rtt.avg != null && summary.rtt.avg > QUALITY_THRESHOLDS.rttAvgMs) ||
    (summary.rtt.max != null && summary.rtt.max > QUALITY_THRESHOLDS.rttMaxMs)
  ) {
    issues.push({
      key: "latency",
      severity: "warning",
      title: "High latency",
      detail: `Round-trip time to Twilio was high${summary.rtt.avg != null ? ` (avg ${summary.rtt.avg.toFixed(0)} ms)` : ""}. Talk-over and delay; check distance to the selected edge and general internet slowness.`,
    });
  }

  if (warned(summary, "low-mos") || (summary.mos.avg != null && summary.mos.avg < QUALITY_THRESHOLDS.mosAvgLow)) {
    issues.push({
      key: "low-mos",
      severity: "warning",
      title: "Low call quality (MOS)",
      detail: `Overall quality score was low${summary.mos.avg != null ? ` (avg ${summary.mos.avg.toFixed(2)} of ~4.5)` : ""}. See the specific issues above for the likely cause.`,
    });
  }

  const inputStuck = warned(summary, "constant-audio-input-level");
  const outputStuck = warned(summary, "constant-audio-output-level");
  const inputQuiet =
    summary.audioInputLevel.avg != null && summary.audioInputLevel.avg < QUALITY_THRESHOLDS.quietInputLevelAvg && n >= 5;
  if (inputStuck || outputStuck || inputQuiet) {
    const parts: string[] = [];
    if (inputStuck || inputQuiet) parts.push("mic input was flat or near-silent (muted mic, wrong input device, or blocked permission)");
    if (outputStuck) parts.push("speaker output never changed (wrong output device or OS routing)");
    issues.push({
      key: "audio-device",
      severity: "warning",
      title: "Mic/audio-device problem",
      detail: `On the operator's device, ${parts.join("; ")}.`,
    });
  }

  return issues;
}
