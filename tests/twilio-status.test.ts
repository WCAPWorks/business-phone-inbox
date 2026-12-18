import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db/client", () => ({ q: vi.fn() }));
vi.mock("@/lib/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/env")>();
  return { ...actual, getEnv: () => ({ ...(actual.getEnv() as object), TWILIO_ACCOUNT_SID: "", TWILIO_AUTH_TOKEN: "", TWILIO_API_KEY_SID: "", TWILIO_API_KEY_SECRET: "" }) };
});
vi.mock("@/lib/business/settings", () => ({
  getWorkspaceSettings: vi.fn(async () => ({ voiceMode: "external_receptionist" })),
  listBusinessPhones: vi.fn(async () => []),
}));

import { getTwilioStatus } from "@/lib/twilio/connection";

describe("twilio connection checklist", () => {
  it("reports missing credentials and number as todos without any provider call", async () => {
    const status = await getTwilioStatus("biz-1");
    expect(status.credentialsConfigured).toBe(false);
    expect(status.numbers).toEqual([]);
    const byKey = Object.fromEntries(status.steps.map((s) => [s.key, s.state]));
    expect(byKey.credentials).toBe("todo");
    expect(byKey.number).toBe("todo");
    expect(byKey["messaging-webhook"]).toBe("info");
    for (const step of status.steps) expect(step.detail).not.toMatch(/\bSID\b.*(failed|invalid)/i);
  });
});
