import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, isNull, or } from "drizzle-orm";
import { mobileAuthCodes, mobileSessions } from "@/db/schema";
import { newId, secretsEqual, sha256Hex } from "@/lib/crypto";
import { getDb } from "@/lib/db";
import { isAllowlistedEmail } from "@/lib/env";
import type { AppUser } from "@/lib/auth/session";

const ACCESS_MS = 15 * 60 * 1000;
const REFRESH_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_SESSION_MS = 90 * 24 * 60 * 60 * 1000;
const CODE_MS = 90 * 1000;
const randomSecret = () => randomBytes(32).toString("base64url");
const unauthorized = () => Object.assign(new Error("Sign in required."), { status: 401, code: "UNAUTHENTICATED" });

export function validPkce(value: string) {
  return /^[A-Za-z0-9_-]{43}$/.test(value);
}

export async function issueMobileCode(user: AppUser, challenge: string) {
  if (!isAllowlistedEmail(user.email) || !validPkce(challenge)) throw unauthorized();
  const code = randomSecret();
  const now = new Date();
  const db = await getDb();
  await db.insert(mobileAuthCodes).values({
    codeHash: sha256Hex(code), userId: user.id, email: user.email, name: user.name,
    codeChallenge: challenge, expiresAt: new Date(now.getTime() + CODE_MS), createdAt: now,
  });
  return code;
}

function credentials() {
  const accessToken = randomSecret();
  const refreshToken = randomSecret();
  const now = new Date();
  return {
    accessToken, refreshToken, now,
    accessExpiresAt: new Date(now.getTime() + ACCESS_MS),
    refreshExpiresAt: new Date(now.getTime() + REFRESH_MS),
  };
}

export async function exchangeMobileCode(code: string, verifier: string) {
  if (!validPkce(verifier) || !/^[A-Za-z0-9_-]{43}$/.test(code)) throw unauthorized();
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const codeHash = sha256Hex(code);
  const db = await getDb();
  const now = new Date();
  const [candidate] = await db.select({ codeChallenge: mobileAuthCodes.codeChallenge }).from(mobileAuthCodes)
    .where(and(
      eq(mobileAuthCodes.codeHash, codeHash),
      isNull(mobileAuthCodes.consumedAt),
      gt(mobileAuthCodes.expiresAt, now),
    )).limit(1);
  if (!candidate || !secretsEqual(candidate.codeChallenge, challenge)) throw unauthorized();
  const [claim] = await db.update(mobileAuthCodes).set({ consumedAt: now }).where(and(
    eq(mobileAuthCodes.codeHash, codeHash),
    eq(mobileAuthCodes.codeChallenge, candidate.codeChallenge),
    isNull(mobileAuthCodes.consumedAt),
    gt(mobileAuthCodes.expiresAt, now),
  )).returning();
  if (!claim || !isAllowlistedEmail(claim.email)) throw unauthorized();
  const tokens = credentials();
  await db.insert(mobileSessions).values({
    id: newId(), userId: claim.userId, email: claim.email, name: claim.name,
    accessHash: sha256Hex(tokens.accessToken), refreshHash: sha256Hex(tokens.refreshToken),
    accessExpiresAt: tokens.accessExpiresAt, refreshExpiresAt: tokens.refreshExpiresAt,
    createdAt: tokens.now, updatedAt: tokens.now,
  });
  return { accessToken: tokens.accessToken, refreshToken: tokens.refreshToken, accessExpiresAt: tokens.accessExpiresAt.toISOString(), user: { id: claim.userId, email: claim.email, name: claim.name } };
}

export async function refreshMobileSession(refreshToken: string) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(refreshToken)) throw unauthorized();
  const db = await getDb();
  const tokens = credentials();
  const absoluteCutoff = new Date(tokens.now.getTime() - MAX_SESSION_MS);
  const [row] = await db.update(mobileSessions).set({
    accessHash: sha256Hex(tokens.accessToken), refreshHash: sha256Hex(tokens.refreshToken),
    accessExpiresAt: tokens.accessExpiresAt, refreshExpiresAt: tokens.refreshExpiresAt,
    updatedAt: tokens.now,
  }).where(and(
    eq(mobileSessions.refreshHash, sha256Hex(refreshToken)),
    isNull(mobileSessions.revokedAt),
    gt(mobileSessions.refreshExpiresAt, tokens.now),
    gt(mobileSessions.createdAt, absoluteCutoff),
  )).returning();
  if (!row) throw unauthorized();
  if (!isAllowlistedEmail(row.email)) {
    await db.update(mobileSessions).set({ revokedAt: tokens.now, updatedAt: tokens.now })
      .where(eq(mobileSessions.id, row.id));
    throw unauthorized();
  }
  return { accessToken: tokens.accessToken, refreshToken: tokens.refreshToken, accessExpiresAt: tokens.accessExpiresAt.toISOString(), user: { id: row.userId, email: row.email, name: row.name } };
}

export async function requireMobileUser(request: Request): Promise<AppUser> {
  const bearer = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(request.headers.get("authorization") ?? "");
  if (!bearer) throw unauthorized();
  const db = await getDb();
  const now = new Date();
  const absoluteCutoff = new Date(now.getTime() - MAX_SESSION_MS);
  const [row] = await db.select().from(mobileSessions).where(and(
    eq(mobileSessions.accessHash, sha256Hex(bearer[1])),
    isNull(mobileSessions.revokedAt),
    gt(mobileSessions.accessExpiresAt, now),
    gt(mobileSessions.createdAt, absoluteCutoff),
  )).limit(1);
  if (!row) throw unauthorized();
  if (!isAllowlistedEmail(row.email)) {
    await db.update(mobileSessions).set({ revokedAt: now, updatedAt: now })
      .where(eq(mobileSessions.id, row.id));
    throw unauthorized();
  }
  return { id: row.userId, email: row.email, name: row.name };
}

export async function revokeMobileSession(request: Request, refreshToken?: string) {
  const bearer = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(request.headers.get("authorization") ?? "");
  const conditions = [];
  if (bearer) conditions.push(eq(mobileSessions.accessHash, sha256Hex(bearer[1])));
  if (refreshToken && /^[A-Za-z0-9_-]{43}$/.test(refreshToken)) {
    conditions.push(eq(mobileSessions.refreshHash, sha256Hex(refreshToken)));
  }
  if (!conditions.length) return;
  const db = await getDb();
  await db.update(mobileSessions).set({ revokedAt: new Date(), updatedAt: new Date() })
    .where(or(...conditions));
}

/** Revoke every mobile session for a user (member removal). */
export async function revokeAllMobileSessions(userId: string) {
  const db = await getDb();
  await db.update(mobileSessions).set({ revokedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(mobileSessions.userId, userId), isNull(mobileSessions.revokedAt)));
}
