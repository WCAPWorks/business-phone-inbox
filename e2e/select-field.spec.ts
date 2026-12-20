import { expect, test } from "@playwright/test";

test("setup time zone remains visible during keyboard navigation and is submitted", async ({ page }) => {
  await page.route("**/api/install/status", (route) => route.fulfill({ json: { initialized: false } }));
  await page.route("**/api/session", (route) => route.fulfill({ json: {} }));
  let submittedZone: string | undefined;
  await page.route("**/api/install/claim", async (route) => {
    submittedZone = route.request().postDataJSON().timeZone;
    await route.fulfill({ status: 400, json: { error: "Synthetic test" } });
  });
  await page.goto("/setup");
  const select = page.getByRole("combobox", { name: "Time zone" });
  await select.focus();
  await page.keyboard.press("ArrowDown");
  await expect(select).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("End");
  await expect.poll(() => select.evaluate((el) => {
    const option = document.getElementById(el.getAttribute("aria-activedescendant") || "");
    const list = option?.closest('[role="listbox"]');
    if (!option || !list) return false;
    const a = option.getBoundingClientRect();
    const b = list.getBoundingClientRect();
    return a.top >= b.top && a.bottom <= b.bottom;
  })).toBe(true);
  await page.keyboard.press("Enter");
  await expect(select).toBeFocused();
  await expect(select).toContainText("Pacific/Auckland");
  await select.click();
  await expect(page.getByRole("option", { name: "Pacific/Auckland" })).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Escape");
  await expect(select).toBeFocused();
  await expect(select).toHaveAttribute("aria-expanded", "false");
  await select.click();
  await page.getByRole("heading", { name: "Your business", exact: true }).click();
  await expect(select).toHaveAttribute("aria-expanded", "false");
  await page.getByRole("button", { name: "Create my business phone" }).click();
  expect(submittedZone).toBeUndefined();
  await page.getByLabel("One-time setup code").fill("synthetic-code");
  await page.getByLabel("Business name").fill("Fictional Example");
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Create my business phone" }).click();
  await expect.poll(() => submittedZone).toBe("Pacific/Auckland");
});

test("setup time zone can be changed by touch", async ({ page, isMobile }) => {
  test.skip(!isMobile, "Touch interaction is covered by the mobile projects");
  await page.route("**/api/install/status", (route) => route.fulfill({ json: { initialized: false } }));
  await page.route("**/api/session", (route) => route.fulfill({ json: {} }));
  await page.goto("/setup");
  const select = page.getByRole("combobox", { name: "Time zone" });
  await select.tap();
  await page.getByRole("option", { name: "America/Toronto" }).tap();
  await expect(select).toContainText("America/Toronto");
  await expect(select).toHaveAttribute("aria-expanded", "false");
});
