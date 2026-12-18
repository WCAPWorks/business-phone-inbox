"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Call, Device as DeviceType } from "@twilio/voice-sdk";
import { api } from "@/lib/client/api";
import { withBusiness } from "@/lib/business/paths";
import { buildBrowserDeviceOptions } from "@/lib/voice/browser-config";

/**
 * Inbound browser ringing. This is the ONLY hook that registers a Twilio
 * Device for incoming calls (enforced by tests/voice-guard). Registration
 * happens only after the server mint succeeds, which itself requires the
 * workspace voice mode to be "in_app"; in every other mode the server
 * returns 403 and this hook stays idle (no device, no ringing).
 *
 * Browser limitation (by design): an open tab can ring, but a backgrounded
 * mobile PWA cannot reliably receive VoIP. Operators rely on forwarding /
 * voicemail fallbacks for that case. See docs/VOICE-INBOUND.md.
 */
export type IncomingCallInfo = {
  from: string | null;
  callSid: string | null;
};

type TokenResponse = { token: string; expiresAt: string; incomingEnabled: boolean };

export function useInboundCall(businessSlug: string) {
  const [registered, setRegistered] = useState(false);
  const [incoming, setIncoming] = useState<IncomingCallInfo | null>(null);
  const deviceRef = useRef<DeviceType | null>(null);
  const callRef = useRef<Call | null>(null);
  const slugRef = useRef(businessSlug);
  useEffect(() => {
    slugRef.current = businessSlug;
  }, [businessSlug]);

  const clearIncoming = useCallback(() => {
    callRef.current = null;
    setIncoming(null);
  }, []);

  useEffect(() => {
    let cancelled = false;
    let device: DeviceType | null = null;

    (async () => {
      try {
        const { Device } = await import("@twilio/voice-sdk");
        const token = await api<TokenResponse>(withBusiness(businessSlug, "/api/voice/inbound-token"), {
          method: "POST",
          body: JSON.stringify({}),
        });
        if (cancelled) return;
        device = new Device(token.token, buildBrowserDeviceOptions());
        deviceRef.current = device;

        device.on("tokenWillExpire", () => {
          void api<TokenResponse>(withBusiness(slugRef.current, "/api/voice/inbound-token"), {
            method: "POST",
            body: JSON.stringify({}),
          })
            .then((fresh) => deviceRef.current?.updateToken(fresh.token))
            .catch(() => undefined);
        });

        device.on("incoming", (call: Call) => {
          if (callRef.current) {
            // Already ringing or on a call in this tab: busy, do not queue.
            call.reject();
            return;
          }
          callRef.current = call;
          const params = (call as unknown as { parameters?: Record<string, string> }).parameters ?? {};
          setIncoming({
            from: params.From ?? null,
            callSid: (call as unknown as { sid?: string }).sid ?? null,
          });
          call.once("disconnect", clearIncoming);
          call.once("cancel", clearIncoming);
          call.once("reject", clearIncoming);
        });

        device.on("error", () => {
          if (!cancelled) setRegistered(false);
        });

        await device.register();
        if (!cancelled) setRegistered(true);
      } catch {
        // Not enabled for this workspace, voice off, or no mic permission yet:
        // stay idle. Forwarding/voicemail still cover incoming calls.
        if (!cancelled) setRegistered(false);
      }
    })();

    return () => {
      cancelled = true;
      try {
        device?.destroy();
      } catch {
        // Device already torn down.
      }
      if (deviceRef.current === device) deviceRef.current = null;
      callRef.current = null;
      setIncoming(null);
      setRegistered(false);
    };
  }, [businessSlug, clearIncoming]);

  const accept = useCallback(() => {
    const call = callRef.current;
    if (!call) return;
    try {
      call.accept();
    } catch {
      clearIncoming();
    }
  }, [clearIncoming]);

  const reject = useCallback(() => {
    const call = callRef.current;
    if (!call) {
      clearIncoming();
      return;
    }
    try {
      call.reject();
    } finally {
      clearIncoming();
    }
  }, [clearIncoming]);

  return { registered, incoming, accept, reject };
}
