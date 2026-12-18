import { afterEach, describe, expect, it, vi } from "vitest";
import {
  compareVersions,
  fetchLatestRelease,
  normalizeRepositorySlug,
  updateIsAvailable,
} from "@/lib/version-check";

describe("compareVersions", () => {
  it("compares equal versions as 0", () => {
    expect(compareVersions("1.1.0", "1.1.0")).toBe(0);
    expect(compareVersions("v1.1.0", "1.1.0")).toBe(0);
    expect(compareVersions("1.1", "1.1.0")).toBe(0);
  });

  it("orders numerically, not lexicographically", () => {
    expect(compareVersions("1.10.0", "1.9.0")).toBe(1);
    expect(compareVersions("1.9.0", "1.10.0")).toBe(-1);
    expect(compareVersions("2.0.0", "1.99.99")).toBe(1);
  });

  it("treats unparseable inputs as equal so no update is offered", () => {
    expect(compareVersions("not-a-version", "1.0.0")).toBe(0);
    expect(updateIsAvailable("1.0.0", null)).toBe(false);
    expect(updateIsAvailable("1.0.0", "garbage")).toBe(false);
  });

  it("offers an update only for strictly newer versions", () => {
    expect(updateIsAvailable("1.1.0", "1.2.0")).toBe(true);
    expect(updateIsAvailable("1.1.0", "1.1.0")).toBe(false);
    expect(updateIsAvailable("1.1.0", "1.0.9")).toBe(false);
  });
});

describe("normalizeRepositorySlug", () => {
  it("accepts owner/repo slugs and falls back for anything else", () => {
    expect(normalizeRepositorySlug("fork/business-phone-inbox")).toBe("fork/business-phone-inbox");
    expect(normalizeRepositorySlug("https://evil.example/x")).toBe("WCAPWorks/business-phone-inbox");
    expect(normalizeRepositorySlug(undefined)).toBe("WCAPWorks/business-phone-inbox");
    expect(normalizeRepositorySlug("no-slash")).toBe("WCAPWorks/business-phone-inbox");
  });
});

describe("fetchLatestRelease", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stubFetch(impl: (url: string) => Promise<unknown>) {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        calls.push(String(url));
        return impl(String(url));
      }),
    );
    return calls;
  }

  it("returns the parsed release for the fixed GitHub URL", async () => {
    const calls = stubFetch(async () => ({
      ok: true,
      json: async () => ({ tag_name: "v1.2.0", html_url: "https://github.com/WCAPWorks/business-phone-inbox/releases/tag/v1.2.0", name: "Release" }),
    }));
    const release = await fetchLatestRelease("WCAPWorks/business-phone-inbox");
    expect(release).toEqual({ version: "1.2.0", url: "https://github.com/WCAPWorks/business-phone-inbox/releases/tag/v1.2.0", name: "Release" });
    expect(calls).toEqual(["https://api.github.com/repos/WCAPWorks/business-phone-inbox/releases/latest"]);
  });

  it("returns null on HTTP errors, network failures, and malformed payloads", async () => {
    stubFetch(async () => ({ ok: false, json: async () => ({}) }));
    expect(await fetchLatestRelease(undefined)).toBeNull();

    stubFetch(async () => {
      throw new Error("network down");
    });
    expect(await fetchLatestRelease(undefined)).toBeNull();

    stubFetch(async () => ({ ok: true, json: async () => ({ tag_name: "beta-x", html_url: "u" }) }));
    expect(await fetchLatestRelease(undefined)).toBeNull();
  });

  it("never lets a caller-supplied repository escape api.github.com", async () => {
    const calls = stubFetch(async () => ({
      ok: true,
      json: async () => ({ tag_name: "v9.9.9", html_url: "https://github.com/WCAPWorks/business-phone-inbox/releases/tag/v1.2.0" }),
    }));
    await fetchLatestRelease("https://evil.example/../../x");
    expect(calls[0]).toBe("https://api.github.com/repos/WCAPWorks/business-phone-inbox/releases/latest");
  });
});
