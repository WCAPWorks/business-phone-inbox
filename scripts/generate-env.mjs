#!/usr/bin/env node
// Generates the secrets a fresh Business Phone Inbox installation needs and
// writes them to .env.generated.local (mode 0600, gitignored).
// NEVER overwrites an existing .env.generated.local so existing credentials
// cannot be accidentally lost or made unrecoverable.
//
// Usage: npm run env:generate
import { randomBytes } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { generateVAPIDKeys } from "web-push";

const outFile = ".env.generated.local";
if (existsSync(outFile)) {
  console.error(`Refusing to overwrite existing ${outFile}.`);
  console.error("Keep existing secrets safe — replacing OBP_CREDENTIALS_KEY or BETTER_AUTH_SECRET breaks existing encrypted data/sessions.");
  console.error("Move or rename the existing file only if you intentionally want a brand-new installation.");
  process.exit(1);
}

const hex = (bytes) => randomBytes(bytes).toString("hex");
const vapid = generateVAPIDKeys();

const entries = [
  ["# Generated for a fresh Business Phone Inbox installation. Keep secret; delete after copying into your host.", null],
  ["# IMPORTANT: Back up OBP_CREDENTIALS_KEY separately from your database.", null],
  ["POSTGRES_PASSWORD", hex(24)],
  ["OBP_INSTALL_TOKEN", hex(32)],
  ["OBP_CRON_SECRET", hex(32)],
  ["BETTER_AUTH_SECRET", hex(48)],
  ["OBP_CREDENTIALS_KEY", hex(32)],
  ["VAPID_PRIVATE_KEY", vapid.privateKey],
  ["NEXT_PUBLIC_VAPID_PUBLIC_KEY", vapid.publicKey],
  ["VAPID_SUBJECT", "mailto:you@yourbusiness.com"],
];

const body = entries.map(([k, v]) => (v === null ? k : `${k}=${v}`)).join("\n") + "\n";
writeFileSync(outFile, body, { mode: 0o600 });

console.log(`Wrote ${outFile} (owner-only permissions, gitignored).`);
console.log("");
console.log("Next steps:");
console.log("  1. Copy these values into your hosting settings or .env file (same OBP_CREDENTIALS_KEY & BETTER_AUTH_SECRET on app and worker).");
console.log("  2. Set APP_ORIGIN to your public https:// web address (no trailing slash).");
console.log("  3. Run migrations (npm run db:migrate), start the app + worker, then open /setup.");
console.log("  4. Connect your Twilio account inside the guided Setup Wizard — no manual Twilio env vars required!");
console.log("  5. Back up OBP_CREDENTIALS_KEY somewhere safe outside your database.");
console.log("");
console.log("Public VAPID key (safe to share):", vapid.publicKey);
