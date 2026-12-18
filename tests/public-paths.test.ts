import { describe, expect, it } from "vitest";

import { publicPath } from "@/lib/auth/session";

describe("publicPath exemptions", () => {
  it("lets the cron tick reach its own secret check without a browser session", () => {
    // The tick route authenticates with OBP_CRON_SECRET; platform schedulers
    // have no session cookie. Without this exemption the proxy 401s first.
    expect(publicPath("/api/cron/tick")).toBe(true);
  });

  it("does not widen access beyond the exact tick route", () => {
    expect(publicPath("/api/cron")).toBe(false);
    expect(publicPath("/api/cron/tick/extra")).toBe(false);
    expect(publicPath("/api/business/settings")).toBe(false);
    expect(publicPath("/api/export")).toBe(false);
  });

  it("keeps the established public surface", () => {
    for (const path of [
      "/login",
      "/setup",
      "/invite",
      "/api/install/status",
      "/api/install/claim",
      "/api/auth/sign-in/email",
      "/api/twilio/inbound",
      "/sw.js",
      "/manifest.webmanifest",
      "/favicon.svg",
      "/favicon.ico",
      "/favicon.png",
    ]) {
      expect(publicPath(path), path).toBe(true);
    }
  });
});
