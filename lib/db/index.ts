import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { neon } from "@neondatabase/serverless";
import { sql as drizzleSql } from "drizzle-orm";
import { drizzle as drizzleNeon } from "drizzle-orm/neon-http";
import {
  assertEnvironmentAllowsDatabase,
  assertIdentityMatches,
  declaredEnvironment,
  readEnvironmentIdentity,
} from "@/lib/db/environment-guard";
import { schema } from "@/db/schema";
import { getEnv } from "@/lib/env";
import { MIGRATION_FILES } from "@/lib/db/migrations";
import {
  DETAILING_BUSINESS_ID,
  DETAILING_PHONE_E164,
  DETAILING_PHONE_ID,
  DETAILING_SLUG,
  WORKS_BUSINESS_ID,
  WORKS_PHONE_E164,
  WORKS_PHONE_ID,
  WORKS_SLUG,
} from "@/lib/business/ids";

export type AppDb = ReturnType<typeof drizzleNeon<typeof schema>>;

type PgliteDb = {
  db: AppDb;
  exec: (sql: string) => Promise<unknown>;
};

let neonDb: AppDb | null = null;
let pgDb: AppDb | null = null;

function looksLikeNeonUrl(url: string) {
  return /neon\.tech/i.test(url);
}

function shouldUsePgDriver(env: ReturnType<typeof getEnv>) {
  if (env.DB_DRIVER === "pg") return true;
  if (env.DB_DRIVER === "neon") return false;
  return Boolean(env.DATABASE_URL && !looksLikeNeonUrl(env.DATABASE_URL));
}

type GlobalPglite = typeof globalThis & { __obpPglite?: PgliteDb; __obpPgliteInit?: Promise<PgliteDb> };

function pgliteDemoWorkspaceSql() {
  // Demo workspaces for local dev/tests only. Production migrations seed no
  // businesses; real installs create them in first-run setup.
  return [
    `INSERT INTO businesses (id, name, slug, created_at, updated_at) VALUES ('${DETAILING_BUSINESS_ID}', 'Demo Detailing', '${DETAILING_SLUG}', now(), now()), ('${WORKS_BUSINESS_ID}', 'Demo Works', '${WORKS_SLUG}', now(), now()) ON CONFLICT (id) DO NOTHING;`,
    `INSERT INTO business_phone_numbers (id, business_id, phone_e164, voice_enabled, sms_enabled, is_primary, created_at, updated_at) VALUES ('${DETAILING_PHONE_ID}', '${DETAILING_BUSINESS_ID}', '${DETAILING_PHONE_E164}', true, true, true, now(), now()), ('${WORKS_PHONE_ID}', '${WORKS_BUSINESS_ID}', '${WORKS_PHONE_E164}', true, true, true, now(), now()) ON CONFLICT (id) DO NOTHING;`,
  ].join("\n");
}

function pgliteDevAccessSql() {
  // Local/test identities only. Production memberships come from first-run
  // setup, invitations, and login claims.
  const users = [
    ["test:alex@example.test", "both"],
    ["test:sam@example.test", "both"],
    ["user-alex", "both"],
    ["user-sam", "both"],
    ["user-a", "detailing"],
    ["media-user", "detailing"],
  ] as const;
  const detailing = DETAILING_BUSINESS_ID;
  const works = WORKS_BUSINESS_ID;
  const memberships = users.flatMap(([userId, scope], index) => {
    const rows = [
      `INSERT INTO business_memberships (id, business_id, user_id, role, status, created_at, updated_at) VALUES ('10000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}', '${detailing}', '${userId}', 'owner', 'active', now(), now()) ON CONFLICT (business_id, user_id) DO NOTHING;`,
    ];
    if (scope === "both") {
      rows.push(
        `INSERT INTO business_memberships (id, business_id, user_id, role, status, created_at, updated_at) VALUES ('20000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}', '${works}', '${userId}', 'owner', 'active', now(), now()) ON CONFLICT (business_id, user_id) DO NOTHING;`,
      );
    }
    return rows;
  });
  const profiles = [
    ["user-alex", "+19025550111"],
    ["test:alex@example.test", "+19025550111"],
    ["user-sam", "+19025550222"],
    ["test:sam@example.test", "+19025550222"],
  ]
    .map(
      ([userId, phone]) =>
        `INSERT INTO operator_voice_profiles (user_id, callback_phone_e164, cellular_calling_enabled, created_at, updated_at) VALUES ('${userId}', '${phone}', true, now(), now()) ON CONFLICT (user_id) DO NOTHING;`,
    )
    .join("\n");
  const invites = [
    `INSERT INTO business_membership_invites (id, business_id, email, role, created_at) VALUES ('f6666666-6666-4666-8666-666666666671', '${detailing}', 'alex@example.com', 'owner', now()), ('f6666666-6666-4666-8666-666666666672', '${works}', 'alex@example.com', 'owner', now()), ('f6666666-6666-4666-8666-666666666673', '${detailing}', 'sam@example.com', 'admin', now()), ('f6666666-6666-4666-8666-666666666674', '${works}', 'sam@example.com', 'admin', now()), ('f6666666-6666-4666-8666-666666666675', '${works}', 'jordan@example.com', 'sales', now()) ON CONFLICT (business_id, email) DO NOTHING;`,
  ].join("\n");
  return `${memberships.join("\n")}\n${profiles}\n${invites}`;
}

function migrationSql() {
  const here = dirname(fileURLToPath(import.meta.url));
  return MIGRATION_FILES.map((file) => readFileSync(join(here, "../../db/migrations", file), "utf8")).join("\n");
}

export function resetDbCache() {
  neonDb = null;
  pgDb = null;
  identityCheck = null;
  delete (globalThis as GlobalPglite).__obpPglite;
  delete (globalThis as GlobalPglite).__obpPgliteInit;
}

let identityCheck: Promise<void> | null = null;

/**
 * Verify (never stamp) the database environment identity once per
 * process. A production-stamped database refuses development/test
 * processes here even when the URL arrived without any other signal.
 * Unstamped databases pass: scripts/migrate.ts stamps them, and the
 * pre-connection checks in assertEnvironmentAllowsDatabase remain the
 * first line of defense.
 */
function verifyDatabaseIdentity(db: AppDb): Promise<void> {
  const declared = declaredEnvironment();
  const query = async (text: string) => {
    const result = (await db.execute(drizzleSql.raw(text))) as unknown;
    if (Array.isArray(result)) return result as Array<Record<string, unknown>>;
    const rows = (result as { rows?: unknown })?.rows;
    return Array.isArray(rows) ? (rows as Array<Record<string, unknown>>) : [];
  };
  identityCheck = (async () => {
    const identity = await readEnvironmentIdentity(query);
    assertIdentityMatches(identity, declared);
  })().catch((error) => {
    identityCheck = null;
    throw error;
  });
  return identityCheck;
}

export function shouldUsePglite() {
  const env = getEnv();
  if (env.NODE_ENV === "production") return false;
  return env.DB_DRIVER === "pglite" || (env.NODE_ENV === "test" && !env.DATABASE_URL);
}

export async function getDb(): Promise<AppDb> {
  if (shouldUsePglite()) {
    return (await getPglite()).db;
  }
  const env = getEnv();
  if (!env.DATABASE_URL) {
    throw new Error("DATABASE_URL is required.");
  }
  // Pre-connection environment gate: a development or test process
  // pointed at production (local env file, inherited shell variable)
  // is refused here instead of silently reading/writing production.
  assertEnvironmentAllowsDatabase({ databaseUrl: env.DATABASE_URL, operation: "connect" });
  if (shouldUsePgDriver(env)) {
    if (!pgDb) {
      const { Pool } = await import("pg");
      const { drizzle: drizzlePg } = await import("drizzle-orm/node-postgres");
      const pool = new Pool({ connectionString: env.DATABASE_URL, max: 5 });
      // An idle pooled client killed by the server (failover, restart,
      // pg_terminate_backend) must not crash the whole process; the pool
      // replaces the client and the next query surfaces any real failure.
      pool.on("error", () => undefined);
      pgDb = drizzlePg({ client: pool, schema }) as unknown as AppDb;
    }
    if (!identityCheck) await verifyDatabaseIdentity(pgDb);
    else await identityCheck;
    return pgDb;
  }
  if (!neonDb) {
    const sql = neon(env.DATABASE_URL);
    neonDb = drizzleNeon({ client: sql, schema });
  }
  if (!identityCheck) await verifyDatabaseIdentity(neonDb);
  else await identityCheck;
  return neonDb;
}

export async function getPglite(): Promise<PgliteDb> {
  const g = globalThis as GlobalPglite;
  if (g.__obpPglite) return g.__obpPglite;
  if (!g.__obpPgliteInit) {
    g.__obpPgliteInit = initializePglite().catch((error) => { delete g.__obpPgliteInit; throw error; });
  }
  return g.__obpPgliteInit;
}

async function initializePglite(): Promise<PgliteDb> {
  const g = globalThis as GlobalPglite;
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const dataDir = process.env.PGLITE_DATA_DIR;
  const client = dataDir ? new PGlite(dataDir) : new PGlite();
  await client.exec(migrationSql());
  await client.exec(pgliteDemoWorkspaceSql());
  await client.exec(pgliteDevAccessSql());
  const db = drizzle({ client, schema }) as unknown as AppDb;
  g.__obpPglite = { db, exec: (sql) => client.exec(sql) };
  return g.__obpPglite;
}

export async function applyMigrations(dbSql?: { query: (sql: string) => Promise<unknown> }) {
  const sql = migrationSql();
  if (dbSql) {
    await dbSql.query(sql);
    return;
  }
  if (shouldUsePglite()) {
    await getPglite();
    return;
  }
  const env = getEnv();
  if (!env.DATABASE_URL) throw new Error("DATABASE_URL is required to migrate.");
  assertEnvironmentAllowsDatabase({ databaseUrl: env.DATABASE_URL, operation: "migrate" });
  if (shouldUsePgDriver(env)) {
    const { Pool } = await import("pg");
    const pool = new Pool({ connectionString: env.DATABASE_URL, max: 1 });
    try {
      const { migrationStatements } = await import("@/lib/db/migration-statements");
      const here = dirname(fileURLToPath(import.meta.url));
      for (const file of MIGRATION_FILES) {
        const source = readFileSync(join(here, "../../db/migrations", file), "utf8");
        for (const statement of migrationStatements(source)) {
          await pool.query(statement);
        }
      }
    } finally {
      await pool.end();
    }
    return;
  }
  const client = neon(env.DATABASE_URL);
  await client.query(sql);
}
