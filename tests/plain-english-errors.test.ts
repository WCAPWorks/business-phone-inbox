import { describe, expect, it } from "vitest";
import { plainEnglishSummary, toPlainEnglishError } from "@/lib/errors/plain-english";
import { twilioErrorCopy } from "@/lib/twilio/status";

describe("plain-English error translator", () => {
  it("explains common Twilio error codes in plain English", () => {
    const cases: Array<[string, RegExp]> = [
      ["20003", /credentials|Account ID|secret/i],
      ["20008", /permission/i],
      ["20404", /could not find/i],
      ["20429", /Too many requests/i],
      ["20500", /temporary problem|Twilio's side/i],
      ["21211", /phone number/i],
      ["21608", /trial/i],
      ["21610", /opted out|STOP/i],
      ["30007", /spam|filter/i],
      ["30034", /register|A2P|10DLC/i],
    ];
    for (const [code, pattern] of cases) {
      const result = toPlainEnglishError({ providerCode: code });
      expect(result.title).toBeTruthy();
      expect(result.explanation).toBeTruthy();
      expect(result.action).toBeTruthy();
      expect(`${result.title} ${result.explanation} ${result.action}`).toMatch(pattern);
    }
  });

  it("explains app error codes and HTTP statuses clearly", () => {
    expect(toPlainEnglishError({ code: "STALE_PLAN" }).title).toMatch(/changed/i);
    expect(toPlainEnglishError({ code: "REAUTH_REQUIRED", status: 428 }).title).toMatch(/password|confirm/i);
    expect(toPlainEnglishError({ code: "ACCOUNT_CHANGED" }).explanation).toMatch(/account/i);
    expect(toPlainEnglishError({ code: "ENCRYPTION_KEY_MISSING" }).action).toMatch(/OBP_CREDENTIALS_KEY|encryption key/i);
    expect(toPlainEnglishError({ status: 401 }).action).toMatch(/sign\s+(back\s+)?in/i);
    expect(toPlainEnglishError({ status: 403 }).title.length).toBeGreaterThan(5);
    expect(toPlainEnglishError({ status: 429 }).action).toMatch(/wait|moment/i);
    expect(toPlainEnglishError({ status: 503 }).title.length).toBeGreaterThan(5);
  });

  it("keeps technical details sanitized and never echoes raw Twilio SIDs or secrets", () => {
    const fakeAccount = "AC" + "a1b2c3d4".repeat(4);
    const fakeKey = "SK" + "d4c3b2a1".repeat(4);
    const result = toPlainEnglishError({
      providerCode: "20003",
      message: `Failed for ${fakeAccount} using ${fakeKey} token=supersecret12345`,
    });
    const combined = `${result.title} ${result.explanation} ${result.action} ${result.technicalDetail ?? ""}`;
    expect(combined).not.toContain(fakeAccount);
    expect(combined).not.toContain(fakeKey);
    expect(combined).not.toContain("supersecret12345");
  });

  it("formats twilioErrorCopy and plainEnglishSummary cleanly", () => {
    expect(twilioErrorCopy("21610")).toMatch(/opted out|STOP/i);
    expect(twilioErrorCopy(null)).toMatch(/try again|could not/i);
    expect(plainEnglishSummary({ status: 500 })).toMatch(/try again|wrong/i);
  });
});
