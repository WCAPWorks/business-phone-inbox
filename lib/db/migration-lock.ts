/**
 * Cross-process migration lock for drivers that cannot hold a session
 * advisory lock (Neon HTTP is stateless per request). A singleton row with
 * an owner token and expiry serializes migrators on any Postgres: only the
 * owner (or an expired lock) can take it, the owner heartbeats between
 * migration files, and a crashed migrator's lock expires on its own.
 */

export type MigrationLockQuery = (
  text: string,
  params?: unknown[],
) => Promise<Array<Record<string, unknown>>>;

export const MIGRATION_LOCK_TTL_MS = 10 * 60_000;
export const MIGRATION_LOCK_WAIT_MS = 15 * 60_000;

const LOCK_DDL = `CREATE TABLE IF NOT EXISTS obp_migration_lock (
  id integer PRIMARY KEY CHECK (id = 1),
  owner text NOT NULL,
  expires_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
)`;

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function createLockTable(query: MigrationLockQuery) {
  // Concurrent CREATE TABLE IF NOT EXISTS can still race on the catalog;
  // retrying a few times makes first-boot contention converge.
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      await query(LOCK_DDL);
      return;
    } catch (error) {
      lastError = error;
      await sleep(500);
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Could not create migration lock table.");
}

export type MigrationLockOptions = {
  ttlMs?: number;
  waitMs?: number;
  pollMs?: number;
};

export async function acquireMigrationLock(
  query: MigrationLockQuery,
  owner: string,
  options: MigrationLockOptions = {},
): Promise<void> {
  const ttlMs = options.ttlMs ?? MIGRATION_LOCK_TTL_MS;
  const waitMs = options.waitMs ?? MIGRATION_LOCK_WAIT_MS;
  const pollMs = options.pollMs ?? 2_000;
  await createLockTable(query);
  const deadline = Date.now() + waitMs;
  for (;;) {
    const rows = await query(
      `INSERT INTO obp_migration_lock(id, owner, expires_at, updated_at)
       VALUES(1, $1, now() + ($2::int * interval '1 millisecond'), now())
       ON CONFLICT (id) DO UPDATE
         SET owner = EXCLUDED.owner, expires_at = EXCLUDED.expires_at, updated_at = now()
       WHERE obp_migration_lock.owner = $1 OR obp_migration_lock.expires_at <= now()
       RETURNING owner`,
      [owner, ttlMs],
    );
    if (rows.length > 0) return;
    if (Date.now() >= deadline) {
      throw new Error(
        "Timed out waiting for another migration process to finish. If none is running, wait for the stale lock to expire (10 minutes) and retry.",
      );
    }
    console.log("Waiting for another migration process to finish...");
    await sleep(pollMs);
  }
}

/** Extends the lock. Returns false when this owner no longer holds it. */
export async function heartbeatMigrationLock(
  query: MigrationLockQuery,
  owner: string,
  ttlMs: number = MIGRATION_LOCK_TTL_MS,
): Promise<boolean> {
  const rows = await query(
    `UPDATE obp_migration_lock
     SET expires_at = now() + ($2::int * interval '1 millisecond'), updated_at = now()
     WHERE id = 1 AND owner = $1
     RETURNING owner`,
    [owner, ttlMs],
  );
  return rows.length > 0;
}

export async function releaseMigrationLock(query: MigrationLockQuery, owner: string): Promise<void> {
  await query("DELETE FROM obp_migration_lock WHERE id = 1 AND owner = $1", [owner]).catch(() => undefined);
}

export function migrationLockOwner(): string {
  return `migrate:${process.pid}:${Date.now()}:${Math.floor(Math.random() * 1e9)}`;
}
