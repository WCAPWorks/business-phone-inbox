import { createHash } from "node:crypto";
import { expect, test } from "@playwright/test";
import { login } from "./helpers";

async function mockedPush(page: import("@playwright/test").Page, granted = true) {
  await page.addInitScript((granted) => {
    Object.defineProperty(navigator, "standalone", { configurable: true, value: true });
    const sub = { endpoint: "https://web.push.apple.com/browser-test", expirationTime: null, options: {},
      toJSON: () => ({ endpoint: "https://web.push.apple.com/browser-test", keys: { p256dh: "synthetic", auth: "synthetic" } }), unsubscribe: async () => true };
    const registration = { pushManager: { getSubscription: async () => sub, subscribe: async () => sub } };
    Object.defineProperty(window, "Notification", { configurable: true, value: { permission: granted ? "granted" : "denied", requestPermission: async () => granted ? "granted" : "denied" } });
    Object.defineProperty(window, "PushManager", { configurable: true, value: function () {} });
    Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: {
      register: async () => registration, ready: Promise.resolve(registration), getRegistration: async () => registration,
      addEventListener: () => {}, removeEventListener: () => {},
    } });
  }, granted);
}
test.afterEach(async ({ page }) => { await page.goto("/w/detailing/inbox"); });

test("permission alone cannot show operational; reconnect heals registration in both workspaces", async ({ page }) => {
  await login(page); await mockedPush(page);
  let healthy = false; let posts = 0;
  await page.route("**/api/push/subscribe", async (route) => {
    if (route.request().method() === "POST") {
      posts++;
      await route.fulfill({ status: healthy ? 200 : 503, json: healthy ? { recipient: createHash("sha256").update("test:alex@example.test").digest("hex"), unreadCount: 2 } : { error: "Synthetic registration failure" } });
    } else await route.fulfill({ json: { configured: true, publicKey: Buffer.alloc(65, 1).toString("base64url"), unreadCount: 2 } });
  });
  await page.goto("/w/detailing/settings");
  await expect(page.getByText("Connection problem", { exact: true })).toBeVisible();
  healthy = true; await page.getByRole("button", { name: "Reconnect Notifications" }).click();
  await expect(page.getByText("Operational", { exact: true })).toBeVisible();
  await page.getByLabel("Business", { exact: true }).selectOption("works");
  await expect(page).toHaveURL(/works/);
  await page.goto("/w/works/settings");
  await expect(page.getByText("Operational", { exact: true })).toBeVisible();
  expect(posts).toBeGreaterThanOrEqual(2);
});
test("denied permission shows guidance without prompting", async ({ page }) => {
  await login(page); await mockedPush(page, false);
  await page.goto("/w/works/settings");
  await expect(page.getByText("Permission denied", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /Enable Notifications|Reconnect Notifications/ })).toHaveCount(0);
});
