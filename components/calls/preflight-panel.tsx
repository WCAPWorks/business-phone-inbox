"use client";

import { usePreflight } from "@/hooks/use-preflight";

function qualityLabel(quality: string | null): string {
  switch (quality) {
    case "excellent":
      return "Excellent";
    case "great":
      return "Great";
    case "good":
      return "Good";
    case "fair":
      return "Fair";
    case "degraded":
      return "Degraded";
    default:
      return quality ?? "Unknown";
  }
}

/**
 * Optional operator self-test: runs `Device.runPreflight()` against the same
 * roaming edge + Opus-first config as real calls. Lives in Settings so it
 * never blocks placing a call.
 */
export function PreflightPanel() {
  const { state, run, reset } = usePreflight();
  const busy = state.phase === "requesting" || state.phase === "running";
  const result = state.result;

  return (
    <div>
      {state.phase === "idle" || state.phase === "failed" ? (
        <>
          <button
            type="button"
            onClick={() => void run()}
            disabled={busy}
            className="ios-press mt-3 flex h-[50px] w-full items-center justify-center rounded-[18px] bg-surface2 text-[16px] font-semibold disabled:opacity-60"
          >
            Test my network & audio
          </button>
          {state.phase === "failed" ? (
            <p role="alert" className="mt-2 px-4 text-[13px] leading-snug text-danger">
              {state.error ?? "The test failed."}{" "}
              <button type="button" onClick={reset} className="underline">
                Dismiss
              </button>
            </p>
          ) : (
            <p className="mt-2 px-4 text-[13px] leading-snug text-muted">
              Optional 30-second check of this device and network. You will be asked to speak, then you will hear your
              own voice played back, listen to it. Run it when calls sound choppy.
            </p>
          )}
        </>
      ) : null}

      {busy ? (
        <div className="mt-3 rounded-[18px] bg-surface px-4 py-4">
          <p className="text-[15px] font-medium">{state.connected ? "Test connected, measuring…" : "Connecting test call…"}</p>
          <p className="mt-1 text-[13px] leading-snug text-muted">
            Keep this screen open. Speak when asked, then listen to the playback of your voice, that is the actual
            audio path between this device and Twilio.
          </p>
        </div>
      ) : null}

      {state.phase === "completed" && result ? (
        <div className="mt-3 overflow-hidden rounded-[18px] bg-surface">
          <div className="border-b border-hairline px-4 py-3">
            <p className="text-[16px] font-semibold">Result: {qualityLabel(result.callQuality)}</p>
            <p className="mt-0.5 text-[13px] text-muted">
              Edge {result.edge ?? "unknown"} · codec {result.codec ?? "unknown"} · {result.sampleCount} samples
            </p>
          </div>
          <ResultRow label="Quality (MOS)" value={result.mosAvg == null ? "Not reported" : result.mosAvg.toFixed(2)} />
          <ResultRow label="Latency RTT" value={result.rttAvgMs == null ? "Not reported" : `${result.rttAvgMs.toFixed(0)} ms`} />
          <ResultRow label="Jitter" value={result.jitterAvgMs == null ? "Not reported" : `${result.jitterAvgMs.toFixed(0)} ms`} />
          <ResultRow
            label="Packet loss"
            value={result.packetsLost == null ? "Not reported" : `${result.packetsLost} packets`}
          />
          <ResultRow
            label="TURN required"
            value={result.isTurnRequired == null ? "Not reported" : result.isTurnRequired ? "Yes, UDP is blocked, media relays via TURN" : "No, direct media path"}
          />
          <ResultRow
            label="Warnings"
            value={result.warnings.length === 0 ? "None" : result.warnings.join(", ")}
          />
          <div className="border-t border-hairline px-4 py-3">
            <p className="text-[13px] leading-snug text-muted">
              How to read this: if the playback sounded clean but customer calls sound bad, the problem is likely on
              the PSTN/carrier/far-end path. If the playback itself sounded poor, look at this device&apos;s audio and
              network path instead. These are diagnostic hints, not conclusions.
            </p>
          </div>
          <div className="px-4 py-3">
            <button
              type="button"
              onClick={reset}
              className="ios-press flex h-[44px] w-full items-center justify-center rounded-2xl bg-surface2 text-[15px] font-semibold"
            >
              Run again
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function ResultRow({ label, value, last }: { label: string; value: string; last?: boolean }) {
  return (
    <div className={`flex min-h-[48px] items-center justify-between gap-4 px-4 ${last ? "" : "border-b border-hairline"}`}>
      <span className="shrink-0 text-[15px]">{label}</span>
      <span className="truncate text-[15px] tabular-nums text-muted">{value}</span>
    </div>
  );
}
