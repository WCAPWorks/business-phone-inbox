import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { pushSubscriptions } from "@/db/schema";
import { getDb } from "@/lib/db";
import { resetEnvCache } from "@/lib/env";
import { GET, POST } from "@/app/api/push/subscribe/route";
import { PUSH_DEVICE_COOKIE } from "@/lib/push/registration";

const state = vi.hoisted(() => ({ user: { id: "user-alex", email: "alex@example.test", name: "Alex" }, cookie: undefined as string | undefined, setCookie: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({ requireAllowlistedUser: async () => state.user }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => state.cookie ? { value: state.cookie } : undefined, set: state.setCookie }) }));
vi.mock("web-push", () => ({ setVapidDetails: vi.fn() }));
const endpoint = "https://web.push.apple.com/registration-test";
const body = { endpoint, keys: { p256dh: Buffer.alloc(65, 1).toString("base64url"), auth: Buffer.alloc(16, 2).toString("base64url") } };
function request(payload: unknown = body, origin = "http://127.0.0.1:3000") {
  return new Request("http://127.0.0.1:3000/api/push/subscribe", { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(payload) });
}
beforeEach(async () => {
  state.cookie = undefined; state.user.id = "user-alex"; state.setCookie.mockReset();
  process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = "BG_wO5SSQc4drdQ1GeaWDgqFtBppoFwygQOqK84VlMoWPE91OlW_AdxT9sCwx-7ni0DG_30lqW4igrmJzvccFEo"; process.env.VAPID_PRIVATE_KEY = "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE"; process.env.VAPID_SUBJECT = "mailto:test@example.test"; resetEnvCache();
  await (await getDb()).delete(pushSubscriptions);
});
describe("authenticated push registration API", () => {
  it("is idempotent, sets a device logout cookie, and rebinds with the device keys", async () => {
    expect((await POST(request())).status).toBe(200);
    expect((await POST(request())).status).toBe(200);
    const db = await getDb(); const rows = await db.select().from(pushSubscriptions); expect(rows).toHaveLength(1);
    expect(state.setCookie).toHaveBeenCalledWith(PUSH_DEVICE_COOKIE, rows[0].id, expect.objectContaining({ httpOnly: true, sameSite: "strict" }));
    state.user.id = "user-sam"; expect((await POST(request())).status).toBe(200);
    expect((await db.select().from(pushSubscriptions))[0].userId).toBe("user-sam");
  });
  it("rejects cross-origin requests and endpoint takeover without device keys", async () => {
    expect((await POST(request(body, "https://unrelated.test"))).status).toBe(403);
    await POST(request()); state.user.id = "user-sam";
    expect((await POST(request({ ...body, keys: { ...body.keys, auth: Buffer.alloc(16, 3).toString("base64url") } }))).status).toBe(409);
  });
  it("reports missing configuration instead of registering an unusable device", async () => {
    delete process.env.VAPID_PRIVATE_KEY; resetEnvCache();
    expect((await (await GET(new Request("http://127.0.0.1:3000/api/push/subscribe"))).json()).configured).toBe(false);
    expect((await POST(request())).status).toBe(503);
  });
  it("requests browser endpoint replacement after permanent cleanup", async () => {
    await POST(request()); state.cookie = (await (await getDb()).select().from(pushSubscriptions))[0].id;
    await (await getDb()).delete(pushSubscriptions);
    const status = await (await GET(new Request("http://127.0.0.1:3000/api/push/subscribe"))).json();
    expect(status.resetSubscription).toBe(true);
  });
  it("keeps known delivery failures visible after registration reconciliation", async () => {
    await POST(request());
    await (await getDb()).update(pushSubscriptions).set({ lastDeliveryStatus: 503, lastDeliveryAt: new Date() }).where(eq(pushSubscriptions.endpoint, endpoint));
    expect((await (await POST(request())).json()).deliveryProblem).toBe(true);
  });
});
