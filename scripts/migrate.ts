import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";

// Plain-Node installs keep settings in .env.local/.env next to this script.
// Load them (without overriding real environment variables) so
// `npm run db:migrate` works without manual shell sourcing.
/** Keys whose values came from a local env file rather than the shell/host. */
const FILE_PROVIDED_KEYS = new Set<string>();

function loadLocalEnvFiles() {
  for (const name of [".env.local", ".env"]) {
    const path = new URL(`../${name}`, import.meta.url);
    if (!existsSync(path)) continue;
    for (const line of readFileSync(path, "utf8").split("\n")) {
      const m = line.trim().match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
      if (!m || process.env[m[1]] !== undefined) continue;
      process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
      FILE_PROVIDED_KEYS.add(m[1]);
    }
  }
}
loadLocalEnvFiles();
import { neon } from "@neondatabase/serverless";
import { MIGRATION_FILES } from "../lib/db/migrations";
import { migrationStatements } from "../lib/db/migration-statements";
import {
  acquireMigrationLock,
  heartbeatMigrationLock,
  migrationLockOwner,
  releaseMigrationLock,
  type MigrationLockQuery,
} from "../lib/db/migration-lock";
import {
  assertEnvironmentAllowsDatabase,
  assertProductionMigrationAuthorized,
  declaredEnvironment,
  environmentBanner,
  redactedTarget,
  verifyOrStampEnvironmentIdentity,
} from "../lib/db/environment-guard";

/**
 * Tracked migration runner.
 *
 * Applied files are recorded in obp_schema_migrations with a SHA-256
 * checksum of the file contents:
 * - already applied with the same checksum -> skipped (safe to re-run,
 *   safe to chain into container start commands);
 * - applied with a DIFFERENT checksum -> hard error (the file changed
 *   after being applied; investigate instead of silently diverging);
 * - not applied -> applied inside one transaction together with its
 *   tracking row, so a failure leaves no partial state and no row.
 *
 * Existing databases that predate tracking: record the files they already
 * have WITHOUT executing them, then let this run apply the rest:
 *   npm run db:migrate -- --baseline-through <last-applied-file.sql>
 * Only baseline through a file the database genuinely already applied;
 * files after it are applied normally in the same run, in one transaction
 * each. Never baseline through the newest file unless the database really
 * is at that state, later files would be silently skipped.
 */
const TRACKING_DDL =
  "CREATE TABLE IF NOT EXISTS obp_schema_migrations (filename text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())";

type MigrationFile = { filename: string; checksum: string; statements: string[] };

function loadFiles(names: readonly string[]): MigrationFile[] {
  return names.map((filename) => {
    const source = readFileSync(new URL(`../db/migrations/${filename}`, import.meta.url), "utf8");
    return {
      filename,
      checksum: createHash("sha256").update(source).digest("hex"),
      statements: migrationStatements(source),
    };
  });
}

function parseArgs() {
  const args = process.argv.slice(2);
  let only: string | null = null;
  let baselineThrough: string | null = null;
  let confirmEnvironment: string | null = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--only" && args[i + 1]) {
      only = args[++i];
    } else if (args[i] === "--baseline-through" && args[i + 1]) {
      baselineThrough = args[++i];
    } else if (args[i] === "--confirm-environment" && args[i + 1]) {
      confirmEnvironment = args[++i];
    } else if (args[i] === "--baseline") {
      throw new Error(
        "--baseline now requires --baseline-through <last-applied-file.sql> so newer migrations still apply.",
      );
    } else {
      throw new Error(
        "Usage: npm run db:migrate -- [--only <file.sql>] [--baseline-through <file.sql>] [--confirm-environment production]",
      );
    }
  }
  if (only && !MIGRATION_FILES.includes(only as (typeof MIGRATION_FILES)[number])) {
    throw new Error(`Unknown migration: ${only}`);
  }
  if (baselineThrough && !MIGRATION_FILES.includes(baselineThrough as (typeof MIGRATION_FILES)[number])) {
    throw new Error(`Unknown migration: ${baselineThrough}`);
  }
  if (only && baselineThrough) {
    throw new Error("--only and --baseline-through cannot be combined.");
  }
  if (confirmEnvironment && confirmEnvironment.toLowerCase() !== declaredEnvironment()) {
    throw new Error(
      `--confirm-environment ${confirmEnvironment} does not match the declared environment (${declaredEnvironment()}). Refusing.`,
    );
  }
  return { only, baselineThrough };
}

type Action = "skip" | "baseline" | "apply";

function planFor(file: MigrationFile, index: number, baselineIndex: number, applied: Map<string, string>): Action {
  const existing = applied.get(file.filename);
  if (existing) {
    if (existing === file.checksum) return "skip";
    throw new Error(
      `Migration ${file.filename} was already applied with different contents (checksum mismatch). ` +
        "Do not edit applied migrations. Restore the original file or write a new migration.",
    );
  }
  return index <= baselineIndex ? "baseline" : "apply";
}

async function runPg(url: string, files: MigrationFile[], baselineThrough: string | null, declared: string) {
  const { Pool } = await import("pg");
  const pool = new Pool({ connectionString: url, max: 1 });
  try {
    const client = await pool.connect();
    try {
      // Serialize concurrent migrators (e.g. two replicas redeploying at
      // once): the loser waits here, then sees every file already applied
      // and exits clean instead of racing CREATE TABLE statements.
      await client.query("SELECT pg_advisory_lock(7281917)");
      // Environment identity is verified/stamped before the tracker
      // table is touched, so a mis-pointed process mutates nothing.
      const identityQuery = async (text: string, params?: unknown[]) => {
        const result = await client.query(text, params as never[]);
        return result.rows as Array<Record<string, unknown>>;
      };
      const identity = await verifyOrStampEnvironmentIdentity(identityQuery, declared);
      console.log(environmentBanner(declared, url, identity));
      let applied: Map<string, string>;
      let baselineIndex: number;
      try {
        await client.query(TRACKING_DDL);
        const rows = (
          await client.query<{ filename: string; checksum: string }>(
            "SELECT filename, checksum FROM obp_schema_migrations",
          )
        ).rows;
        applied = new Map(rows.map((r) => [r.filename, r.checksum]));
        baselineIndex = baselineThrough ? files.findIndex((f) => f.filename === baselineThrough) : -1;
      } catch (error) {
        await client.query("SELECT pg_advisory_unlock(7281917)").catch(() => undefined);
        throw error;
      }
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        const action = planFor(file, i, baselineIndex, applied);
        if (action === "skip") {
          console.log(`Already applied, skipping: ${file.filename}`);
          continue;
        }
        if (action === "baseline") {
          await client.query(
            "INSERT INTO obp_schema_migrations(filename, checksum) VALUES($1,$2) ON CONFLICT (filename) DO NOTHING",
            [file.filename, file.checksum],
          );
          console.log(`Baseline recorded (not executed): ${file.filename}`);
          continue;
        }
        await client.query("BEGIN");
        try {
          for (const statement of file.statements) {
            await client.query(statement);
          }
          await client.query(
            "INSERT INTO obp_schema_migrations(filename, checksum) VALUES($1,$2)",
            [file.filename, file.checksum],
          );
          await client.query("COMMIT");
        } catch (error) {
          await client.query("ROLLBACK").catch(() => undefined);
          throw error;
        }
        console.log(`Applied: ${file.filename} (${file.statements.length} statements)`);
      }
    } finally {
      await client.query("SELECT pg_advisory_unlock(7281917)").catch(() => undefined);
      client.release();
    }
  } finally {
    await pool.end();
  }
}

// The Neon HTTP driver is stateless, so it cannot hold a session advisory
// lock. Instead it serializes migrators with a database lock row
// (lib/db/migration-lock.ts): one owner at a time, heartbeat between files,
// automatic expiry if a migrator dies. The pg driver path above uses a
// session advisory lock instead. Both prevent concurrent migration runs.
async function runNeon(url: string, files: MigrationFile[], baselineThrough: string | null, declared: string) {
  const client = neon(url);
  const query = (async (text: string, params?: unknown[]) => {
    const rows = await (client.query as (queryText: string, queryParams?: unknown[]) => Promise<unknown>)(
      text,
      params,
    );
    return rows as Array<Record<string, unknown>>;
  }) as MigrationLockQuery;
  const owner = migrationLockOwner();
  await acquireMigrationLock(query, owner);
  try {
    await runNeonLocked(client, query, files, baselineThrough, owner, declared, url);
  } finally {
    await releaseMigrationLock(query, owner);
  }
}

async function runNeonLocked(
  client: ReturnType<typeof neon<false, false>>,
  query: MigrationLockQuery,
  files: MigrationFile[],
  baselineThrough: string | null,
  owner: string,
  declared: string,
  url: string,
) {
  // Identity first: a mis-pointed process must not even create the
  // tracker table on the wrong database.
  const identity = await verifyOrStampEnvironmentIdentity(query, declared);
  console.log(environmentBanner(declared, url, identity));
  await client.query(TRACKING_DDL);
  const rows = (await client.query("SELECT filename, checksum FROM obp_schema_migrations")) as Array<{
    filename: string;
    checksum: string;
  }>;
  const applied = new Map(rows.map((r) => [r.filename, r.checksum]));
  const baselineIndex = baselineThrough ? files.findIndex((f) => f.filename === baselineThrough) : -1;
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    if (!(await heartbeatMigrationLock(query, owner))) {
      throw new Error("Migration lock lost (expired or taken over). Aborting before applying more migrations; re-run to resume safely.");
    }
    const action = planFor(file, i, baselineIndex, applied);
    if (action === "skip") {
      console.log(`Already applied, skipping: ${file.filename}`);
      continue;
    }
    if (action === "baseline") {
      await client.query(
        "INSERT INTO obp_schema_migrations(filename, checksum) VALUES($1,$2) ON CONFLICT (filename) DO NOTHING",
        [file.filename, file.checksum],
      );
      console.log(`Baseline recorded (not executed): ${file.filename}`);
      continue;
    }
    // One transaction per file: lock timeout + statements + tracking row.
    await client.transaction([
      client.query("SET LOCAL lock_timeout = '5s'"),
      ...file.statements.map((statement) => client.query(statement)),
      client.query("INSERT INTO obp_schema_migrations(filename, checksum) VALUES($1,$2)", [
        file.filename,
        file.checksum,
      ]),
    ]);
    console.log(`Applied: ${file.filename} (${file.statements.length} statements)`);
  }
}

async function main() {
  const url = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required.");
  const { only, baselineThrough } = parseArgs();
  const files = loadFiles(only ? [only] : MIGRATION_FILES);

  // Fail-closed environment gate, before any connection is opened.
  // This is the control that prevents a rehearsal from migrating the
  // wrong database when a local env file or inherited shell variable
  // points at production (2026-12-13 incident).
  const declared = declaredEnvironment();
  assertEnvironmentAllowsDatabase({ declared, databaseUrl: url, operation: "migrate" });
  assertProductionMigrationAuthorized(declared, url);
  const urlKey = process.env.DATABASE_URL_UNPOOLED ? "DATABASE_URL_UNPOOLED" : "DATABASE_URL";
  console.log(environmentBanner(declared, url));
  console.log(
    `Database target: ${redactedTarget(url)} (value source: ${FILE_PROVIDED_KEYS.has(urlKey) ? "local env file" : "process environment"})`,
  );

  const forcePg = process.env.OBP_DB_DRIVER === "pg" || process.env.DB_DRIVER === "pg";
  const looksNeon = /neon\.tech/i.test(url);
  if (!looksNeon || forcePg) {
    await runPg(url, files, baselineThrough, declared);
  } else {
    await runNeon(url, files, baselineThrough, declared);
  }
  console.log("Database migrations up to date.");
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
