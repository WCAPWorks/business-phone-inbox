import { sql } from "drizzle-orm";
import { newId } from "@/lib/crypto";
import { getDb } from "@/lib/db";
import { getEnv } from "@/lib/env";

export class RateLimitError extends Error {
  status = 429;
  code = "RATE_LIMIT";
  constructor(message: string) {
    super(message);
    this.name = "RateLimitError";
  }
}

const RATE_LIMIT_SENTINEL_UUID = "00000000-0000-4000-8000-000000000000";

async function reserve(
  kind: "send" | "voice-call" | "voice-preflight" | "campaign-send" | "campaign-import" | "campaign-create",
  userId: string,
  conversationId: string,
  limits: number[],
) {
  const db = await getDb();
  const raw = await db.execute(sql`SELECT obp_reserve_rate_limit(${newId()}::uuid, ${userId}, ${conversationId}::uuid,
    ${kind}, ${limits[0]}::integer, ${limits[1]}::integer, ${limits[2]}::integer, ${limits[3]}::integer) AS reason`);
  const rows = (Array.isArray(raw) ? raw : (raw as unknown as { rows: Array<{ reason: string | null }> }).rows) as Array<{ reason: string | null }>;
  return rows[0]?.reason;
}

export async function assertSendRateLimit(userId: string, conversationId: string) {
  const env = getEnv();
  const reason = await reserve("send", userId, conversationId, [env.SMS_RATE_LIMIT_PER_USER_PER_MINUTE,
    env.SMS_RATE_LIMIT_PER_USER_PER_HOUR, env.SMS_RATE_LIMIT_PER_RECIPIENT_PER_MINUTE, env.SMS_RATE_LIMIT_GLOBAL_PER_DAY]);
  if (reason === "minute") throw new RateLimitError("Too many messages in the last minute. Wait and try again.");
  if (reason === "hour") throw new RateLimitError("Hourly send limit reached. Wait and try again.");
  if (reason === "recipient") throw new RateLimitError("This conversation is being messaged too quickly.");
  if (reason === "day") throw new RateLimitError("Daily SMS limit reached for Business Phone Inbox.");
}

export async function assertVoiceRateLimit(userId: string, conversationId: string) {
  const env = getEnv();
  const reason = await reserve("voice-call", userId, conversationId, [env.VOICE_RATE_LIMIT_PER_USER_PER_MINUTE,
    env.VOICE_RATE_LIMIT_PER_USER_PER_HOUR, env.VOICE_RATE_LIMIT_PER_RECIPIENT_PER_MINUTE, env.VOICE_RATE_LIMIT_GLOBAL_PER_DAY]);
  if (reason === "minute") throw new RateLimitError("Too many calls in the last minute. Wait and try again.");
  if (reason === "hour") throw new RateLimitError("Hourly call limit reached. Wait and try again.");
  if (reason === "recipient") throw new RateLimitError("This conversation is being called too quickly.");
  if (reason === "day") throw new RateLimitError("Daily call limit reached for Business Phone Inbox.");
}

/**
 * Persistent daily cap for bulk campaign sends. Campaigns deliberately do
 * not use the 1:1 per-user/per-minute windows (they are paced per batch and
 * operator-confirmed), but the rolling-24h total is reserved in Postgres
 * under the same advisory-lock discipline, so restarts, replicas, and
 * concurrent workers cannot exceed CAMPAIGN_MAX_SENDS_PER_DAY.
 */
export async function assertCampaignSendLimit(userId: string, campaignId: string) {
  const env = getEnv();
  const reason = await reserve("campaign-send", userId, campaignId, [
    120, 1000, 120, env.CAMPAIGN_MAX_SENDS_PER_DAY,
  ]);
  if (reason === "minute") {
    throw new RateLimitError("Too many campaign messages sent in the last minute. Wait briefly and try again.");
  }
  if (reason === "hour") {
    throw new RateLimitError("Hourly campaign send limit reached. Wait and try again.");
  }
  if (reason === "recipient") {
    throw new RateLimitError("This campaign is sending too quickly. Wait briefly and try again.");
  }
  if (reason === "day") {
    throw new RateLimitError("Daily campaign send limit reached. Remaining recipients were not sent.");
  }
}

export async function assertPreflightRateLimit(userId: string) {
  const reason = await reserve("voice-preflight", userId, RATE_LIMIT_SENTINEL_UUID, [6, 20, 6, 100]);
  if (reason) {
    throw new RateLimitError("Too many call-quality tests. Wait a moment and try again.");
  }
}

export async function assertCampaignImportRateLimit(userId: string, campaignId: string) {
  const reason = await reserve("campaign-import", userId, campaignId, [10, 30, 10, 200]);
  if (reason) {
    throw new RateLimitError("Too many recipient imports. Wait a moment and try again.");
  }
}

export async function assertCampaignCreateRateLimit(userId: string, businessId: string) {
  const reason = await reserve("campaign-create", userId, businessId, [15, 60, 15, 300]);
  if (reason) {
    throw new RateLimitError("Too many campaigns created recently. Wait a moment and try again.");
  }
}

const INSTALL_CLAIM_MAX_PER_USER = 5;
const INSTALL_CLAIM_WINDOW_SQL = sql`interval '10 minutes'`;
const INSTALL_CLAIM_IP_MAX_FAILURES = 5;
const INSTALL_CLAIM_IP_MAX_BUCKETS = 1000;
const INSTALL_CLAIM_IP_WINDOW_MS = 10 * 60 * 1000;
const installClaimIpBuckets = new Map<string, { count: number; resetAt: number }>();

export function isInstallClaimIpThrottled(request: Request): boolean {
  const bucket = installClaimIpBuckets.get(extractClientIp(request));
  return Boolean(bucket && bucket.count >= INSTALL_CLAIM_IP_MAX_FAILURES && bucket.resetAt > Date.now());
}

export function recordInstallClaimIpFailure(request: Request): void {
  const key = extractClientIp(request);
  const now = Date.now();
  const bucket = installClaimIpBuckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    if (installClaimIpBuckets.size >= INSTALL_CLAIM_IP_MAX_BUCKETS) {
      pruneMap(installClaimIpBuckets, now, INSTALL_CLAIM_IP_MAX_BUCKETS);
    }
    installClaimIpBuckets.set(key, { count: 1, resetAt: now + INSTALL_CLAIM_IP_WINDOW_MS });
  } else {
    bucket.count += 1;
  }
}

export async function isInstallClaimRateLimited(userId: string): Promise<boolean> {
  const db = await getDb();
  const raw = await db.execute(sql`
    SELECT count(*)::int AS user_count
    FROM rate_limit_events
    WHERE kind = 'install-claim-fail'
      AND user_id = ${userId}
      AND created_at > clock_timestamp() - ${INSTALL_CLAIM_WINDOW_SQL}
  `);
  const rows = (Array.isArray(raw) ? raw : (raw as unknown as { rows: Array<{ user_count: number }> }).rows) as Array<{ user_count: number }>;
  const userCount = Number(rows[0]?.user_count ?? 0);
  return userCount >= INSTALL_CLAIM_MAX_PER_USER;
}

export async function recordInstallClaimFailure(userId: string): Promise<void> {
  const db = await getDb();
  await db.execute(sql`
    INSERT INTO rate_limit_events (id, user_id, conversation_id, kind, created_at)
    VALUES (${newId()}::uuid, ${userId}, NULL, 'install-claim-fail', clock_timestamp())
  `);
}

// In-memory fixed-window limiter for unauthenticated webhook endpoints. Runs
// before signature validation and DB work so floods cost ~nothing. Per-instance
// only (degrades gracefully on multi-instance deploys); the DB-backed send
// limiter above remains the billing-critical control.
const WEBHOOK_IP_MAX_PER_MINUTE = 120;
const WEBHOOK_SID_MAX_PER_MINUTE = 30;
const WEBHOOK_WINDOW_MS = 60_000;
const WEBHOOK_MAX_BUCKETS = 5000;

type WebhookBucket = { count: number; resetAt: number };
const webhookBuckets = new Map<string, WebhookBucket>();

function pruneMap<T extends { resetAt: number }>(map: Map<string, T>, now: number, maxSize: number) {
  for (const [key, bucket] of map) {
    if (bucket.resetAt <= now) map.delete(key);
  }
  while (map.size >= maxSize) {
    const oldestKey = map.keys().next().value;
    if (oldestKey === undefined) break;
    map.delete(oldestKey);
  }
}

function checkWebhookBucket(key: string, max: number) {
  const now = Date.now();
  const bucket = webhookBuckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    if (webhookBuckets.size >= WEBHOOK_MAX_BUCKETS) pruneMap(webhookBuckets, now, WEBHOOK_MAX_BUCKETS);
    webhookBuckets.set(key, { count: 1, resetAt: now + WEBHOOK_WINDOW_MS });
    return;
  }
  bucket.count += 1;
  if (bucket.count > max) {
    throw new RateLimitError("Too many webhook requests.");
  }
}

const GENERIC_MAX_BUCKETS = 2000;
const genericBuckets = new Map<string, WebhookBucket>();

export function checkBoundedIpRateLimit(
  namespace: string,
  key: string,
  max: number,
  windowMs: number,
): boolean {
  const now = Date.now();
  const bucketKey = `${namespace}:${key.slice(0, 128)}`;
  const bucket = genericBuckets.get(bucketKey);
  if (!bucket || bucket.resetAt <= now) {
    if (genericBuckets.size >= GENERIC_MAX_BUCKETS) pruneMap(genericBuckets, now, GENERIC_MAX_BUCKETS);
    genericBuckets.set(bucketKey, { count: 1, resetAt: now + windowMs });
    return true;
  }
  bucket.count += 1;
  return bucket.count <= max;
}

export function extractClientIp(request: Request): string {
  const direct =
    request.headers.get("cf-connecting-ip")?.trim() ||
    request.headers.get("x-vercel-forwarded-for")?.split(",").pop()?.trim() ||
    request.headers.get("fly-client-ip")?.trim() ||
    request.headers.get("x-real-ip")?.trim();
  if (direct) return direct.slice(0, 64);
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const parts = forwarded.split(",").map((p) => p.trim()).filter(Boolean);
    const rightmost = parts[parts.length - 1];
    if (rightmost) return rightmost.slice(0, 64);
  }
  return "unknown";
}

export function webhookClientIp(request: Request) {
  return extractClientIp(request);
}

export function assertWebhookRateLimit(input: {
  route: "inbound" | "status" | "voice-outbound" | "voice-status" | "cellular-status" | "voice-preflight" | "voice-preflight-playback" | "voice-inbound" | "voicemail-status";
  request: Request;
  sid: string | null;
}) {
  const keyPrefix = `twilio:${input.route}`;
  checkWebhookBucket(`${keyPrefix}:ip:${webhookClientIp(input.request)}`, WEBHOOK_IP_MAX_PER_MINUTE);
  if (input.sid) {
    checkWebhookBucket(`${keyPrefix}:sid:${input.sid.slice(0, 64)}`, WEBHOOK_SID_MAX_PER_MINUTE);
  }
}

export function resetWebhookRateLimitsForTests() {
  webhookBuckets.clear();
}

export function resetInMemoryRateLimitsForTests() {
  webhookBuckets.clear();
  genericBuckets.clear();
  installClaimIpBuckets.clear();
}
