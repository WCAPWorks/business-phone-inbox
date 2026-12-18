import { writeFileSync } from "node:fs";
import { generateVAPIDKeys } from "web-push";

// Writes secrets to a gitignored file with owner-only permissions instead of
// printing the private key to stdout (terminal history / CI logs).
const keys = generateVAPIDKeys();
const outPath = ".env.vapid.local";
const body = [
  `NEXT_PUBLIC_VAPID_PUBLIC_KEY=${keys.publicKey}`,
  `VAPID_PRIVATE_KEY=${keys.privateKey}`,
  "VAPID_SUBJECT=mailto:operators@example.com",
  "",
].join("\n");

if (process.argv.includes("--stdout")) {
  process.stdout.write(body);
} else {
  writeFileSync(outPath, body, { mode: 0o600 });
  console.log(`NEXT_PUBLIC_VAPID_PUBLIC_KEY=${keys.publicKey}`);
  console.log(`Wrote private key to ${outPath} (0600, gitignored). Copy the values into your secret store, then delete the file.`);
}
