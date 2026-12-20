#!/usr/bin/env node
// Plain-language installation check. Reports configuration state without
// ever printing secret values. Exit code 1 only for problems that block the
// app from running (no database URL, unreachable database, missing auth
// secret when Better Auth is selected). Run: npm run doctor
import { existsSync, readFileSync, readdirSync } from "node:fs";

// Same plain-Node convenience as the migration runner: pick up settings
// from .env.local/.env when the shell did not export them.
for (const name of [".env.local", ".env"]) {
  const path = new URL(`../${name}`, import.meta.url);
  if (!existsSync(path)) continue;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const m = line.trim().match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (!m || process.env[m[1]] !== undefined) continue;
    process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
  }
}

const strict = process.argv.includes("--strict");
let failures = 0;
let warnings = 0;

const ok = (label, detail = "") => console.log(`  OK    ${label}${detail ? `, ${detail}` : ""}`);
const warn = (label, detail = "") => {
  warnings++;
  console.log(`  CHECK ${label}${detail ? `, ${detail}` : ""}`);
};
const fail = (label, detail = "") => {
  failures++;
  console.log(`  FAIL  ${label}${detail ? `, ${detail}` : ""}`);
};
const present = (name) => Boolean(process.env[name]?.trim());
const len = (name) => (process.env[name] ?? "").trim().length;

console.log("Business Phone Inbox, installation check\n");

// Database
const dbUrl = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
let migrationNote = null;
if (!dbUrl) {
  fail("Database URL", "DATABASE_URL is not set. Add your Postgres connection string.");
} else {
  ok("Database URL", "set (value hidden)");
  try {
    const { Pool } = await import("pg");
    const pool = new Pool({ connectionString: dbUrl, max: 1, connectionTimeoutMillis: 8000 });
    try {
      await pool.query("SELECT 1");
      const files = readdirSync(new URL("../db/migrations/", import.meta.url))
        .filter((f) => f.endsWith(".sql"))
        .sort();
      let applied = [];
      try {
        const rows = await pool.query("SELECT filename FROM obp_schema_migrations");
        applied = rows.rows.map((r) => r.filename);
      } catch {
        applied = [];
      }
      const missing = files.filter((f) => !applied.includes(f));
      migrationNote = { total: files.length, applied: applied.length, missing };
      if (missing.length === 0 && files.length > 0) {
        ok("Database reachable", `all ${files.length} migrations applied`);
      } else if (applied.length === 0 && files.length > 0) {
        warn("Database reachable", `no migrations recorded yet, run: npm run db:migrate`);
      } else {
        warn("Database reachable", `${missing.length} migration(s) pending: ${missing.join(", ")}`);
      }
    } finally {
      await pool.end();
    }
  } catch {
    fail("Database reachable", "could not connect. Check DATABASE_URL and that Postgres is running.");
  }
}

// App origin / webhooks
const origin = (process.env.APP_ORIGIN || "").trim();
if (!origin) {
  warn("App URL", "APP_ORIGIN not set. Set it to your public https URL (no trailing slash).");
} else if (!origin.startsWith("https://") && process.env.NODE_ENV === "production") {
  warn("App URL", "APP_ORIGIN is not https in production. Webhooks and passkeys need https.");
} else {
  ok("App URL", origin);
}
const webhookBase = (process.env.TWILIO_WEBHOOK_BASE_URL || "").trim();
if (origin && webhookBase && webhookBase !== origin) {
  warn("Webhook URL", "TWILIO_WEBHOOK_BASE_URL differs from APP_ORIGIN, Twilio signatures will fail. Set both to the same URL without trailing slash.");
} else if (webhookBase) {
  ok("Webhook URL", "matches app URL");
}

// Auth
if (len("BETTER_AUTH_SECRET") < 32) {
  fail("Auth secret", "Set BETTER_AUTH_SECRET to at least 32 random characters.");
} else {
  ok("Auth", "Better Auth secret set");
}
// Bootstrap + cron + encryption secrets
for (const name of ["OBP_INSTALL_TOKEN", "OBP_CRON_SECRET"]) {
  if (len(name) < 32) warn(name, "missing or short. Generate with: npm run env:generate");
  else ok(name, "set");
}

const credKey = (process.env.OBP_CREDENTIALS_KEY || process.env.CREDENTIALS_KEY || "").trim();
if (!credKey) {
  warn("OBP_CREDENTIALS_KEY", "not set. Needed for in-app encrypted Twilio setup (generate with: npm run env:generate).");
} else if (!/^(?:v[1-9][0-9]*:)?[0-9a-fA-F]{64}$/.test(credKey)) {
  fail("OBP_CREDENTIALS_KEY", "invalid format. Must be 64 random hex characters (or v<N>:<64-hex>).");
} else {
  ok("OBP_CREDENTIALS_KEY", "set (value hidden; back up separately from your database)");
}

// Push
if (present("NEXT_PUBLIC_VAPID_PUBLIC_KEY") && present("VAPID_PRIVATE_KEY")) {
  ok("Web push keys", "set");
} else {
  warn("Web push keys", "missing. Generate with: npm run vapid:generate (notifications stay off until then)");
}

// Twilio (presence only; env-managed OR app-managed)
const envTwilioCreds =
  present("TWILIO_ACCOUNT_SID") && present("TWILIO_AUTH_TOKEN");
if (envTwilioCreds) {
  ok("Twilio credentials", "set in environment variables (env-managed mode)");
} else if (credKey) {
  ok("Twilio credentials", "ready for in-app encrypted Setup Wizard (app-managed mode)");
} else {
  warn("Twilio credentials", "not configured yet. Set OBP_CREDENTIALS_KEY for in-app setup, or add TWILIO_* env vars.");
}

if ((process.env.TWILIO_LIVE_SEND_ENABLED || "").trim().toLowerCase() === "true") {
  ok("Live sending", "enabled (outbound texts will be sent for real)");
} else {
  ok("Live sending", "disabled (safe default, nothing sends until you enable it)");
}

// Verdict
console.log("");
if (failures > 0) {
  console.log(`Result: ${failures} blocking problem(s), ${warnings} item(s) to review. Fix the FAIL lines first.`);
} else if (warnings > 0) {
  console.log(`Result: runnable, with ${warnings} item(s) to review (see CHECK lines).`);
} else {
  console.log("Result: everything checks out.");
}
if (strict && migrationNote && migrationNote.missing.length > 0) {
  console.log("(--strict: pending migrations treated as failure)");
  process.exit(1);
}
process.exit(failures > 0 ? 1 : 0);
