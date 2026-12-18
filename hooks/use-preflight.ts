"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api } from "@/lib/client/api";
import { BROWSER_CODEC_PREFERENCES, BROWSER_EDGE } from "@/lib/voice/browser-config";

export type PreflightPhase = "idle" | "requesting" | "running" | "completed" | "failed";

export type PreflightResult = {
  callQuality: string | null;
  edge: string | null;
  codec: string | null;
  mosAvg: number | null;
  jitterAvgMs: number | null;
  rttAvgMs: number | null;
  packetsLost: number | null;
  packetsLostFractionAvg: number | null;
  isTurnRequired: boolean | null;
  warnings: string[];
  sampleCount: number;
};

export type PreflightState = {
  phase: PreflightPhase;
  connected: boolean;
  error: string | null;
  result: PreflightResult | null;
};

const IDLE: PreflightState = { phase: "idle", connected: false, error: null, result: null };

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

/** Extract the operator-relevant fields from a Preflight Report defensively:
 *  the SDK may omit sections when the test never connected. */
function toResult(report: Record<string, unknown>): PreflightResult {
  const stats = (report.stats ?? {}) as Record<string, unknown>;
  const mos = (stats.mos ?? {}) as Record<string, unknown>;
  const jitter = (stats.jitter ?? {}) as Record<string, unknown>;
  const rtt = (stats.rtt ?? {}) as Record<string, unknown>;
  const totals = (report.totals ?? {}) as Record<string, unknown>;
  const samples = Array.isArray(report.samples) ? (report.samples as Array<Record<string, unknown>>) : [];
  const byCodec = new Map<string, number>();
  for (const sample of samples) {
    const codec = text(sample.codecName)?.toLowerCase();
    if (codec) byCodec.set(codec, (byCodec.get(codec) ?? 0) + 1);
  }
  let codec: string | null = null;
  let best = 0;
  for (const [name, count] of byCodec) {
    if (count > best) {
      best = count;
      codec = name;
    }
  }
  const warnings = Array.isArray(report.warnings)
    ? (report.warnings as Array<Record<string, unknown> | string>)
        .map((warning) => (typeof warning === "string" ? warning : text(warning.name)))
        .filter((name): name is string => Boolean(name))
    : [];
  const turn = report.isTurnRequired;
  return {
    callQuality: text(report.callQuality),
    edge: text(report.edge),
    codec,
    mosAvg: finite(mos.average),
    jitterAvgMs: finite(jitter.average),
    rttAvgMs: finite(rtt.average),
    packetsLost: finite(totals.packetsLost),
    packetsLostFractionAvg: finite(totals.packetsLostFraction),
    isTurnRequired: typeof turn === "boolean" ? turn : null,
    warnings,
    sampleCount: samples.length,
  };
}

function friendlyError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "VOICE_DISABLED") return "Voice calling is turned off.";
    if (error.code === "VOICE_NOT_CONFIGURED") return "Voice calling is not set up yet.";
    if (error.code === "PREFLIGHT_NOT_CONFIGURED") return "The call-quality test is not set up yet.";
    if (error.code === "PREFLIGHT_MISCONFIGURED") return "The call-quality test is misconfigured.";
    return error.message || "Could not run the network test.";
  }
  const message = error instanceof Error ? error.message : "";
  if (/denied|permission|NotAllowedError/i.test(message)) {
    return "Microphone access was denied. Allow the microphone to run the test.";
  }
  return message || "The network test failed.";
}

/**
 * Optional operator self-test (`Device.runPreflight()`): exercises the real
 * signaling + media path and reports quality, edge, codec, and warnings.
 * Never mandatory before calls.
 */
export function usePreflight() {
  const [state, setState] = useState<PreflightState>(IDLE);
  const runningRef = useRef(false);
  const testRef = useRef<{ stop: () => void } | null>(null);

  const stop = useCallback(() => {
    try {
      testRef.current?.stop();
    } catch {
      /* already done */
    }
    testRef.current = null;
  }, []);

  useEffect(() => stop, [stop]);

  const reset = useCallback(() => {
    stop();
    runningRef.current = false;
    setState(IDLE);
  }, [stop]);

  const run = useCallback(async () => {
    if (runningRef.current) return;
    runningRef.current = true;
    setState({ ...IDLE, phase: "requesting" });
    try {
      const { token } = await api<{ token: string }>("/api/voice/preflight-token", { method: "POST", body: "{}" });
      const { Device } = await import("@twilio/voice-sdk");
      setState((current) => ({ ...current, phase: "running" }));
      const test = Device.runPreflight(token, {
        edge: BROWSER_EDGE,
        codecPreferences: [...BROWSER_CODEC_PREFERENCES],
      });
      testRef.current = test;
      test.on("connected", () => setState((current) => ({ ...current, connected: true })));
      test.on("completed", (report: unknown) => {
        testRef.current = null;
        runningRef.current = false;
        setState((current) => ({
          ...current,
          phase: "completed",
          result: toResult((report ?? {}) as Record<string, unknown>),
        }));
      });
      test.on("failed", (error: unknown) => {
        testRef.current = null;
        runningRef.current = false;
        setState((current) => ({ ...current, phase: "failed", error: friendlyError(error) }));
      });
    } catch (error) {
      runningRef.current = false;
      setState({ ...IDLE, phase: "failed", error: friendlyError(error) });
    }
  }, []);

  return { state, run, stop, reset };
}
