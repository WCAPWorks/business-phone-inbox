import { describe, expect, it } from "vitest";
import { estimateSegments } from "@/lib/twilio/segmentation";

describe("SMS segmentation", () => {
  it("counts a short GSM-7 message as one segment", () => {
    const result = estimateSegments("Hello from the shop");
    expect(result.encoding).toBe("GSM-7");
    expect(result.segments).toBe(1);
  });

  it("counts GSM-7 extension characters as two units", () => {
    const result = estimateSegments("Price: 5€");
    expect(result.encoding).toBe("GSM-7");
    expect(result.units).toBeGreaterThan(9);
  });

  it("switches to UCS-2 for emoji", () => {
    const result = estimateSegments("Hello 👋");
    expect(result.encoding).toBe("UCS-2");
    expect(result.unicodeTriggered).toBe(true);
  });

  it("smart-encodes curly quotes back to GSM-7", () => {
    const raw = estimateSegments("Hello “world”", { smartEncode: false });
    const smart = estimateSegments("Hello “world”", { smartEncode: true });
    expect(raw.encoding).toBe("UCS-2");
    expect(smart.encoding).toBe("GSM-7");
    expect(smart.smartEncoded).toBe(true);
  });

  it("splits GSM-7 at 161 characters into two segments", () => {
    const body = "a".repeat(161);
    expect(estimateSegments(body).segments).toBe(2);
    expect(estimateSegments("a".repeat(160)).segments).toBe(1);
    expect(estimateSegments("a".repeat(306)).segments).toBe(2);
    expect(estimateSegments("a".repeat(307)).segments).toBe(3);
  });

  it("splits UCS-2 at 71 characters into two segments", () => {
    const body = "你好".repeat(36);
    expect(estimateSegments(body).encoding).toBe("UCS-2");
    expect(estimateSegments("😀".repeat(70)).segments).toBe(1);
    expect(estimateSegments("😀".repeat(71)).segments).toBe(2);
  });

  it("flags messages over the configured maximum", () => {
    const long = "a".repeat(153 * 5);
    expect(estimateSegments(long).segments).toBeGreaterThan(4);
  });
});
