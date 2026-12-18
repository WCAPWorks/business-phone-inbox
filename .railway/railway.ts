import { defineRailway, github, postgres, project, service } from "railway/iac";

/**
 * Business Phone Inbox: Railway project definition (Infrastructure as Code).
 *
 * This is the AUTHOR's source for creating the project that becomes the
 * customer-facing Railway template. It is evaluated by the Railway CLI
 * (`railway config plan` / `railway config apply`), never during customer
 * deploys. After applying once, convert the project to a template in the
 * Railway dashboard (Project Settings -> Generate Template from Project)
 * and publish/share its URL. See docs/RAILWAY-TEMPLATE.md.
 *
 * Secrets marked with a generator are created once per environment and
 * kept on later applies, so redeploys never rotate them.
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
      // Generated once, then stable across redeploys (sealed = write-only).
      BETTER_AUTH_SECRET: { generator: '${{secret(64, "abcdef0123456789")}}', isSealed: true },
      // The owner must be able to read this once to claim /setup.
      OBP_INSTALL_TOKEN: { generator: '${{secret(64, "abcdef0123456789")}}' },
      OBP_CRON_SECRET: { generator: '${{secret(64, "abcdef0123456789")}}', isSealed: true },
      // Web Push keys must be a matched EC keypair; Railway generators
      // cannot mint one. Left optional: push stays off until the operator
      // adds a generated pair (see docs/RAILWAY-TEMPLATE.md).
      VAPID_PRIVATE_KEY: "",
      NEXT_PUBLIC_VAPID_PUBLIC_KEY: "",
      VAPID_SUBJECT: "mailto:you@yourbusiness.com",
      TWILIO_LIVE_SEND_ENABLED: "false",
      ALLOW_LIVE_SMS_CAMPAIGNS: "false",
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
      APP_ORIGIN: app.env.APP_ORIGIN,
      TWILIO_WEBHOOK_BASE_URL: app.env.TWILIO_WEBHOOK_BASE_URL,
      TWILIO_LIVE_SEND_ENABLED: "false",
      // Production env validation requires this in the worker too.
      BETTER_AUTH_SECRET: { generator: '${{secret(64, "abcdef0123456789")}}', isSealed: true },
    },
  });

  return project("business-phone-inbox", {
    resources: [app, db, worker],
  });
});
