import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { getEnv } from "@/lib/env";

/**
 * Authenticated encryption vault for runtime-managed Twilio credentials.
 *
 * Security invariants:
 * - AES-256-GCM with 96-bit random IV and 128-bit authentication tag.
 * - Additional Authenticated Data binds ciphertext to key version + field name,
 *   preventing ciphertext swapping across fields or downgrading versions.
 * - Dedicated 256-bit key held strictly outside the database (OBP_CREDENTIALS_KEY).
 * - Fails closed when key is missing, malformed, weak, or reused from public
 *   identifiers / BETTER_AUTH_SECRET. Never auto-generates a replacement key.
 * - Supports key versioning + OBP_CREDENTIALS_PREVIOUS_KEYS for seamless rotation.
 */

export class CredentialVaultError extends Error {
  status: number;
  code: "ENCRYPTION_KEY_MISSING" | "ENCRYPTION_KEY_INVALID" | "DECRYPTION_FAILED";
  constructor(
    status: number,
    code: "ENCRYPTION_KEY_MISSING" | "ENCRYPTION_KEY_INVALID" | "DECRYPTION_FAILED",
    message: string,
  ) {
    super(message);
    this.name = "CredentialVaultError";
    this.status = status;
    this.code = code;
  }
}

type ParsedKey = {
  version: number;
  rawHex: string;
  key: Buffer;
};

const ENVELOPE_RE = /^enc:v([1-9][0-9]*):([A-Za-z0-9_-]+):([A-Za-z0-9_-]+):([A-Za-z0-9_-]+)$/;
const VERSIONED_KEY_RE = /^v([1-9][0-9]*):([0-9a-fA-F]{64})$/;
const BARE_KEY_RE = /^([0-9a-fA-F]{64})$/;

function parseKeyEntry(entry: string, allowBare: boolean): ParsedKey {
  const trimmed = entry.trim();
  const versioned = trimmed.match(VERSIONED_KEY_RE);
  if (versioned) {
    const version = Number.parseInt(versioned[1], 10);
    const rawHex = versioned[2].toLowerCase();
    return { version, rawHex, key: Buffer.from(rawHex, "hex") };
  }
  if (allowBare) {
    const bare = trimmed.match(BARE_KEY_RE);
    if (bare) {
      const rawHex = bare[1].toLowerCase();
      return { version: 1, rawHex, key: Buffer.from(rawHex, "hex") };
    }
  }
  throw new CredentialVaultError(
    503,
    "ENCRYPTION_KEY_INVALID",
    "OBP_CREDENTIALS_KEY must be 64 hex characters (or versioned as v2:<64 hex characters>).",
  );
}

function assertNotWeakKey(parsed: ParsedKey) {
  const env = getEnv();
  // Reject trivial repeating-byte keys (e.g. 0000... or aaaa...).
  if (/^(.)\1{63}$/.test(parsed.rawHex)) {
    throw new CredentialVaultError(
      503,
      "ENCRYPTION_KEY_INVALID",
      "OBP_CREDENTIALS_KEY is too weak. Generate a random 256-bit key with npm run env:generate.",
    );
  }
  if (env.BETTER_AUTH_SECRET && parsed.rawHex === env.BETTER_AUTH_SECRET.trim().toLowerCase()) {
    throw new CredentialVaultError(
      503,
      "ENCRYPTION_KEY_INVALID",
      "OBP_CREDENTIALS_KEY must be separate from BETTER_AUTH_SECRET.",
    );
  }
  if (env.APP_ORIGIN && parsed.rawHex === env.APP_ORIGIN.trim().toLowerCase()) {
    throw new CredentialVaultError(
      503,
      "ENCRYPTION_KEY_INVALID",
      "OBP_CREDENTIALS_KEY must not be derived from APP_ORIGIN.",
    );
  }
}

function getPrimaryKey(): ParsedKey {
  const env = getEnv();
  const raw = env.CREDENTIALS_KEY?.trim();
  if (!raw) {
    throw new CredentialVaultError(
      503,
      "ENCRYPTION_KEY_MISSING",
      "OBP_CREDENTIALS_KEY is not configured. Add a 64-character random hex key to your server environment before saving Twilio credentials.",
    );
  }
  const parsed = parseKeyEntry(raw, true);
  assertNotWeakKey(parsed);
  return parsed;
}

function getAllKeys(): Map<number, ParsedKey> {
  const map = new Map<number, ParsedKey>();
  const primary = getPrimaryKey();
  map.set(primary.version, primary);
  const previousRaw = getEnv().CREDENTIALS_PREVIOUS_KEYS?.trim();
  if (previousRaw) {
    for (const part of previousRaw.split(",")) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const parsed = parseKeyEntry(trimmed, true);
      assertNotWeakKey(parsed);
      if (!map.has(parsed.version)) {
        map.set(parsed.version, parsed);
      }
    }
  }
  return map;
}

export type CredentialVaultStatus = {
  configured: boolean;
  keyVersion: number | null;
  previousKeyVersions: number[];
  errorCode: CredentialVaultError["code"] | null;
  errorMessage: string | null;
};

export function getCredentialVaultStatus(): CredentialVaultStatus {
  try {
    const primary = getPrimaryKey();
    const all = getAllKeys();
    const previousKeyVersions = [...all.keys()]
      .filter((v) => v !== primary.version)
      .sort((a, b) => b - a);
    return {
      configured: true,
      keyVersion: primary.version,
      previousKeyVersions,
      errorCode: null,
      errorMessage: null,
    };
  } catch (error) {
    if (error instanceof CredentialVaultError) {
      return {
        configured: false,
        keyVersion: null,
        previousKeyVersions: [],
        errorCode: error.code,
        errorMessage: error.message,
      };
    }
    return {
      configured: false,
      keyVersion: null,
      previousKeyVersions: [],
      errorCode: "ENCRYPTION_KEY_INVALID",
      errorMessage: "OBP_CREDENTIALS_KEY could not be validated.",
    };
  }
}

export function encryptCredential(plaintext: string, fieldName: string): { ciphertext: string; keyVersion: number } {
  const primary = getPrimaryKey();
  const iv = randomBytes(12);
  const aad = Buffer.from(`obp:v${primary.version}:${fieldName}`, "utf8");
  const cipher = createCipheriv("aes-256-gcm", primary.key, iv);
  cipher.setAAD(aad);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  const envelope = [
    "enc",
    `v${primary.version}`,
    iv.toString("base64url"),
    tag.toString("base64url"),
    encrypted.toString("base64url"),
  ].join(":");
  return { ciphertext: envelope, keyVersion: primary.version };
}

export function decryptCredential(envelope: string, fieldName: string): string {
  const match = envelope.match(ENVELOPE_RE);
  if (!match) {
    throw new CredentialVaultError(
      503,
      "DECRYPTION_FAILED",
      "Stored credential format is invalid or corrupted.",
    );
  }
  const version = Number.parseInt(match[1], 10);
  const iv = Buffer.from(match[2], "base64url");
  const tag = Buffer.from(match[3], "base64url");
  const ciphertext = Buffer.from(match[4], "base64url");
  if (iv.length !== 12 || tag.length !== 16) {
    throw new CredentialVaultError(503, "DECRYPTION_FAILED", "Stored credential envelope is invalid.");
  }
  const keys = getAllKeys();
  const entry = keys.get(version);
  if (!entry) {
    throw new CredentialVaultError(
      503,
      "DECRYPTION_FAILED",
      `No encryption key for credential version v${version}. Restore the previous key in OBP_CREDENTIALS_PREVIOUS_KEYS or reconnect Twilio.`,
    );
  }
  try {
    const decipher = createDecipheriv("aes-256-gcm", entry.key, iv);
    decipher.setAAD(Buffer.from(`obp:v${version}:${fieldName}`, "utf8"));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  } catch {
    throw new CredentialVaultError(
      503,
      "DECRYPTION_FAILED",
      "Stored Twilio credentials could not be decrypted with the configured encryption key.",
    );
  }
}

export function envelopeKeyVersion(envelope: string | null | undefined): number | null {
  if (!envelope) return null;
  const match = envelope.match(ENVELOPE_RE);
  return match ? Number.parseInt(match[1], 10) : null;
}

export function maskSid(sid: string | null | undefined): string | null {
  const trimmed = sid?.trim();
  if (!trimmed) return null;
  if (trimmed.length <= 6) return "••••";
  return `${trimmed.slice(0, 2)}••••${trimmed.slice(-4)}`;
}

export function getPrimaryKeyVersion(): number {
  return getPrimaryKey().version;
}
