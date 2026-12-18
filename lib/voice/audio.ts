/** Twilio/browser alias for the OS default output. Restoring this undoes a sink switch. */
export const DEFAULT_AUDIO_SINK = "default";

/** iPhone/iPad (including iPadOS pretending to be Mac). WebRTC there always uses the loudspeaker. */
export function isIosDevice(userAgent: string, maxTouchPoints = 0, platform = ""): boolean {
  if (/iPad|iPhone|iPod/i.test(userAgent)) return true;
  return platform === "MacIntel" && maxTouchPoints > 1;
}

/**
 * Pick a single non-default output for a "speaker" toggle. Never returns a list:
 * routing call audio to multiple sinks at once is a source of echo and crackle.
 */
export function pickSpeakerDeviceId(devices: Iterable<{ deviceId: string; label: string }>): string | null {
  const list = [...devices];
  const usable = list.filter((device) => device.deviceId !== DEFAULT_AUDIO_SINK && device.deviceId !== "communications");
  const labeled = usable.find((device) => /speaker|built-in/i.test(device.label));
  return labeled?.deviceId ?? usable[0]?.deviceId ?? null;
}
