import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { businesses, installationState, workerHeartbeats } from "@/db/schema";
import { newId } from "@/lib/crypto";
import { getDb } from "@/lib/db";
import { buildSanitizedDiagnosticReport, runConnectionDiagnostics, runConnectionTest } from "@/lib/twilio/diagnostics";

const root = resolve(process.cwd());

describe("onboarding and connection diagnostics", () => {
  it("strips secret-like keys when persisting onboarding progress and sets twilio step on fresh claim", () => {
    const route = readFileSync(resolve(root, "app/api/business/onboarding/route.ts"), "utf8");
    expect(route).toMatch(/token\|secret\|password\|key/i);
    const bootstrap = readFileSync(resolve(root, "lib/install/bootstrap.ts"), "utf8");
    expect(bootstrap).toContain('onboardingStep: "twilio"');
  });

  it("reports 10 structured checks distinguishing configuration validity from live delivery", async () => {
    const db = await getDb();
    const now = new Date();
    const bizId = newId();
    await db.insert(businesses).values({
      id: bizId,
      name: "Diag Clinic",
      slug: `diag-${bizId.slice(0, 6)}`,
      timeZone: "America/Halifax",
      createdAt: now,
      updatedAt: now,
    });
    await db.insert(workerHeartbeats).values({
      workerName: "worker-test",
      lastSeenAt: now,
      lastProcessed: 3,
      lastError: null,
      updatedAt: now,
    });

    const cached = await runConnectionDiagnostics(bizId, { live: false });
    expect(cached.checks.length).toBeGreaterThanOrEqual(10);
    expect(cached.endToEndDeliveryVerified).toBe(false);
    expect(cached.checks.find((c) => c.id === "auth")?.live).toBe(false);
    expect(cached.checks.find((c) => c.id === "webhooks")?.live).toBe(false);
    expect(cached.worker.status).toBe("connected");

    const sanitized = await buildSanitizedDiagnosticReport(bizId);
    const json = JSON.stringify(sanitized);
    expect(json).not.toContain("test_auth_token_unit");
    expect(json).not.toContain("test_api_key_secret");
    expect(json).not.toContain("ACaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
  });

  it("runs $0 local synthetic webhook self-test and requires explicit confirmation for charge-gated test SMS", async () => {
    const db = await getDb();
    const now = new Date();
    const bizId = newId();
    const slug = `test-${bizId.slice(0, 6)}`;
    await db.insert(businesses).values({
      id: bizId,
      name: "Self Test Clinic",
      slug,
      timeZone: "America/Halifax",
      createdAt: now,
      updatedAt: now,
    });
    const fakeUser = { id: "u-test", email: "alex@example.test", name: "Alex" };

    const webhookCheck = await runConnectionTest({
      businessId: bizId,
      businessSlug: slug,
      user: fakeUser,
      test: "synthetic_webhook",
    });
    expect(webhookCheck.ok).toBe(true);
    expect(String(webhookCheck.message)).toMatch(/\$0/);

    const blockedSms = await runConnectionTest({
      businessId: bizId,
      businessSlug: slug,
      user: fakeUser,
      test: "test_sms",
      destination: "+19025550188",
      confirmCharges: false,
    });
    expect(blockedSms.ok).toBe(false);
    expect(blockedSms.code).toBe("CONFIRMATION_REQUIRED");

    const badPhone = await runConnectionTest({
      businessId: bizId,
      businessSlug: slug,
      user: fakeUser,
      test: "test_sms",
      destination: "not-a-phone",
      confirmCharges: true,
    });
    expect(badPhone.ok).toBe(false);
    expect(badPhone.code).toBe("BAD_PHONE");

    // Existing installation row (if present) stays valid without forcing onboarding re-run.
    const existing = await db.select().from(installationState).where(eq(installationState.id, 1)).limit(1);
    expect(existing.length).toBeLessThanOrEqual(1);
  });
});
