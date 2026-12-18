import { expect, test } from "@playwright/test";
import { login } from "./helpers";

/**
 * Passkey enrollment + sign-in against the real Better Auth server, using
 * Chromium's virtual (software) authenticator via CDP WebAuthn.
 *
 * This proves the WebAuthn ceremonies, relying-party configuration, and
 * server verification end to end. It is NOT a physical hardware passkey
 * test, founder device acceptance still covers real authenticators
 * (see docs/PHYSICAL-DEVICE-ACCEPTANCE.md).
 */
test("enroll a passkey and sign back in with it", async ({ page }) => {
  test.skip(test.info().project.name !== "desktop", "virtual authenticator is Chromium-only");
  test.setTimeout(120_000);

  const email = `passkey-${Date.now()}@example.test`;
  const password = "Passkey-Test-123!";

  // 1) Admin (test-session cookie) creates a team invite for the new user.
  await login(page);
  const inviteResponse = await page.request.post("/api/business/members?business=detailing", {
    headers: { Origin: "http://localhost:3010" },
    data: { action: "invite", email, role: "member", expiresInDays: 1 },
  });
  expect(inviteResponse.status(), await inviteResponse.text()).toBe(200);
  const inviteBody = (await inviteResponse.json()) as { invite: { token: string } };
  const token = inviteBody.invite.token;
  expect(token).toBeTruthy();

  // 2) Fresh browser state; attach the virtual authenticator.
  await page.context().clearCookies();
  const client = await page.context().newCDPSession(page);
  await client.send("WebAuthn.enable");
  await client.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "usb",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
    },
  });

  // 3) Open the invite, create the account, and land in the workspace.
  await page.goto(`/invite?t=${token}`);
  await expect(page.getByText("Join your team")).toBeVisible();
  await page.getByRole("button", { name: "Sign in to continue" }).click();
  await page.getByRole("button", { name: /New here\? Create an account/ }).click();
  await page.getByLabel("Name").fill("Passkey Tester");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: "Messages", exact: true })).toBeVisible({
    timeout: 20_000,
  });

  // 4) Enroll the passkey from Settings -> Security.
  await page.goto("/w/detailing/settings");
  await page.getByRole("button", { name: "Add a passkey on this device" }).click();
  await expect(page.getByText("Passkey added. You can sign in with it from now on.")).toBeVisible({
    timeout: 20_000,
  });

  // 5) Sign out completely, then sign back in with the passkey only.
  await page.context().clearCookies();
  await page.goto("/login");
  await page.getByRole("button", { name: "Sign in with a passkey" }).click();
  await expect(page.getByRole("heading", { name: "Messages", exact: true })).toBeVisible({
    timeout: 20_000,
  });

  const session = await page.request.get("/api/session");
  expect(session.status()).toBe(200);
  const sessionBody = (await session.json()) as { user: { email: string } };
  expect(sessionBody.user.email).toBe(email);
});
