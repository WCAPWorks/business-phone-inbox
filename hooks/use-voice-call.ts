"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Call, Device } from "@twilio/voice-sdk";
import { ApiError, api } from "@/lib/client/api";
import { withBusiness } from "@/lib/business/paths";
import { DEFAULT_AUDIO_SINK, pickSpeakerDeviceId } from "@/lib/voice/audio";
import { buildBrowserDeviceOptions } from "@/lib/voice/browser-config";
import { aggregateRtcSamples, type RtcSampleLike, type WarningEventLike } from "@/lib/voice/quality";

export type VoiceCallPhase = "idle" | "requesting" | "connecting" | "ringing" | "open" | "ended" | "failed";

export type VoiceCallState = {
  phase: VoiceCallPhase;
  muted: boolean;
  speakerOn: boolean;
  speakerAvailable: boolean;
  elapsedSeconds: number;
  error: string | null;
  endReason: string | null;
};

const IDLE: VoiceCallState = {
  phase: "idle",
  muted: false,
  speakerOn: false,
  speakerAvailable: false,
  elapsedSeconds: 0,
  error: null,
  endReason: null,
};

type TokenResponse = { token: string; expiresAt: string; callId: string; replayed: boolean };

async function fetchToken(businessSlug: string, conversationId: string, clientCallId: string): Promise<TokenResponse> {
  return api<TokenResponse>(withBusiness(businessSlug, "/api/voice/token"), {
    method: "POST",
    body: JSON.stringify({ conversationId, clientCallId }),
  });
}

const CONNECT_TIMEOUT_MS = 20_000;

function errorFields(error: unknown): { message: string; code: number | null } {
  if (typeof error !== "object" || error == null) return { message: "", code: null };
  const rec = error as { message?: unknown; description?: unknown; code?: unknown; name?: unknown };
  const message = [rec.description, rec.message, rec.name].filter((part) => typeof part === "string" && part.trim()).join(", ");
  const code = typeof rec.code === "number" ? rec.code : null;
  return { message, code };
}

function friendlyError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "VOICE_DISABLED") return "Voice calling is turned off.";
    if (error.code === "VOICE_NOT_CONFIGURED") return "Voice calling is not set up yet.";
    if (error.code === "ALREADY_DIALED") return "This call was already placed.";
    if (error.code === "RATE_LIMIT") return error.message;
    return error.message || "Could not start the call.";
  }
  const { message, code } = errorFields(error);
  if (code === 31401 || /denied|permission|NotAllowedError/i.test(message)) {
    return "Microphone access was denied. Allow the microphone to place calls.";
  }
  if (/not found|NotFoundError|OverconstrainedError/i.test(message)) {
    return "No microphone was found on this device.";
  }
  if (code === 20101 || code === 20103 || code === 31204 || code === 31205) {
    return "The voice session expired. Try the call again.";
  }
  if (code === 31000 || code === 31005 || code === 31009) {
    return "Could not reach Twilio's voice service. Try again.";
  }
  return message || "Could not start the call.";
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        window.clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function toSampleLike(sample: Record<string, unknown>): RtcSampleLike {
  const codec = sample.codecName;
  return {
    codecName: typeof codec === "string" ? codec : null,
    jitter: finiteNumber(sample.jitter),
    mos: finiteNumber(sample.mos),
    rtt: finiteNumber(sample.rtt),
    packetsLost: finiteNumber(sample.packetsLost),
    packetsLostFraction: finiteNumber(sample.packetsLostFraction),
    packetsSent: finiteNumber(sample.packetsSent),
    packetsReceived: finiteNumber(sample.packetsReceived),
    bytesSent: finiteNumber(sample.bytesSent),
    bytesReceived: finiteNumber(sample.bytesReceived),
    audioInputLevel: finiteNumber(sample.audioInputLevel),
    audioOutputLevel: finiteNumber(sample.audioOutputLevel),
    timestamp: finiteNumber(sample.timestamp),
  };
}

/**
 * Owns the Twilio Device for one operator-placed call. Outbound only: the
 * Device is never registered, so it can dial out but can never receive.
 */
export function useVoiceCall(businessSlug: string) {
  const [state, setState] = useState<VoiceCallState>(IDLE);
  const deviceRef = useRef<Device | null>(null);
  const callRef = useRef<Call | null>(null);
  const startingRef = useRef(false);
  const acceptAtRef = useRef<number | null>(null);
  const timerRef = useRef<number | null>(null);
  const speakerOnRef = useRef(false);
  const callIdRef = useRef<string | null>(null);
  const callStartRef = useRef<number>(0);
  const samplesRef = useRef<RtcSampleLike[]>([]);
  const warningsRef = useRef<WarningEventLike[]>([]);
  const clearedRef = useRef<string[]>([]);
  const qualitySentRef = useRef(false);

  const setPhase = useCallback((phase: VoiceCallPhase, extra?: Partial<VoiceCallState>) => {
    setState((current) => ({ ...current, phase, ...extra }));
  }, []);

  const submitQuality = useCallback(() => {
    const callId = callIdRef.current;
    if (!callId || qualitySentRef.current) return;
    if (samplesRef.current.length === 0 && warningsRef.current.length === 0) return;
    qualitySentRef.current = true;
    const summary = aggregateRtcSamples(samplesRef.current, {
      edge: deviceRef.current?.edge ?? null,
      warnings: warningsRef.current,
      warningsCleared: clearedRef.current,
    });
    // Fire and forget: diagnostics must never break hangup. keepalive so the
    // report still lands if the operator backgrounds the PWA mid-teardown.
    void fetch(withBusiness(businessSlug, "/api/voice/quality"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ callId, summary }),
      credentials: "same-origin",
      keepalive: true,
    }).catch(() => {});
  }, [businessSlug]);

  const teardown = useCallback(() => {
    if (timerRef.current != null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    const call = callRef.current;
    callRef.current = null;
    try {
      call?.disconnect();
    } catch {
      /* already gone */
    }
    const device = deviceRef.current;
    deviceRef.current = null;
    try {
      device?.destroy();
    } catch {
      /* already gone */
    }
    acceptAtRef.current = null;
    speakerOnRef.current = false;
  }, []);

  useEffect(() => teardown, [teardown]);

  const startTimer = useCallback(() => {
    acceptAtRef.current = Date.now();
    if (timerRef.current != null) window.clearInterval(timerRef.current);
    timerRef.current = window.setInterval(() => {
      const acceptAt = acceptAtRef.current;
      if (acceptAt == null) return;
      setState((current) => ({ ...current, elapsedSeconds: Math.floor((Date.now() - acceptAt) / 1000) }));
    }, 1000);
  }, []);

  const fail = useCallback(
    (error: unknown) => {
      submitQuality();
      teardown();
      setState({ ...IDLE, phase: "failed", error: friendlyError(error) });
    },
    [submitQuality, teardown],
  );

  const end = useCallback(
    (reason: string | null = null) => {
      const hadCall = callRef.current != null || deviceRef.current != null;
      submitQuality();
      teardown();
      setState((current) => ({
        ...IDLE,
        elapsedSeconds: current.elapsedSeconds,
        phase: "ended",
        endReason: hadCall ? reason : current.endReason,
      }));
    },
    [submitQuality, teardown],
  );

  const reset = useCallback(() => {
    teardown();
    startingRef.current = false;
    callIdRef.current = null;
    qualitySentRef.current = false;
    samplesRef.current = [];
    warningsRef.current = [];
    clearedRef.current = [];
    setState(IDLE);
  }, [teardown]);

  const start = useCallback(
    async (input: { conversationId: string; toE164: string }) => {
      if (startingRef.current) return;
      startingRef.current = true;
      setState({ ...IDLE, phase: "requesting" });
      const clientCallId = crypto.randomUUID();
      try {
        const first = await fetchToken(businessSlug, input.conversationId, clientCallId);
        callIdRef.current = first.callId;
        callStartRef.current = Date.now();
        qualitySentRef.current = false;
        samplesRef.current = [];
        warningsRef.current = [];
        clearedRef.current = [];
        const { Device: VoiceDevice } = await import("@twilio/voice-sdk");
        const device = new VoiceDevice(first.token, buildBrowserDeviceOptions());
        deviceRef.current = device;
        // NOTE: never device.register(), this softphone is outbound only.
        device.audio?.outgoing(false);
        device.audio?.disconnect(false);
        device.on("tokenWillExpire", () => {
          void fetchToken(businessSlug, input.conversationId, clientCallId)
            .then((fresh) => device.updateToken(fresh.token))
            .catch(() => {});
        });
        device.on("error", (deviceError: unknown) => fail(deviceError));
        setPhase("connecting");
        // No custom rtcConstraints: Twilio/browser defaults (echo
        // cancellation, noise suppression, gain control) are the supported
        // path and preserve normal phone-call usability on every platform.
        const call = await withTimeout(
          device.connect({
            params: { To: input.toE164, ObpCallId: clientCallId },
          }),
          CONNECT_TIMEOUT_MS,
          "Could not reach Twilio's voice service. Try again.",
        );
        callRef.current = call;
        call.on("audio", (audioElement: HTMLAudioElement) => {
          // The SDK owns this element and plays remote audio through it; we
          // only tune inline playback. There is exactly one remote sink: never
          // create additional Audio elements or set multiple sink ids here.
          audioElement.setAttribute("playsinline", "true");
          audioElement.autoplay = true;
          audioElement.muted = false;
          audioElement.volume = 1;
          void audioElement.play().catch(() => {});
        });
        call.on("sample", (sample: Record<string, unknown>) => {
          samplesRef.current.push(toSampleLike(sample));
        });
        call.on("warning", (name: string) => {
          warningsRef.current.push({ name: String(name), atOffsetMs: Date.now() - callStartRef.current });
        });
        call.on("warning-cleared", (name: string) => {
          clearedRef.current.push(String(name));
        });
        call.on("ringing", () => setPhase("ringing"));
        call.on("accept", () => {
          setPhase("open");
          startTimer();
        });
        call.on("reject", () => end("The call was rejected."));
        call.on("cancel", () => end("The call was cancelled."));
        call.on("disconnect", () => end(null));
        call.on("mute", (muted: boolean) => setState((current) => ({ ...current, muted })));
        call.on("error", (callError: unknown) => {
          const message = callError instanceof Error ? callError.message : "The call failed.";
          submitQuality();
          teardown();
          setState((current) => ({ ...IDLE, elapsedSeconds: current.elapsedSeconds, phase: "failed", error: message }));
        });
        const audio = device.audio;
        const speakerId = audio ? pickSpeakerDeviceId(audio.availableOutputDevices.values()) : null;
        setState((current) => ({
          ...current,
          speakerAvailable: Boolean(audio?.isOutputSelectionSupported && speakerId),
        }));
      } catch (error) {
        fail(error);
      } finally {
        startingRef.current = false;
      }
    },
    [businessSlug, end, fail, setPhase, startTimer, submitQuality, teardown],
  );

  const toggleMute = useCallback(() => {
    const call = callRef.current;
    if (!call) return;
    call.mute(!call.isMuted());
    setState((current) => ({ ...current, muted: call.isMuted() }));
  }, []);

  const sendDigits = useCallback((digits: string) => {
    const call = callRef.current;
    if (!call || !/^[0-9*#]+$/.test(digits)) return;
    try {
      call.sendDigits(digits);
    } catch {
      /* ignore: peer hung up mid-press */
    }
  }, []);

  const toggleSpeaker = useCallback(async () => {
    const audio = deviceRef.current?.audio ?? null;
    if (!audio?.isOutputSelectionSupported) return;
    const next = !speakerOnRef.current;
    try {
      if (next) {
        const speakerId = pickSpeakerDeviceId(audio.availableOutputDevices.values());
        if (!speakerId) return;
        await audio.speakerDevices.set(speakerId);
      } else {
        await audio.speakerDevices.set(DEFAULT_AUDIO_SINK);
      }
      speakerOnRef.current = next;
      setState((current) => ({ ...current, speakerOn: next }));
    } catch {
      /* leave routing and UI on the previous sink */
    }
  }, []);

  return { state, start, end, reset, toggleMute, toggleSpeaker, sendDigits };
}
