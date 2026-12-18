import { expect, test } from "@playwright/test";
import twilio from "twilio";
import { login } from "./helpers";

test("visual screenshots", async ({ page }, testInfo) => {
  const prefix = testInfo.project.name;
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/login");
  await expect(page.getByRole("heading", { name: "Business Phone Inbox" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
  await page.screenshot({ path: `docs/screenshots/${prefix}-login-light.png`, fullPage: true });

  await page.emulateMedia({ colorScheme: "dark" });
  await page.screenshot({ path: `docs/screenshots/${prefix}-login-dark.png`, fullPage: true });
  await page.emulateMedia({ colorScheme: "light" });

  await login(page);
  const params: Record<string, string> = {
    MessageSid: `SM${crypto.randomUUID().replace(/-/g, "").slice(0, 32)}`,
    AccountSid: "ACaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    From: "+19025559876",
    To: "+19025550101",
    Body: "Can we book Saturday?",
  };
  const signature = twilio.getExpectedTwilioSignature(
    "test_auth_token_playwright",
    "http://localhost:3010/api/twilio/inbound",
    params,
  );
  await page.request.post("http://localhost:3010/api/twilio/inbound", {
    form: params,
    headers: { "X-Twilio-Signature": signature },
  });
  await page.goto("/");
  await expect(page.getByText("Can we book Saturday?")).toBeVisible();
  await page.screenshot({ path: `docs/screenshots/${prefix}-inbox-light.png`, fullPage: true });

  const href = await page.getByRole("link", { name: /Can we book Saturday/ }).getAttribute("href");
  await page.goto(href!);
  await expect(page.getByTestId("composer")).toBeVisible();
  await page.screenshot({ path: `docs/screenshots/${prefix}-thread-light.png`, fullPage: true });

  await page.goto("/settings");
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
  await page.screenshot({ path: `docs/screenshots/${prefix}-settings-light.png`, fullPage: true });
});
