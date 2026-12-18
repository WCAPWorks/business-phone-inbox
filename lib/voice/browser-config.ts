import type { Call, Device } from "@twilio/voice-sdk";

/**
 * Browser softphone media configuration. Single source of truth for the
 * Twilio Voice SDK Device options, shared by the call hook and the preflight
 * diagnostic so both exercise the same path.
 *
 * - Opus first: per Twilio's Voice SDK docs, Opus gives better quality for
 *   lower bandwidth and holds up better under poor network conditions than
 *   PCMU. The old "PCMU avoids PSTN transcoding" reasoning optimized for the
 *   wired tail while sacrificing the lossy first hop (operator Wi-Fi/cell),
 *   which is where choppy audio actually comes from.
 * - `roaming` edge: Twilio's Global Low Latency routing picks the nearest
 *   point of presence per operator instead of pinning everyone to one edge.
 */
export const BROWSER_CODEC_PREFERENCES: Call.Codec[] = ["opus", "pcmu"] as Call.Codec[];

export const BROWSER_EDGE = "roaming";

export function buildBrowserDeviceOptions(): Device.Options {
  return {
    codecPreferences: [...BROWSER_CODEC_PREFERENCES],
    edge: BROWSER_EDGE,
    dscp: true,
    enableImprovedSignalingErrorPrecision: true,
  };
}
