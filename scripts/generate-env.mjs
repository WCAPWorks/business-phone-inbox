#!/usr/bin/env node
// Generates the secrets a fresh Business Phone Inbox installation needs and
// writes them to .env.generated.local (mode 0600, gitignored). Secret values
// are never printed to stdout. Copy the values into your host's environment
// settings (or into .env for Docker Compose), then delete the file.
//
// Usage: npm run env:generate
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { generateVAPIDKeys } from "web-push";

const hex = (bytes) => randomBytes(bytes).toString("hex");
const vapid = generateVAPIDKeys();

const entries = [
  ["# Generated for a fresh Business Phone Inbox installation. Keep secret; delete after copying into your host.", null],
  ["OBP_INSTALL_TOKEN", hex(32)],
  ["OBP_CRON_SECRET", hex(32)],
  ["BETTER_AUTH_SECRET", hex(48)],
  ["VAPID_PRIVATE_KEY", vapid.privateKey],
  ["NEXT_PUBLIC_VAPID_PUBLIC_KEY", vapid.publicKey],
  ["VAPID_SUBJECT", "mailto:you@yourbusiness.com"],
];

const body = entries.map(([k, v]) => (v === null ? k : `${k}=${v}`)).join("\n") + "\n";
writeFileSync(".env.generated.local", body, { mode: 0o600 });

console.log("Wrote .env.generated.local (owner-only permissions, gitignored).");
console.log("");
console.log("Next steps:");
console.log("  1. Open the file and copy each value into your hosting platform's environment settings.");
console.log("     Railway: service -> Variables -> add each one.");
console.log("     Docker Compose: copy the values into your .env file edits, then delete .env.generated.local.");
console.log("  2. Set APP_ORIGIN and TWILIO_WEBHOOK_BASE_URL to your public https URL (no trailing slash).");
console.log("  3. Set NEXT_PUBLIC_AUTH_PROVIDER=better-auth.");
console.log("  4. Add your Twilio credentials (TWILIO_ACCOUNT_SID + TWILIO_AUTH_TOKEN) when ready.");
console.log(`  5. Keep OBP_INSTALL_TOKEN handy: /setup asks for it exactly once.`);
console.log("");
console.log("Public VAPID key (safe to share):", vapid.publicKey);
