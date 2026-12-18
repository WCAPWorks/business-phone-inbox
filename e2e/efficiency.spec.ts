import { expect, test } from "@playwright/test";
import twilio from "twilio";
import { login } from "./helpers";

// Request interception must see fetches instead of handing them to an installed SW.
test.use({ serviceWorkers: "block" });

const business = "detailing";
async function inbound(request: import("@playwright/test").APIRequestContext, from: string, body: string) {
  const params = { MessageSid: `SM${crypto.randomUUID().replace(/-/g, "")}`, From: from, To: "+19025550101", Body: body };
  const url = "http://localhost:3010/api/twilio/inbound";
  const response = await request.post(url, { form: params, headers: { "X-Twilio-Signature": twilio.getExpectedTwilioSignature("test_auth_token_playwright", url, params) } });
  expect(response.status(), await response.text()).toBe(200);
}

test("thread change detection includes arrivals and deletions without redundant bodies", async ({ page }) => {
  await login(page);
  const phone = "+19025558881";
  const body = `Revision ${crypto.randomUUID()}`;
  await inbound(page.request, phone, body);
  const inbox = await page.request.get(`/api/conversations?business=${business}&q=${phone}`);
  const id = (await inbox.json()).items[0].id;
  const path = `/api/conversations/${id}/messages?business=${business}`;
  const first = await (await page.request.get(path)).json();
  expect(first.items.some((item: { body: string }) => item.body === body)).toBe(true);
  const unchanged = await (await page.request.get(`${path}&revision=${encodeURIComponent(first.revision)}`)).json();
  expect(unchanged).toEqual({ unchanged: true, revision: first.revision });
  const nextBody = `Prompt ${crypto.randomUUID()}`;
  await page.goto(`/w/${business}/c/${id}`);
  await expect(page.getByTestId("composer")).toBeVisible();
  await inbound(page.request, phone, nextBody);
  const start = Date.now();
  await page.evaluate(() => {
    navigator.serviceWorker.dispatchEvent(new MessageEvent("message", { data: { type: "obp:push" } }));
    window.dispatchEvent(new Event("focus"));
  });
  await expect(page.locator("div.msg-body", { hasText: nextBody })).toBeVisible({ timeout: 10_000 });
  const latencyMs = Date.now() - start;
  expect(latencyMs).toBeLessThan(3000);
  await test.info().attach("push-refresh-latency", { body: JSON.stringify({ platform: test.info().project.name, latencyMs }), contentType: "application/json" });
  const changed = await (await page.request.get(`${path}&revision=${encodeURIComponent(first.revision)}`)).json();
  expect(changed.revision).not.toBe(first.revision);
  const added = changed.items.find((item: { body: string }) => item.body === nextBody);
  const deleted = await page.request.delete(path, { headers: { origin: "http://localhost:3010" }, data: { messageIds: [added.id] } });
  expect(deleted.status()).toBe(200);
  const afterDelete = await (await page.request.get(`${path}&revision=${encodeURIComponent(changed.revision)}`)).json();
  expect(afterDelete.items.some((item: { id: string }) => item.id === added.id)).toBe(false);
  expect((await page.request.get(`/api/conversations/${id}/messages?business=works&revision=${encodeURIComponent(afterDelete.revision)}`)).status()).toBe(404);
});

test("polls stop hidden/offline, resume promptly and serialize event bursts", async ({ page, context }) => {
  await login(page); await page.goto(`/w/${business}/inbox`);
  await expect(page.getByPlaceholder("Search")).toBeVisible();
  let calls = 0; let active = 0; let maximum = 0;
  await page.route("**/api/conversations?**", async (route) => {
    calls++; active++; maximum = Math.max(maximum, active);
    await new Promise((resolve) => setTimeout(resolve, 150));
    active--;
    await route.fulfill({ json: { items: [], unreadCount: 0, nextCursor: null } }).catch(() => {});
  });
  await page.waitForTimeout(350);
  const beforeBurst = calls;
  await page.evaluate(() => {
    for (let i = 0; i < 8; i++) {
      window.dispatchEvent(new Event("focus"));
      navigator.serviceWorker.dispatchEvent(new MessageEvent("message", { data: { type: "obp:push" } }));
    }
  });
  await expect.poll(() => calls).toBeGreaterThan(0);
  await page.waitForTimeout(500);
  expect(maximum).toBe(1); expect(calls - beforeBurst).toBeLessThanOrEqual(2);
  await page.clock.install();
  await page.evaluate(() => { Object.defineProperty(document, "hidden", { configurable: true, value: true }); document.dispatchEvent(new Event("visibilitychange")); });
  const hiddenCalls = calls;
  await page.clock.fastForward(36_000); expect(calls).toBe(hiddenCalls);
  await page.evaluate(() => { Object.defineProperty(document, "hidden", { configurable: true, value: false }); document.dispatchEvent(new Event("visibilitychange")); });
  await expect.poll(() => calls).toBeGreaterThan(hiddenCalls);
  await page.waitForTimeout(200);
  await context.setOffline(true); const offlineCalls = calls;
  await page.clock.fastForward(36_000); expect(calls).toBe(offlineCalls);
  await context.setOffline(false);
  await expect.poll(() => calls).toBeGreaterThan(offlineCalls);
});

test("aborts a slow old search before applying a newer search", async ({ page }) => {
  await login(page); await page.goto(`/w/${business}/inbox`);
  await expect(page.getByPlaceholder("Search")).toBeVisible();
  await page.route("**/api/conversations?**", async (route) => {
    const query = new URL(route.request().url()).searchParams.get("q");
    await new Promise((resolve) => setTimeout(resolve, query === "Old search" ? 600 : 20));
    await route.fulfill({ json: { items: [{ id: crypto.randomUUID(), displayName: query, phone: "+19025559999", phoneDisplay: "+1 902 555 9999", preview: "Synthetic", lastDirection: "inbound", lastMessageAt: new Date().toISOString(), unreadCount: 0, optedOut: false }], unreadCount: 0, nextCursor: null } }).catch(() => {});
  });
  const search = page.getByPlaceholder("Search");
  await search.fill("Old search"); await page.waitForTimeout(300);
  await search.fill("New search");
  await expect(page.getByText("New search", { exact: true })).toBeVisible();
  await page.waitForTimeout(700);
  await expect(page.getByText("Old search", { exact: true })).toHaveCount(0);
});
