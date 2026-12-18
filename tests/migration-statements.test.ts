import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { contacts, conversations } from "@/db/schema";
import { DETAILING_BUSINESS_ID } from "@/lib/business/ids";
import { migrationStatements } from "@/lib/db/migration-statements";
import { getDb, getPglite } from "@/lib/db";

describe("efficiency migration runner", () => {
  it("retains legacy comments containing semicolons", () => {
    expect(migrationStatements("-- existing tables; unchanged\nSELECT 1; SELECT 2;")).toEqual(["SELECT 1", "SELECT 2"]);
  });
  it("executes function bodies intact and remains repeatable", async () => {
    const statements = migrationStatements(readFileSync("db/migrations/0010_efficiency.sql", "utf8"));
    expect(statements.filter((statement) => statement.includes("CREATE OR REPLACE FUNCTION"))).toHaveLength(2);
    const db = await getPglite();
    for (const statement of statements) await db.exec(statement);
    for (const statement of statements) await db.exec(statement);
  });

  it("0016 backfills contacts from existing conversations idempotently", async () => {
    const db = await getDb();
    const phone = "+19025550198";
    const now = new Date();
    await db.insert(conversations).values({
      id: crypto.randomUUID(),
      businessId: DETAILING_BUSINESS_ID,
      remotePhoneE164: phone,
      displayName: "Backfill Person",
      createdAt: now,
      updatedAt: now,
    }).onConflictDoNothing();
    await db.insert(contacts).values({
      id: crypto.randomUUID(),
      businessId: DETAILING_BUSINESS_ID,
      phoneE164: "+19025550197",
      displayName: "Explicit Person",
      createdAt: now,
      updatedAt: now,
    }).onConflictDoNothing();
    await db.insert(conversations).values({
      id: crypto.randomUUID(),
      businessId: DETAILING_BUSINESS_ID,
      remotePhoneE164: "+19025550197",
      displayName: "Conversation Name",
      createdAt: now,
      updatedAt: now,
    }).onConflictDoNothing();

    const statements = migrationStatements(readFileSync("db/migrations/0016_contacts_from_conversations.sql", "utf8"));
    const pglite = await getPglite();
    for (const statement of statements) await pglite.exec(statement);
    for (const statement of statements) await pglite.exec(statement);

    const backfilled = await db.select().from(contacts).where(eq(contacts.phoneE164, phone));
    expect(backfilled).toHaveLength(1);
    expect(backfilled[0]?.businessId).toBe(DETAILING_BUSINESS_ID);
    expect(backfilled[0]?.displayName).toBe("Backfill Person");

    const explicit = await db.select().from(contacts).where(eq(contacts.phoneE164, "+19025550197"));
    expect(explicit).toHaveLength(1);
    expect(explicit[0]?.displayName).toBe("Explicit Person");
  });
});
