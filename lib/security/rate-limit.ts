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

async function reserve(kind: "send" | "voice-call" | "campaign-send", userId: string, conversationId: string, limits: number[]) {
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
    1_000_000, 1_000_000, 1_000_000, env.CAMPAIGN_MAX_SENDS_PER_DAY,
  ]);
  if (reason === "day") {
    throw new RateLimitError("Daily campaign send limit reached. Remaining recipients were not sent.");
  }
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

function pruneWebhookBuckets(now: number) {
  for (const [key, bucket] of webhookBuckets) {
    if (bucket.resetAt <= now) webhookBuckets.delete(key);
  }
}

function checkWebhookBucket(key: string, max: number) {
  const now = Date.now();
  const bucket = webhookBuckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    webhookBuckets.set(key, { count: 1, resetAt: now + WEBHOOK_WINDOW_MS });
    if (webhookBuckets.size > WEBHOOK_MAX_BUCKETS) pruneWebhookBuckets(now);
    return;
  }
  bucket.count += 1;
  if (bucket.count > max) {
    throw new RateLimitError("Too many webhook requests.");
  }
}

export function webhookClientIp(request: Request) {
  const forwarded = request.headers.get("x-forwarded-for");
  const ip = forwarded?.split(",")[0]?.trim() || request.headers.get("x-real-ip")?.trim() || "unknown";
  return ip.slice(0, 64);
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
