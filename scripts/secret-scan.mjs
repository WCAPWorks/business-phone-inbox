#!/usr/bin/env node
/**
 * Lightweight committed secret scan for release candidates.
 * Flags high-signal credential shapes and known private-deployment strings.
 * This does not replace gitleaks/trufflehog/CodeQL; run those in CI too.
 * Usage: node scripts/secret-scan.mjs [rootDir]
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const root = process.argv[2] || process.cwd();
const SKIP_DIRS = new Set(["node_modules", ".next", ".git", "test-results", "coverage"]);
const SKIP_FILES = new Set(["package-lock.json", "sbom.cdx.json"]);
const SELF = "scripts/secret-scan.mjs";

const PATTERNS = [
  { name: "private-key-block", re: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
  { name: "github-token", re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
  { name: "aws-access-key", re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: "openai-style-key", re: /\bsk-(?:proj-)?[A-Za-z0-9_-]{24,}\b/ },
  { name: "non-fictional-nanp-number", re: /\+1(?!\d{3}555)(?!555)\d{10}\b/ },
  { name: "private-staff-email", re: /@(wcapworks\.com|wcap\.ca)\b/i },
  { name: "hardcoded-twilio-sid", re: /\bAC[a-f0-9]{32}\b/ },
];

const ALLOW = [
  /AC[ab]{32}/, // repeated-letter test fixture SIDs in tests
  /\+19009001234/, // reserved fictional premium-rate fixture in tests
];

function files(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...files(full));
    else if (!SKIP_FILES.has(entry)) out.push(full);
  }
  return out;
}

let findings = 0;
for (const file of files(root)) {
  if (relative(root, file) === SELF) continue;
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    continue;
  }
  if (text.includes("\0")) continue;
  for (const { name, re } of PATTERNS) {
    const lines = text.split("\n");
    lines.forEach((line, idx) => {
      if (!re.test(line)) return;
      if (ALLOW.some((a) => a.test(line))) return;
      findings++;
      console.log(`${relative(root, file)}:${idx + 1} [${name}] ${line.trim().slice(0, 120)}`);
    });
  }
}

if (findings > 0) {
  console.error(`secret-scan: ${findings} finding(s)`);
  process.exit(1);
}
console.log("secret-scan: clean");
