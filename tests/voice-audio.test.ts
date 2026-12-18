import { describe, expect, it } from "vitest";
import { DEFAULT_AUDIO_SINK, isIosDevice, pickSpeakerDeviceId } from "@/lib/voice/audio";

describe("speaker device pick", () => {
  it("ignores default/communications aliases and prefers a speaker-labeled device", () => {
    const id = pickSpeakerDeviceId([
      { deviceId: "default", label: "Default" },
      { deviceId: "communications", label: "Communications" },
      { deviceId: "sink-a", label: "Headphones" },
      { deviceId: "sink-b", label: "Built-in Speaker" },
    ]);
    expect(id).toBe("sink-b");
  });

  it("returns a single fallback device, never multiple sinks", () => {
    const id = pickSpeakerDeviceId([
      { deviceId: DEFAULT_AUDIO_SINK, label: "Default" },
      { deviceId: "usb-1", label: "USB Audio" },
      { deviceId: "usb-2", label: "HDMI" },
    ]);
    expect(id).toBe("usb-1");
  });

  it("returns null when the OS only exposes the default sink", () => {
    expect(pickSpeakerDeviceId([{ deviceId: "default", label: "Default" }])).toBeNull();
    expect(pickSpeakerDeviceId([])).toBeNull();
  });
});

describe("iOS detection", () => {
  it("treats iPhone and iPadOS as iOS", () => {
    expect(isIosDevice("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)")).toBe(true);
    expect(isIosDevice("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", 5, "MacIntel")).toBe(true);
    expect(isIosDevice("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", 0, "MacIntel")).toBe(false);
  });
});
