import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetEnvCache } from "@/lib/env";
import {
  CredentialVaultError,
  decryptCredential,
  encryptCredential,
  getCredentialVaultStatus,
  maskSid,
} from "@/lib/security/credential-vault";

const KEY_V1 = randomBytes(32).toString("hex");
const KEY_V2 = randomBytes(32).toString("hex");
const AUTH_SECRET = randomBytes(32).toString("hex");

const savedEnv: Record<string, string | undefined> = {};

function setEnv(values: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(values)) {
    if (!(k in savedEnv)) savedEnv[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  resetEnvCache();
}

describe("credential vault (AES-256-GCM)", () => {
  beforeEach(() => {
    setEnv({
      OBP_CREDENTIALS_KEY: KEY_V1,
      OBP_CREDENTIALS_PREVIOUS_KEYS: undefined,
      BETTER_AUTH_SECRET: AUTH_SECRET,
      APP_ORIGIN: "https://phone.example.com",
    });
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    for (const k of Object.keys(savedEnv)) delete savedEnv[k];
    resetEnvCache();
  });

  it("round-trips credentials with versioned AES-256-GCM envelope", () => {
    const secret = "test-twilio-auth-token-value-12345";
    const env = encryptCredential(secret, "auth_token");
    expect(env.ciphertext).toMatch(/^enc:v1:/);
    expect(env.ciphertext).not.toContain(secret);
    expect(env.keyVersion).toBe(1);
    expect(decryptCredential(env.ciphertext, "auth_token")).toBe(secret);
  });

  it("rejects tampered ciphertext and field-swap AAD mismatch", () => {
    const env = encryptCredential("my-secret-token", "auth_token");
    expect(() => decryptCredential(env.ciphertext, "api_key_secret")).toThrow(CredentialVaultError);
    const parts = env.ciphertext.split(":");
    parts[4] = parts[4].slice(0, -2) + (parts[4].endsWith("AA") ? "BB" : "AA");
    expect(() => decryptCredential(parts.join(":"), "auth_token")).toThrow(CredentialVaultError);
  });

  it("fails closed when encryption key is missing, malformed, weak, or reused", () => {
    setEnv({ OBP_CREDENTIALS_KEY: undefined });
    expect(() => encryptCredential("x", "auth_token")).toThrowError(/not configured/i);
    expect(getCredentialVaultStatus().configured).toBe(false);

    setEnv({ OBP_CREDENTIALS_KEY: "not-hex" });
    expect(() => encryptCredential("x", "auth_token")).toThrowError(/64 hex/i);

    setEnv({ OBP_CREDENTIALS_KEY: "a".repeat(64) });
    expect(() => encryptCredential("x", "auth_token")).toThrowError(/weak/i);

    setEnv({ OBP_CREDENTIALS_KEY: AUTH_SECRET });
    expect(() => encryptCredential("x", "auth_token")).toThrowError(/separate from BETTER_AUTH_SECRET/i);
  });

  it("supports v1 -> v2 key rotation via OBP_CREDENTIALS_PREVIOUS_KEYS", () => {
    const v1Cipher = encryptCredential("rotate-me-secret", "auth_token");
    expect(v1Cipher.keyVersion).toBe(1);

    setEnv({
      OBP_CREDENTIALS_KEY: `v2:${KEY_V2}`,
      OBP_CREDENTIALS_PREVIOUS_KEYS: `v1:${KEY_V1}`,
    });

    const status = getCredentialVaultStatus();
    expect(status.configured).toBe(true);
    expect(status.keyVersion).toBe(2);
    expect(decryptCredential(v1Cipher.ciphertext, "auth_token")).toBe("rotate-me-secret");

    const v2Cipher = encryptCredential("rotate-me-secret", "auth_token");
    expect(v2Cipher.keyVersion).toBe(2);
    expect(v2Cipher.ciphertext).toMatch(/^enc:v2:/);
    expect(decryptCredential(v2Cipher.ciphertext, "auth_token")).toBe("rotate-me-secret");

    // Removing previous key makes old ciphertext unreadable (fails closed).
    setEnv({ OBP_CREDENTIALS_PREVIOUS_KEYS: undefined });
    expect(() => decryptCredential(v1Cipher.ciphertext, "auth_token")).toThrow(CredentialVaultError);
  });

  it("masks SIDs without exposing full identifiers", () => {
    expect(maskSid("AC" + "1234567890abcdef".repeat(2))).toMatch(/^AC•+cdef$/);
    expect(maskSid(null)).toBeNull();
    expect(maskSid("")).toBeNull();
  });
});
