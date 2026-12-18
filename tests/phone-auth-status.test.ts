import { describe, expect, it } from "vitest";
import { isAllowlistedEmail, parseAllowlist } from "@/lib/env";
import { formatPhoneDisplay, normalizeToE164 } from "@/lib/phone";
import { assertMutationOrigin } from "@/lib/security/origin";
import { mapTwilioStatus, shouldAcceptStatusUpdate } from "@/lib/twilio/status";

describe("phone normalization", () => {
  it("normalizes Canadian local numbers to E.164", () => {
    expect(normalizeToE164("9025550101")).toBe("+19025550101");
    expect(normalizeToE164("+1 902 555 0101")).toBe("+19025550101");
  });

  it("rejects invalid numbers", () => {
    expect(normalizeToE164("not-a-number")).toBeNull();
    expect(normalizeToE164("123")).toBeNull();
  });

  it("formats national Canadian numbers", () => {
    expect(formatPhoneDisplay("+19025550123")).toMatch(/902/);
  });
});

describe("authorization allowlist", () => {
  it("parses comma-separated emails", () => {
    expect(parseAllowlist("Alex@Example.test, sam@example.test")).toEqual(["alex@example.test", "sam@example.test"]);
  });

  it("allows only listed emails", () => {
    expect(isAllowlistedEmail("alex@example.test")).toBe(true);
    expect(isAllowlistedEmail("stranger@example.com")).toBe(false);
    expect(isAllowlistedEmail(null)).toBe(false);
  });
});

describe("send/delivery state machine", () => {
  it("maps Twilio statuses without inferring delivered from queued", () => {
    expect(mapTwilioStatus("queued")).toBe("sending");
    expect(mapTwilioStatus("accepted")).toBe("sending");
    expect(mapTwilioStatus("sent")).toBe("sent");
    expect(mapTwilioStatus("delivered")).toBe("delivered");
    expect(mapTwilioStatus("undelivered")).toBe("failed");
    expect(mapTwilioStatus("failed")).toBe("failed");
    expect(mapTwilioStatus("weird-new-field")).toBe("unknown");
  });

  it("does not regress a delivered status", () => {
    expect(shouldAcceptStatusUpdate("delivered", "sent")).toBe(false);
    expect(shouldAcceptStatusUpdate("sent", "delivered")).toBe(true);
    expect(shouldAcceptStatusUpdate("queued", "failed")).toBe(true);
  });
});

describe("origin protection", () => {
  it("rejects unexpected origins on mutations", () => {
    const request = new Request("http://127.0.0.1:3000/api/messages/send?business=detailing", {
      method: "POST",
      headers: { origin: "https://evil.example" },
    });
    expect(() => assertMutationOrigin(request)).toThrow();
  });

  it("accepts the configured app origin", () => {
    const request = new Request("http://127.0.0.1:3000/api/messages/send?business=detailing", {
      method: "POST",
      headers: { origin: "http://127.0.0.1:3000" },
    });
    expect(() => assertMutationOrigin(request)).not.toThrow();
  });
});
