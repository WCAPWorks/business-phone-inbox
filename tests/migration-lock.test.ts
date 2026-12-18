import { sql } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { getDb } from "@/lib/db";
import {
  acquireMigrationLock,
  heartbeatMigrationLock,
  releaseMigrationLock,
  type MigrationLockQuery,
} from "@/lib/db/migration-lock";

// Test adapter over the in-memory PGlite DB. Production uses the Neon HTTP
// client; the lock SQL itself is identical and portable Postgres.
const query: MigrationLockQuery = async (text, params = []) => {
  let final = text;
  (params ?? []).forEach((value, index) => {
    const literal = typeof value === "number" ? String(value) : `'${String(value).replace(/'/g, "''")}'`;
    final = final.split(`$${index + 1}`).join(literal);
  });
  const db = await getDb();
  const raw = (await db.execute(sql.raw(final))) as unknown as { rows?: unknown[] };
  return (raw.rows ?? raw) as Array<Record<string, unknown>>;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

afterEach(async () => {
  await query("DELETE FROM obp_migration_lock").catch(() => undefined);
});

describe("migration lock row", () => {
  it("serializes owners, heartbeats, and releases", async () => {
    await acquireMigrationLock(query, "owner-a", { ttlMs: 60_000, waitMs: 1_000, pollMs: 25 });

    await expect(
      acquireMigrationLock(query, "owner-b", { ttlMs: 60_000, waitMs: 250, pollMs: 25 }),
    ).rejects.toThrow(/Timed out waiting/);
    expect(await heartbeatMigrationLock(query, "owner-b", 60_000)).toBe(false);
    expect(await heartbeatMigrationLock(query, "owner-a", 60_000)).toBe(true);

    await releaseMigrationLock(query, "owner-a");
    await acquireMigrationLock(query, "owner-b", { ttlMs: 60_000, waitMs: 1_000, pollMs: 25 });
    await releaseMigrationLock(query, "owner-b");
  });

  it("lets another migrator take over only after expiry", async () => {
    await acquireMigrationLock(query, "owner-a", { ttlMs: 80, waitMs: 1_000, pollMs: 25 });
    await sleep(160);
    await acquireMigrationLock(query, "owner-b", { ttlMs: 60_000, waitMs: 2_000, pollMs: 25 });
    expect(await heartbeatMigrationLock(query, "owner-a", 60_000)).toBe(false);
    await releaseMigrationLock(query, "owner-b");
  });
});
