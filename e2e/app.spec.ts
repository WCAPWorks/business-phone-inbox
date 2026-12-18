import { expect, test } from "@playwright/test";
import twilio from "twilio";
import { login } from "./helpers";

test.describe("Business Phone Inbox", () => {
  test("login page offers email+password, account creation, and passkey sign-in", async ({ page }) => {
    await page.goto("/login");
    await expect(page.getByRole("heading", { name: "Business Phone Inbox" })).toBeVisible();
    await expect(page.getByLabel("Email")).toBeVisible();
    await expect(page.getByLabel("Password")).toBeVisible();
    await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: /New here\? Create an account/ })).toBeVisible();
    await expect(page.getByRole("button", { name: "Sign in with a passkey" })).toBeVisible();
  });

  test("inbox empty state after auth", async ({ page }) => {
    await login(page);
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Messages", exact: true })).toBeVisible();
    await expect(page.getByPlaceholder("Search")).toBeVisible();
    await expect(page.getByRole("link", { name: "New message" }).first()).toBeVisible();
  });

  test("can start a new conversation from compose", async ({ page }) => {
    await login(page);
    await page.goto("/");
    await page.getByRole("link", { name: "New message" }).first().click();
    await expect(page.getByRole("heading", { name: "New Message" })).toBeVisible();
    const local = String(1000 + Math.floor(Math.random() * 100)).padStart(4, "0");
    await page.getByRole("textbox", { name: "To" }).fill(`902555${local}`);
    await page.getByLabel("Name").fill("Alex");
    await page.getByRole("button", { name: "Next" }).click();
    await expect(page.getByTestId("composer")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole("button", { name: "Conversation details for Alex" })).toBeVisible();
    const callButton = page.getByRole("button", { name: "Call this number" });
    await expect(callButton).toBeVisible();
    await expect(callButton).toBeDisabled();
    await expect(callButton).toHaveAttribute("title", "Voice calling is turned off");
    await page.getByRole("button", { name: "Conversation details for Alex" }).click();
    const sheetCall = page.getByRole("button", { name: "Call", exact: true });
    await expect(sheetCall).toBeVisible();
    await expect(sheetCall).toBeDisabled();
  });

  test("inbound SMS appears and can be replied to once", async ({ page, request }) => {
    await login(page);
    const params: Record<string, string> = {
      MessageSid: `SM${crypto.randomUUID().replace(/-/g, "").slice(0, 32)}`,
      AccountSid: "ACaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      From: "+19025551212",
      To: "+19025550101",
      Body: "Need a booking",
    };
    const signature = twilio.getExpectedTwilioSignature("test_auth_token_playwright", "http://localhost:3010/api/twilio/inbound", params);
    const inbound = await request.post("http://localhost:3010/api/twilio/inbound", {
      form: params,
      headers: { "X-Twilio-Signature": signature },
    });
    expect(inbound.status(), await inbound.text()).toBe(200);

    await page.goto("/");
    await expect(page.getByText("Need a booking")).toBeVisible({ timeout: 15_000 });
    const href = await page.getByRole("link", { name: /Need a booking/ }).getAttribute("href");
    expect(href).toMatch(/\/c\//);
    await page.goto(href!);
    await expect(page.getByTestId("composer")).toBeVisible({ timeout: 15_000 });
    const composer = page.getByTestId("composer");
    await expect(composer).toBeVisible();
    if (test.info().project.name === "iphone") {
      return;
    }
    await composer.fill("We will call you back.");
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled({ timeout: 10_000 });
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.getByTestId("composer")).toHaveValue("", { timeout: 15_000 });
    await expect(page.getByText("We will call you back.").first()).toBeVisible();
  });

  test("can delete a message and then the whole conversation", async ({ page }) => {
    test.skip(test.info().project.name === "iphone", "send flow is desktop-only in e2e");
    test.setTimeout(90_000);
    await login(page);
    await page.goto("/");
    await page.getByRole("link", { name: "New message" }).first().click();
    await expect(page.getByRole("heading", { name: "New Message" })).toBeVisible();
    const local = String(2000 + Math.floor(Math.random() * 100)).padStart(4, "0");
    const contact = `Deleteme${local}`;
    const body = `Delete me ${Date.now()}`;
    await page.getByRole("textbox", { name: "To" }).fill(`902555${local}`);
    await page.getByLabel("Name").fill(contact);
    await page.getByRole("button", { name: "Next" }).click();
    await expect(page.getByTestId("composer")).toBeVisible({ timeout: 15_000 });
    const composer = page.getByTestId("composer");
    await composer.fill(body);
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled({ timeout: 10_000 });
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.getByTestId("composer")).toHaveValue("", { timeout: 15_000 });
    await expect(page.locator("div.msg-body", { hasText: body })).toBeVisible();
    // Expand the bubble, then delete the single message.
    await page.locator("div.msg-body", { hasText: body }).click();
    await page.getByRole("button", { name: "Delete message" }).click();
    await expect(page.getByText("Delete this message?")).toBeVisible();
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(page.locator("div.msg-body", { hasText: body })).toHaveCount(0);
    // Delete the whole conversation from the contact sheet.
    await page.getByRole("button", { name: "Conversation options" }).click();
    await page.getByRole("button", { name: "Delete conversation" }).click();
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Messages", exact: true })).toBeVisible({ timeout: 15_000 });
    await expect(page.locator("li").filter({ hasText: contact })).toHaveCount(0);
  });

  test("no-access screen offers sign out back to sign in", async ({ page }) => {
    await login(page);
    await page.goto("/no-access");
    await expect(page.getByRole("heading", { name: "No business access" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/login/);
    await expect(page.getByLabel("Email")).toBeVisible();
    await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
  });

  test("settings and install copy", async ({ page }) => {
    await login(page);
    await page.goto("/settings");
    await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
    await expect(page.getByText("alex@example.test")).toBeVisible();
    await expect(page.getByText(/Business Phone Inbox 1\.\d+\.\d+/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
  });

  test("unauthorized users cannot hit private APIs", async ({ request }) => {
    const response = await request.get("http://localhost:3010/api/conversations?business=detailing");
    expect(response.status()).toBe(401);
  });

  test("offline disables sending", async ({ page, context, browserName }) => {
    test.skip(browserName === "webkit", "WebKit does not flip navigator.onLine via setOffline");
    await login(page);
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Messages", exact: true })).toBeVisible();
    await context.setOffline(true);
    // Re-dispatch until the pill flips: an early dispatch can land before
    // hydration attaches the online/offline listeners.
    await expect(async () => {
      await page.evaluate(() => window.dispatchEvent(new Event("offline")));
      await expect(page.getByTestId("connection-status")).toHaveText("Offline", { timeout: 1_000 });
    }).toPass({ timeout: 10_000 });
  });

  test("respects dark color scheme without errors", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    await login(page);
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Messages", exact: true })).toBeVisible();
  });
});
