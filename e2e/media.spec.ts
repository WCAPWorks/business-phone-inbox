import { expect, test } from "@playwright/test";
import { signTestSession } from "../lib/auth/test-session";
import { TEST_SESSION_COOKIE } from "../lib/constants";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3ioAAAAASUVORK5CYII=", "base64");
test("attach, preview, remove, send image-only and reload privately", async ({ page, context }) => {
  await context.addCookies([{ name: TEST_SESSION_COOKIE, value: signTestSession("alex@example.test", "playwright-test-secret-at-least-32-chars"), url: "http://localhost:3010", httpOnly: true, sameSite: "Lax" }]);
  await page.goto("http://localhost:3010/w/detailing/inbox");
  const response = await page.request.post("http://localhost:3010/api/conversations?business=detailing", { headers: { origin: "http://localhost:3010" }, data: { phone: `902555${String(Math.floor(Math.random() * 9000) + 1000)}`, confirm: true } });
  expect(response.status(), await response.text()).toBe(200);
  const { id } = await response.json();
  await page.goto(`http://localhost:3010/w/detailing/c/${id}`);
  await expect(page.getByRole("button", { name: "Attach image", exact: true })).toBeEnabled();
  const input = page.getByLabel("Choose image");
  await input.setInputFiles({ name: "test.png", mimeType: "image/png", buffer: png });
  await expect(page.getByRole("button", { name: "Remove attachment 1" })).toBeVisible();
  await page.getByRole("button", { name: "Remove attachment 1" }).click();
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
  // A real oversized raster exercises phone-photo compression in both engines.
  const largePhoto = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 1800;
    canvas.height = 900;
    const ctx = canvas.getContext("2d")!;
    const pixels = ctx.createImageData(canvas.width, canvas.height);
    for (let i = 0; i < pixels.data.length; i += 4) {
      pixels.data[i] = Math.random() * 255;
      pixels.data[i + 1] = Math.random() * 255;
      pixels.data[i + 2] = Math.random() * 255;
      pixels.data[i + 3] = 255;
    }
    ctx.putImageData(pixels, 0, 0);
    return canvas.toDataURL("image/png").split(",")[1];
  });
  const photo = Buffer.from(largePhoto, "base64");
  expect(photo.length).toBeGreaterThan(1_000_000);
  await input.setInputFiles({ name: "photo.png", mimeType: "image/png", buffer: photo });
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
  await page.getByRole("button", { name: "Send", exact: true }).click();
  const image = page.getByRole("img", { name: "Image attachment 1" });
  await expect(image).toBeVisible();
  await expect.poll(() => image.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
  expect(await image.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeLessThanOrEqual(1600);
  await page.reload();
  await expect(image).toBeVisible();
  await expect.poll(() => image.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
  await page.screenshot({ path: `test-results/mms-${test.info().project.name}.png`, fullPage: true });
  const url = await image.getAttribute("src");
  await context.clearCookies();
  const privateResponse = await page.request.get(`http://localhost:3010${url}`);
  expect(privateResponse.status()).toBe(401);
});
