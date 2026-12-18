import { defineConfig } from "@playwright/test";
import base from "./playwright.config";

export default defineConfig({
  ...base,
  testMatch: "media.spec.ts",
  webServer: {
    ...(base.webServer as object),
    command: "npx next dev --hostname localhost --port 3010",
    url: "http://localhost:3010/login",
    env: {
      ...((base.webServer as { env: Record<string, string> }).env),
      APP_ORIGIN: "http://localhost:3010",
      TWILIO_WEBHOOK_BASE_URL: "http://localhost:3010",
      PGLITE_DATA_DIR: `/tmp/wcap-mms-e2e-${process.pid}`,
    },
  },
});
