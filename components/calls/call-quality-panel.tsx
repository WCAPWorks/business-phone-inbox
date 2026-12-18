import { classifyCallIssues, type CallQualitySummary } from "@/lib/voice/quality";
import { classifyCellularQuality, type CarrierLeg, type CarrierStream, type CellularQuality } from "@/lib/voice/cellular-quality";

function formatMetric(value: number | null, digits = 1): string {
  return value == null ? "Not reported" : value.toFixed(digits);
}

function formatPercent(value: number | null): string {
  return value == null ? "Not reported" : `${(value * 100).toFixed(1)}%`;
}

/**
 * Internal call-quality summary for one browser call. Rendered only on the
 * authenticated /calls pages, never on customer-facing surfaces.
 */
export function CallQualityPanel({ summary, cellularQuality, mode }: { summary: CallQualitySummary | null; cellularQuality?: CellularQuality | null; mode: string }) {
  if (mode !== "browser") {
    const findings = classifyCellularQuality(cellularQuality ?? null);
    return (
      <div className="flex flex-col gap-3">
        <section className="overflow-hidden rounded-[18px] bg-surface px-4 py-4">
          <p className="text-[16px] font-semibold">Cellular call quality</p>
          <p className="mt-1 text-[13px] text-muted">Twilio Voice Insights · {cellularQuality?.state ?? "not collected"}. Metrics describe media at Twilio&apos;s carrier edge, not the handset.</p>
        </section>
        <CarrierLegPanel title="Operator carrier leg" leg={cellularQuality?.operatorLeg ?? null} />
        <CarrierLegPanel title="Customer carrier leg" leg={cellularQuality?.customerLeg ?? null} />
        <section className="overflow-hidden rounded-[18px] bg-surface px-4 py-4">
          <p className="text-[16px] font-semibold">Analysis</p>
          {findings.map((finding) => <div key={finding.title} className="mt-2 text-[13px]"><p className="font-semibold">{finding.title}</p><p className="text-muted">{finding.detail}</p></div>)}
        </section>
      </div>
    );
  }
  if (!summary || summary.sampleCount === 0) {
    return (
      <section className="overflow-hidden rounded-[18px] bg-surface">
        <div className="px-4 py-4">
          <p className="text-[16px] font-semibold">Call quality</p>
          <p className="mt-1 text-[14px] leading-snug text-muted">
            No audio measurements were reported for this call. The call likely ended before media connected.
          </p>
        </div>
      </section>
    );
  }
  const issues = classifyCallIssues(summary);
  const warnings = Object.entries(summary.warnings);
  return (
    <div className="flex flex-col gap-3">
      <section className="overflow-hidden rounded-[18px] bg-surface">
        <div className="px-4 py-4">
          <p className="text-[16px] font-semibold">Call quality</p>
          <p className="mt-0.5 text-[13px] text-muted">
            {summary.sampleCount} samples · codec {summary.codec.predominant ?? "unknown"} · edge{" "}
            {summary.edge ?? "unknown"}
          </p>
          {issues.length === 0 ? (
            <p className="mt-2 text-[14px] leading-snug text-muted">
              No problems detected on the operator leg. If the customer still sounded bad, the issue was on their line
              or the PSTN tail.
            </p>
          ) : (
            <ul className="mt-2 flex flex-col gap-2">
              {issues.map((issue) => (
                <li key={issue.key} className="rounded-xl bg-surface2 px-3 py-2.5">
                  <p className="text-[14px] font-semibold">
                    {issue.severity === "critical" ? "● " : "○ "}
                    {issue.title}
                  </p>
                  <p className="mt-0.5 text-[13px] leading-snug text-muted">{issue.detail}</p>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      <section className="overflow-hidden rounded-[18px] bg-surface">
        <MetricRow label="Quality (MOS, of ~4.5)" avg={formatMetric(summary.mos.avg, 2)} min={formatMetric(summary.mos.min, 2)} max={formatMetric(summary.mos.max, 2)} />
        <MetricRow label="Latency RTT (ms)" avg={formatMetric(summary.rtt.avg, 0)} min={formatMetric(summary.rtt.min, 0)} max={formatMetric(summary.rtt.max, 0)} />
        <MetricRow label="Jitter (ms)" avg={formatMetric(summary.jitter.avg, 0)} min={formatMetric(summary.jitter.min, 0)} max={formatMetric(summary.jitter.max, 0)} />
        <MetricRow
          label="Packet loss"
          avg={formatPercent(summary.packetLossFraction.avg)}
          min={formatPercent(summary.packetLossFraction.min)}
          max={formatPercent(summary.packetLossFraction.max)}
          last
        />
      </section>

      <section className="overflow-hidden rounded-[18px] bg-surface">
        <DetailRow label="Packets sent / received" value={`${summary.packets.sent} / ${summary.packets.received}`} />
        <DetailRow label="Packets lost" value={String(summary.packets.lost)} />
        <DetailRow
          label="Audio up / down (KB)"
          value={`${Math.round(summary.bytes.sent / 1024)} / ${Math.round(summary.bytes.received / 1024)}`}
        />
        <DetailRow
          label="Mic level avg (0–32767)"
          value={`${formatMetric(summary.audioInputLevel.avg, 0)} · ${summary.silentInputSamples} silent samples`}
        />
        <DetailRow
          label="Speaker level avg (0–32767)"
          value={`${formatMetric(summary.audioOutputLevel.avg, 0)} · ${summary.silentOutputSamples} silent samples`}
          last
        />
      </section>

      {warnings.length > 0 ? (
        <section className="overflow-hidden rounded-[18px] bg-surface">
          <div className="px-4 py-3">
            <p className="text-[16px] font-semibold">Warnings</p>
          </div>
          {warnings.map(([name, detail], index) => (
            <DetailRow
              key={name}
              label={name}
              value={`×${detail?.count ?? 0}${detail?.firstOffsetMs != null ? ` · first at ${Math.round(detail.firstOffsetMs / 1000)}s` : ""}`}
              last={index === warnings.length - 1}
            />
          ))}
        </section>
      ) : null}
    </div>
  );
}

function CarrierLegPanel({ title, leg }: { title: string; leg: CarrierLeg | null }) {
  return <section className="overflow-hidden rounded-[18px] bg-surface">
    <div className="px-4 py-3"><p className="text-[16px] font-semibold">{title}</p><p className="text-[13px] text-muted">{leg ? `${leg.state} summary · ${leg.carrier ?? "carrier unknown"} · ${leg.connection ?? "connection unknown"}` : "No carrier summary available yet"}</p></div>
    {leg && <>
      <DetailRow label="Region / edge" value={`${leg.mediaRegion ?? "Not reported"} / ${leg.edgeLocation ?? "Not reported"}`} />
      <DetailRow label="Direction" value={leg.direction ?? "Not reported"} />
      <DetailRow label="Tags" value={leg.tags.join(", ") || "None reported"} />
      <DetailRow label="Post-dial delay" value={leg.postDialDelayMs == null ? "Not reported" : `${leg.postDialDelayMs} ms`} />
      <DetailRow label="SIP / Q.850" value={`${leg.lastSipResponse ?? "Not reported"} / ${leg.q850Cause ?? "Not reported"}`} />
      <CarrierStreamRows label="Carrier → Twilio" stream={leg.inbound} />
      <CarrierStreamRows label="Twilio → carrier" stream={leg.outbound} />
    </>}
  </section>;
}

function CarrierStreamRows({ label, stream }: { label: string; stream: CarrierStream | null }) {
  return <div className="border-t border-hairline px-4 py-3"><p className="text-[14px] font-semibold">{label}</p>
    {stream ? <p className="mt-1 text-[13px] leading-snug text-muted">Codec {stream.codec ?? "Not reported"} · loss {stream.packetLossPercent == null ? "Not reported" : `${stream.packetLossPercent.toFixed(1)}%`} ({stream.packetsLost == null ? "packet count not reported" : `${stream.packetsLost} packets`}) · jitter avg/max {formatMetric(stream.jitterAverageMs, 1)}/{formatMetric(stream.jitterMaxMs, 1)} ms · Twilio internal latency {formatMetric(stream.internalLatencyAverageMs, 1)} ms</p> : <p className="mt-1 text-[13px] text-muted">No media metrics reported</p>}
  </div>;
}

function MetricRow({ label, avg, min, max, last }: { label: string; avg: string; min: string; max: string; last?: boolean }) {
  return (
    <div className={`flex min-h-[52px] items-center justify-between gap-4 px-4 ${last ? "" : "border-b border-hairline"}`}>
      <span className="shrink-0 text-[15px]">{label}</span>
      <span className="truncate text-[15px] tabular-nums text-muted">
        {avg} <span className="text-faint">({min}–{max})</span>
      </span>
    </div>
  );
}

function DetailRow({ label, value, last }: { label: string; value: string; last?: boolean }) {
  return (
    <div className={`flex min-h-[52px] items-center justify-between gap-4 px-4 ${last ? "" : "border-b border-hairline"}`}>
      <span className="shrink-0 text-[15px]">{label}</span>
      <span className="truncate text-[15px] tabular-nums text-muted">{value}</span>
    </div>
  );
}
