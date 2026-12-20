import { defineRailway, github, postgres, project, service } from "railway/iac";

/**
 * Business Phone Inbox: Railway project definition (Infrastructure as Code).
 *
 * Provisions app, private Postgres, and background worker with generated
 * persistent secrets. Ordinary Twilio setup now happens securely inside the
 * app's Setup Wizard using encrypted storage (OBP_CREDENTIALS_KEY), so new
 * users do not need to edit Twilio environment variables manually.
 *
 * Secrets marked with a generator are created once per environment and kept
 * across redeploys. Worker references shared app variables so app and worker
 * never diverge.
 */
export default defineRailway(() => {
  const db = postgres("postgres");

  const app = service("app", {
    source: github("WCAPWorks/business-phone-inbox", { branch: "main" }),
    build: {
      builder: "DOCKERFILE",
      dockerfilePath: "Dockerfile",
    },
    start: "npm run start",
    preDeploy: "npm run db:migrate",
    healthcheck: "/api/install/status",
    healthcheckTimeout: 300,
    env: {
      NODE_ENV: "production",
      OBP_ENVIRONMENT: "production",
      DATABASE_URL: db.env.DATABASE_URL,
      OBP_DB_DRIVER: "pg",
      APP_ORIGIN: "https://${{RAILWAY_PUBLIC_DOMAIN}}",
      TWILIO_WEBHOOK_BASE_URL: "https://${{RAILWAY_PUBLIC_DOMAIN}}",
      BETTER_AUTH_URL: "https://${{RAILWAY_PUBLIC_DOMAIN}}",
      NEXT_PUBLIC_AUTH_PROVIDER: "better-auth",
      // Generated once, sealed (write-only), persistent across redeploys.
      BETTER_AUTH_SECRET: { generator: '${{secret(64, "abcdef0123456789")}}', isSealed: true },
      // Dedicated 256-bit AES-GCM key encrypting app-managed Twilio credentials.
      // Unsealed so authorized project admins can back it up separately from DB dumps
      // and run key rotation; shared with the worker via reference variable below.
      OBP_CREDENTIALS_KEY: { generator: '${{secret(64, "abcdef0123456789")}}' },
      // Readable once by project administrators to claim /setup.
      OBP_INSTALL_TOKEN: { generator: '${{secret(64, "abcdef0123456789")}}' },
      OBP_CRON_SECRET: { generator: '${{secret(64, "abcdef0123456789")}}', isSealed: true },
      // Optional Web Push (matched EC keypair; push stays off until added).
      VAPID_PRIVATE_KEY: "",
      NEXT_PUBLIC_VAPID_PUBLIC_KEY: "",
      VAPID_SUBJECT: "mailto:you@yourbusiness.com",
      // NOTE: TWILIO_LIVE_SEND_ENABLED / TWILIO_VOICE_ENABLED / ALLOW_LIVE_SMS_CAMPAIGNS
      // are intentionally omitted from template defaults so in-app Setup controls them
      // safely (DB defaults to false until explicitly enabled by an administrator).
    },
  });

  const worker = service("worker", {
    source: github("WCAPWorks/business-phone-inbox", { branch: "main" }),
    build: {
      builder: "DOCKERFILE",
      dockerfilePath: "Dockerfile",
    },
    start: "npm run worker",
    env: {
      NODE_ENV: "production",
      OBP_ENVIRONMENT: "production",
      DATABASE_URL: db.env.DATABASE_URL,
      OBP_DB_DRIVER: "pg",
      // Shared references keep app and worker perfectly aligned (unsealed values only).
      // Worker gets its own sealed BETTER_AUTH_SECRET matching v1.1.2 (never reference sealed vars).
      APP_ORIGIN: "${{app.APP_ORIGIN}}",
      TWILIO_WEBHOOK_BASE_URL: "${{app.TWILIO_WEBHOOK_BASE_URL}}",
      BETTER_AUTH_SECRET: { generator: '${{secret(64, "abcdef0123456789")}}', isSealed: true },
      OBP_CREDENTIALS_KEY: "${{app.OBP_CREDENTIALS_KEY}}",
    },
  });

  return project("business-phone-inbox", {
    resources: [app, db, worker],
  });
});
