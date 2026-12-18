import { TEST_SESSION_COOKIE } from "../lib/constants";
import { signTestSession } from "../lib/auth/test-session";
import type { Page } from "@playwright/test";

export const TEST_SECRET = "playwright-test-secret-at-least-32-chars";

export async function login(page: Page, email = "alex@example.test") {
  const value = signTestSession(email, TEST_SECRET);
  await page.context().addCookies([
    {
      name: TEST_SESSION_COOKIE,
      value,
      url: "http://localhost:3010",
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  await page.addInitScript(() => {
    window.localStorage.setItem("obp-install-dismissed", "1");
  });
}
