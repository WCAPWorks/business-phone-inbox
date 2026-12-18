"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api } from "@/lib/client/api";
import { withBusiness } from "@/lib/business/paths";
import type { CallDetailDto } from "@/lib/voice/types";
import type { VoiceCallState } from "@/hooks/use-voice-call";

/**
 * Cellular (callback) calling. The server dials the operator's own cellphone
 * and bridges the customer; this hook only starts the callback, polls the
 * call row for progress, and hangs up. Mute/speaker/DTMF stay on the native
 * phone UI. State shape matches the browser hook so one ActiveCall renders
 * both modes.
 */

const POLL_MS = 3000;

const IDLE: VoiceCallState = {
  phase: "idle",
  muted: false,
  speakerOn: false,
  speakerAvailable: false,
  elapsedSeconds: 0,
  error: null,
  endReason: null,
};

type StartResponse = { callId: string; status: string; replayed: boolean };

function friendlyError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "VOICE_DISABLED") return "Voice calling is turned off.";
    if (error.code === "VOICE_NOT_CONFIGURED") return "Voice calling is not set up yet.";
    if (error.code === "NO_CALLBACK_NUMBER" || error.code === "CELLULAR_NOT_CONFIGURED") {
      return "Cellular calling is not configured for this account yet.";
    }
    if (error.code === "ALREADY_DIALED") return "This call was already placed.";
    if (error.code === "RATE_LIMIT") return error.message;
    if (error.code === "PROVIDER_ERROR") return "Twilio could not place the call. Try again.";
    return error.message || "Could not start the call.";
  }
  return error instanceof Error && error.message ? error.message : "Could not start the call.";
}

function terminalReason(status: string): { failed: boolean; reason: string | null } {
  switch (status) {
    case "completed":
      return { failed: false, reason: null };
    case "busy":
      return { failed: false, reason: "The customer is busy." };
    case "no-answer":
      return { failed: false, reason: "Nobody answered." };
    case "canceled":
      return { failed: false, reason: null };
    case "failed":
      return { failed: true, reason: "The call failed." };
    default:
      return { failed: false, reason: null };
  }
}

export function useCellularCall(businessSlug: string) {
  const [state, setState] = useState<VoiceCallState>(IDLE);
  const startingRef = useRef(false);
  const callIdRef = useRef<string | null>(null);
  const pollRef = useRef<number | null>(null);
  const acceptAtRef = useRef<number | null>(null);
  const timerRef = useRef<number | null>(null);

  const stopPolling = useCallback(() => {
    if (pollRef.current != null) {
      window.clearInterval(pollRef.current);
      pollRef.current = null;
    }
    if (timerRef.current != null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => stopPolling, [stopPolling]);

  const finish = useCallback(
    (status: string) => {
      stopPolling();
      const { failed, reason } = terminalReason(status);
      if (failed) {
        setState((current) => ({ ...IDLE, elapsedSeconds: current.elapsedSeconds, phase: "failed", error: reason }));
      } else {
        setState((current) => ({ ...IDLE, elapsedSeconds: current.elapsedSeconds, phase: "ended", endReason: reason }));
      }
    },
    [stopPolling],
  );

  const pollingRequest = useRef<AbortController | null>(null);
  useEffect(() => () => { pollingRequest.current?.abort(); }, []);

  const pollOnce = useCallback(async () => {
    const callId = callIdRef.current;
    if (!callId || pollingRequest.current || !navigator.onLine) return;
    const controller = new AbortController();
    pollingRequest.current = controller;
    const timeout = window.setTimeout(() => controller.abort(), 12_000);
    let detail: { call: Pick<CallDetailDto, "id" | "status"> };
    try {
      detail = await api<{ call: Pick<CallDetailDto, "id" | "status"> }>(withBusiness(businessSlug, `/api/calls/${callId}?statusOnly=1`), { signal: controller.signal });
    } catch {
      return;
    } finally {
      window.clearTimeout(timeout);
      if (pollingRequest.current === controller) pollingRequest.current = null;
    }
    if (controller.signal.aborted || callIdRef.current !== callId) return;
    const status = detail.call.status;
    if (status === "in-progress") {
      if (acceptAtRef.current == null) {
        acceptAtRef.current = Date.now();
        if (timerRef.current != null) window.clearInterval(timerRef.current);
        timerRef.current = window.setInterval(() => {
          const acceptAt = acceptAtRef.current;
          if (acceptAt == null) return;
          setState((current) => ({ ...current, elapsedSeconds: Math.floor((Date.now() - acceptAt) / 1000) }));
        }, 1000);
      }
      setState((current) => (current.phase === "open" ? current : { ...current, phase: "open" }));
      return;
    }
    if (status === "completed" || status === "busy" || status === "failed" || status === "no-answer" || status === "canceled") {
      finish(status);
      return;
    }
    setState((current) => (current.phase === "ringing" ? current : { ...current, phase: "ringing" }));
  }, [businessSlug, finish]);

  const startPolling = useCallback(() => {
    stopPolling();
    pollRef.current = window.setInterval(() => void pollOnce(), POLL_MS);
    void pollOnce();
  }, [pollOnce, stopPolling]);

  const start = useCallback(
    async (input: { conversationId: string }) => {
      if (startingRef.current) return;
      startingRef.current = true;
      setState({ ...IDLE, phase: "requesting" });
      acceptAtRef.current = null;
      try {
        const response = await api<StartResponse>(withBusiness(businessSlug, "/api/voice/cellular"), {
          method: "POST",
          body: JSON.stringify({ conversationId: input.conversationId, clientCallId: crypto.randomUUID() }),
        });
        callIdRef.current = response.callId;
        setState((current) => ({ ...current, phase: "ringing" }));
        startPolling();
      } catch (error) {
        callIdRef.current = null;
        setState({ ...IDLE, phase: "failed", error: friendlyError(error) });
      } finally {
        startingRef.current = false;
      }
    },
    [businessSlug, startPolling],
  );

  const end = useCallback(() => {
    const callId = callIdRef.current;
    callIdRef.current = null;
    stopPolling();
    if (callId) {
      // Best effort: the operator can also hang up on their phone, and the
      // Twilio status callback finalizes the row either way.
      void api(withBusiness(businessSlug, "/api/voice/cellular/hangup"), {
        method: "POST",
        body: JSON.stringify({ callId }),
      }).catch(() => {});
    }
    setState((current) => ({ ...IDLE, elapsedSeconds: current.elapsedSeconds, phase: "ended", endReason: null }));
  }, [businessSlug, stopPolling]);

  const reset = useCallback(() => {
    callIdRef.current = null;
    acceptAtRef.current = null;
    startingRef.current = false;
    stopPolling();
    setState(IDLE);
  }, [stopPolling]);

  return { state, start, end, reset };
}
