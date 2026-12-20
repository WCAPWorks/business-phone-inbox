/**
 * Background worker: processes due scheduled messages.
 * Run alongside the web app (`npm run worker`), or skip it and call
 * POST /api/cron/tick from your hosting platform's scheduler instead.
 * No queue service required: claiming is a conditional UPDATE in Postgres.
 *
 * `--once` processes due jobs a single time and exits (for hosts with
 * cron schedules, e.g. Railway cron jobs every minute). Exit code is
 * non-zero when the tick itself fails, so schedulers surface failures.
 */
import { processDueScheduledMessages, recordWorkerHeartbeat } from "../lib/jobs/scheduled";
import {
  assertEnvironmentAllowsDatabase,
  declaredEnvironment,
  environmentBanner,
} from "../lib/db/environment-guard";

const INTERVAL_MS = Number(process.env.WORKER_INTERVAL_MS || "30000");

let stopping = false;

async function tick() {
  if (stopping) return;
  try {
    const result = await processDueScheduledMessages(25);
    await recordWorkerHeartbeat({ workerName: "scheduled-worker", processed: result.processed });
    if (result.processed > 0) {
      console.log(`[worker] processed=${result.processed} sent=${result.sent} failed=${result.failed}`);
    }
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    await recordWorkerHeartbeat({ workerName: "scheduled-worker", processed: 0, error: msg });
    console.error("[worker] tick failed:", msg);
  }
}

async function main() {
  // Fail-closed environment gate before any scheduled message can send:
  // a worker pointed at the wrong database (for example by a local env
  // file during rehearsal) is refused instead of processing that
  // database's jobs.
  const declared = declaredEnvironment();
  assertEnvironmentAllowsDatabase({ declared, operation: "worker" });
  console.log(`[worker] ${environmentBanner(declared, process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL)}`);
  if (process.argv.includes("--once")) {
    const result = await processDueScheduledMessages(25);
    await recordWorkerHeartbeat({ workerName: "scheduled-worker", processed: result.processed });
    console.log(`[worker] once processed=${result.processed} sent=${result.sent} failed=${result.failed}`);
    return;
  }
  console.log(`[worker] scheduled-message worker started (every ${INTERVAL_MS}ms)`);
  await tick();
  const timer = setInterval(() => {
    void tick();
  }, INTERVAL_MS);
  const stop = () => {
    stopping = true;
    clearInterval(timer);
    console.log("[worker] stopped");
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

main().catch((error) => {
  console.error("[worker] fatal:", error instanceof Error ? error.message : error);
  process.exit(1);
});
