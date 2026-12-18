import { defineConfig, devices } from "@playwright/test";

const testEnv = {
  NODE_ENV: "development",
  NEXT_PUBLIC_VAPID_PUBLIC_KEY: "",
  VAPID_PRIVATE_KEY: "",
  VAPID_SUBJECT: "",
  OBP_DB_DRIVER: "pglite",
  OBP_ALLOW_MOCK_SEND: "true",
  OBP_TEST_AUTH_SECRET: "playwright-test-secret-at-least-32-chars",
  BETTER_AUTH_SECRET: "playwright-better-auth-secret-at-least-32-chars",
  BETTER_AUTH_URL: "http://localhost:3010",
  // Empty allowlist = any account may sign in (workspace membership still gates data).
  ALLOWED_USER_EMAILS: "",
  APP_ORIGIN: "http://localhost:3010",
  APP_TIME_ZONE: "America/Halifax",
  TWILIO_PHONE_NUMBER: "+15550100001",
  TWILIO_ACCOUNT_SID: "ACaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  TWILIO_AUTH_TOKEN: "test_auth_token_playwright",
  TWILIO_API_KEY_SID: "SKaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  TWILIO_API_KEY_SECRET: "test_api_key_secret",
  TWILIO_WEBHOOK_BASE_URL: "http://localhost:3010",
  TWILIO_LIVE_SEND_ENABLED: "false",
  TWILIO_VOICE_ENABLED: "false",
  ALLOW_NEW_OUTBOUND: "true",
  MAX_SMS_SEGMENTS_PER_MESSAGE: "4",
  PGLITE_DATA_DIR: `/tmp/obp-e2e-${process.pid}`,
};

export default defineConfig({
  testDir: "e2e",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  use: {
    baseURL: "http://localhost:3010",
    trace: "on-first-retry",
  },
  webServer: {
    command: "npx next dev --hostname localhost --port 3010",
    url: "http://localhost:3010/login",
    reuseExistingServer: false,
    timeout: 120_000,
    env: testEnv,
  },
  projects: [
    { name: "iphone", use: { ...devices["iPhone 14"] } },
    { name: "android", use: { ...devices["Pixel 7"] } },
    { name: "desktop", use: { viewport: { width: 1280, height: 800 } } },
    { name: "firefox", use: { browserName: "firefox", viewport: { width: 1280, height: 800 } } },
  ],
});
