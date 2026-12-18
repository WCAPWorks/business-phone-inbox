/**
 * Fail-closed environment identity guard.
 *
 * Incident (2026-12-13): a migration rehearsal applied
 * 0012_platform.sql to production because the local .env.local pointed
 * at the production Neon branch and scripts/migrate.ts loaded it
 * silently. Module prevents recurrence in depth:
 *
 * 1. Declared environment (OBP_ENVIRONMENT) must be consistent with the
 *    database target BEFORE any connection is opened. Development and
 *    test processes refuse production targets based on independently
 *    checkable signals (NEON_BRANCH, remote host, test database name),
 *    never on NODE_ENV alone.
 * 2. The database itself carries an identity stamp
 *    (obp_environment_identity). A database stamped "production"
 *    refuses every non-production process even if its URL is copied
 *    into a dev/test shell without NEON_BRANCH.
 * 3. Production migrations from a workstation require explicit
 *    confirmation; hosted production (NODE_ENV=production, as set by
 *    the Railway image, Vercel, and Docker Compose) needs no extra step.
 * 4. Diagnostics only ever print redacted targets (host + database).
 *
 * Pure helpers here are unit-tested with synthetic URLs only. This
 * module never logs credentials.
 */

export type DeclaredEnvironment = "production" | "development" | "test" | string;

export type EnvironmentSource = Readonly<Record<string, string | undefined>>;

export function isProductionEnvironment(declared: string): boolean {
  return declared.trim().toLowerCase() === "production";
}

/**
 * Declared environment precedence: explicit OBP_ENVIRONMENT wins, then
 * test runners, then NODE_ENV. Anything else is "development".
 */
export function declaredEnvironment(env: EnvironmentSource = process.env): string {
  const explicit = env.OBP_ENVIRONMENT?.trim().toLowerCase();
  if (explicit) return explicit;
  // Hosted previews run with NODE_ENV=production too, so they must be
  // identified from the platform signal, never treated as production.
  // A preview therefore fails the remote/production-branch refusals
  // below unless an operator deliberately opts in for a dev database.
  if (env.VERCEL_ENV === "preview") return "preview";
  if (env.VERCEL_ENV === "development") return "development";
  if (env.VITEST || env.NODE_ENV === "test") return "test";
  if (env.NODE_ENV === "production") return "production";
  return "development";
}

export type DatabaseTarget = {
  host: string;
  database: string;
  isLocalHost: boolean;
  isNeonHost: boolean;
};

export function parseDatabaseTarget(url: string): DatabaseTarget {
  let host = "";
  let database = "";
  try {
    const parsed = new URL(url);
    host = parsed.hostname.toLowerCase();
    database = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
  } catch {
    host = "";
    database = "";
  }
  const isLocalHost =
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host.endsWith(".local") ||
    // Single-label hostnames (Docker Compose service names like "db")
    // cannot be public internet destinations.
    (host.length > 0 && !host.includes("."));
  return {
    host,
    database,
    isLocalHost,
    isNeonHost: host.endsWith(".neon.tech"),
  };
}

/** Redacted target for banners/logs. Never includes user or password. */
export function redactedTarget(url: string | undefined): string {
  if (!url) return "(no DATABASE_URL set)";
  const target = parseDatabaseTarget(url);
  if (!target.host) return "(unparseable DATABASE_URL; value hidden)";
  return `${target.host}/${target.database || "(default db)"}`;
}

export function environmentRefusal(reason: string): Error {
  return new Error(`ENVIRONMENT_REFUSED: ${reason}`);
}

export type EnvironmentGuardOptions = {
  declared?: string;
  databaseUrl?: string | undefined;
  env?: EnvironmentSource;
  /** "migrate" | "connect" | "apply" — same rules; label for messages. */
  operation?: string;
};

/**
 * Pre-connection checks. Throws before any socket is opened when the
 * declared environment must not touch this database. Production
 * declared environments always pass here; production *migration*
 * authorization is checked separately (see below).
 */
export function assertEnvironmentAllowsDatabase(options: EnvironmentGuardOptions = {}): void {
  const env = options.env ?? process.env;
  const declared = options.declared ?? declaredEnvironment(env);
  const url = options.databaseUrl ?? (env.DATABASE_URL_UNPOOLED || env.DATABASE_URL);
  if (!url) return; // Missing-URL errors stay with the caller.
  const target = parseDatabaseTarget(url);
  const operation = options.operation ?? "connect";

  if (isProductionEnvironment(declared)) return;

  if (declared === "test") {
    if (target.isLocalHost) return;
    if (env.OBP_ALLOW_REMOTE_TEST_DATABASE === "1" && /(^|[-_])test($|[-_])/i.test(target.database)) {
      return;
    }
    throw environmentRefusal(
      `test environment refused to use remote database ${redactedTarget(url)} for ${operation}. ` +
        "Tests must use the isolated in-process database or a database whose name marks it as a test database " +
        "together with OBP_ALLOW_REMOTE_TEST_DATABASE=1. Unset DATABASE_URL or point it at a test database.",
    );
  }

  // development or any custom label
  if (env.NEON_BRANCH?.trim().toLowerCase() === "production") {
    throw environmentRefusal(
      `declared environment "${declared}" refused to use the production Neon branch for ${operation} (${redactedTarget(url)}). ` +
        "Point DATABASE_URL at a development branch/database, or set OBP_ENVIRONMENT=production with explicit production authorization.",
    );
  }
  if (target.isLocalHost) return;
  if (env.OBP_ALLOW_REMOTE_DEV_DATABASE === "1") return;
  throw environmentRefusal(
    `declared environment "${declared}" refused remote database ${redactedTarget(url)} for ${operation}. ` +
      "Development must use a local database or an explicitly approved remote development database " +
      "(OBP_ALLOW_REMOTE_DEV_DATABASE=1). Production targets require OBP_ENVIRONMENT=production.",
  );
}

/**
 * Production migrations run unattended on hosted platforms
 * (NODE_ENV=production in the container image, Vercel, Compose).
 * From a workstation (NODE_ENV unset/development) the operator must
 * explicitly confirm the production target.
 */
export function productionMigrationAuthorized(
  env: EnvironmentSource = process.env,
  argv: readonly string[] = process.argv.slice(2),
): boolean {
  if (env.NODE_ENV === "production") return true;
  if (env.OBP_CONFIRM_PRODUCTION_MIGRATION === "1") return true;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--confirm-environment" && argv[i + 1]?.toLowerCase() === "production") return true;
  }
  return false;
}

export function assertProductionMigrationAuthorized(
  declared: string,
  databaseUrl: string | undefined,
  env: EnvironmentSource = process.env,
  argv: readonly string[] = process.argv.slice(2),
): void {
  if (!isProductionEnvironment(declared)) return;
  if (productionMigrationAuthorized(env, argv)) return;
  throw environmentRefusal(
    `production migration to ${redactedTarget(databaseUrl)} requires explicit authorization: ` +
      "run on the production host (NODE_ENV=production) or pass --confirm-environment production " +
      "(equivalently OBP_CONFIRM_PRODUCTION_MIGRATION=1).",
  );
}

export const ENVIRONMENT_IDENTITY_DDL = `CREATE TABLE IF NOT EXISTS obp_environment_identity (
  id integer PRIMARY KEY CHECK (id = 1),
  environment text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
)`;

export type IdentityQuery = (
  text: string,
  params?: unknown[],
) => Promise<Array<Record<string, unknown>>>;

function isMissingIdentityTable(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "42P01") return true; // undefined_table (Postgres/PGlite)
  const message = error instanceof Error ? error.message : String(error);
  // Neon HTTP surfaces the same condition as a message, without a code.
  return /obp_environment_identity/.test(message) && /does not exist/i.test(message);
}

/**
 * Returns the stamped environment, or null only when the identity
 * table provably does not exist yet (unstamped database). Every
 * other error — connection failure, permission denied, timeout —
 * throws, so identity verification fails closed instead of silently
 * treating an unreachable or mis-permissioned database as unstamped.
 */
export async function readEnvironmentIdentity(query: IdentityQuery): Promise<string | null> {
  try {
    const rows = await query("SELECT environment FROM obp_environment_identity WHERE id = 1");
    const value = rows[0]?.environment;
    return typeof value === "string" && value.trim() ? value.trim().toLowerCase() : null;
  } catch (error) {
    if (isMissingIdentityTable(error)) return null;
    throw error;
  }
}

export function assertIdentityMatches(identity: string | null, declared: string): void {
  if (!identity || identity === declared) return;
  throw environmentRefusal(
    `database is stamped as environment "${identity}" but this process declared "${declared}". ` +
      "Refusing before any mutation. If this database was mis-stamped, fix the stamp deliberately; " +
      "never point a development or test process at a production-stamped database.",
  );
}

/**
 * Stamp a fresh database with the declared environment, or verify an
 * existing stamp. Callers invoke this inside their migration lock so
 * concurrent migrators cannot race the first stamp.
 */
export async function verifyOrStampEnvironmentIdentity(
  query: IdentityQuery,
  declared: string,
): Promise<string> {
  await query(ENVIRONMENT_IDENTITY_DDL);
  const existing = await readEnvironmentIdentity(query);
  assertIdentityMatches(existing, declared);
  if (existing) return existing;
  await query("INSERT INTO obp_environment_identity (id, environment) VALUES (1, $1) ON CONFLICT (id) DO NOTHING", [
    declared,
  ]);
  const stamped = await readEnvironmentIdentity(query);
  assertIdentityMatches(stamped, declared);
  return stamped ?? declared;
}

export function environmentBanner(declared: string, databaseUrl: string | undefined, identity?: string | null): string {
  const identityText = identity ? `database identity: ${identity} (verified)` : "database identity: not stamped yet";
  return `Environment: ${declared} | Database: ${redactedTarget(databaseUrl)} | ${identityText}`;
}
