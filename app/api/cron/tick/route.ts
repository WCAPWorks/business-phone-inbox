import { z } from "zod";
import { isValidCronSecret, processDueScheduledMessages, recordWorkerHeartbeat } from "@/lib/jobs/scheduled";
import { noStoreJson } from "@/lib/security/origin";

export const dynamic = "force-dynamic";

/**
 * Background tick for scheduled messages. Callers: the bundled worker
 * (scripts/worker.ts), Vercel Cron (GET, see vercel.json — it sends
 * `Authorization: Bearer $CRON_SECRET` automatically), or an external
 * scheduler (POST). Authentication is a shared secret (OBP_CRON_SECRET /
 * CRON_SECRET) presented as a Bearer token or x-cron-secret header.
 * Disabled (401 with no valid secret; the processor itself fails closed
 * when unconfigured).
 */
async function handleTick(request: Request) {
  const auth = request.headers.get("authorization") ?? "";
  const presented = auth.toLowerCase().startsWith("bearer ")
    ? auth.slice(7).trim()
    : request.headers.get("x-cron-secret");
  if (!isValidCronSecret(presented)) {
    return noStoreJson({ error: "Unauthorized.", code: "UNAUTHORIZED" }, 401);
  }
  let limit = 25;
  try {
    const json = await request.json().catch(() => null);
    const parsed = z.object({ limit: z.number().int().min(1).max(100).optional() }).safeParse(json ?? {});
    if (parsed.success && parsed.data.limit) limit = parsed.data.limit;
  } catch {
    // Empty body is fine.
  }
  const result = await processDueScheduledMessages(limit);
  await recordWorkerHeartbeat({ workerName: "cron-tick", processed: result.processed });
  return noStoreJson({ ok: true, ...result });
}

export async function POST(request: Request) {
  return handleTick(request);
}

export async function GET(request: Request) {
  return handleTick(request);
}
