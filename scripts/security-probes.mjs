#!/usr/bin/env node
/**
 * Isolated-deployment security probes (HTTP-level).
 *
 * Runs against a throwaway instance only, never production. It creates
 * probe users, claims a fresh installation, seeds a few rows directly in
 * the probe database, and then checks tenant isolation, bootstrap replay,
 * invite replay/revocation, role enforcement, cron/webhook forgery, and
 * private-media access. Prints a PASS/FAIL table; exit 1 on any failure.
 *
 * Usage (against a FRESH database with migrations applied):
 *   OBP_PROBE_BASE=http://127.0.0.1:3100 \
 *   OBP_INSTALL_TOKEN=... OBP_CRON_SECRET=... \
 *   DATABASE_URL=postgres://... node scripts/security-probes.mjs
 */
import { createHmac, randomUUID } from "node:crypto";

function totpCode(base32Secret, counter = null) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const cleaned = base32Secret.toUpperCase().replace(/=+$/, "");
  const bits = [];
  let buffer = 0;
  let bitsLeft = 0;
  for (const ch of cleaned) {
    const value = alphabet.indexOf(ch);
    if (value < 0) continue;
    buffer = (buffer << 5) | value;
    bitsLeft += 5;
    while (bitsLeft >= 8) {
      bits.push((buffer >> (bitsLeft - 8)) & 0xff);
      bitsLeft -= 8;
    }
  }
  const key = Buffer.from(bits);
  const step = counter ?? Math.floor(Date.now() / 1000 / 30);
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const digest = createHmac("sha1", key).update(msg).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary = ((digest[offset] & 0x7f) << 24) | ((digest[offset + 1] & 0xff) << 16) | ((digest[offset + 2] & 0xff) << 8) | (digest[offset + 3] & 0xff);
  return String(binary % 1000000).padStart(6, "0");
}

const BASE = (process.env.OBP_PROBE_BASE || "http://127.0.0.1:3100").replace(/\/$/, "");
const INSTALL_TOKEN = process.env.OBP_INSTALL_TOKEN || "";
const CRON_SECRET = process.env.OBP_CRON_SECRET || "";
const DATABASE_URL = process.env.DATABASE_URL || "";

const results = [];
function check(name, pass, detail = "") {
  results.push({ name, pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? `, ${detail}` : ""}`);
}

function cookieFrom(response) {
  const set = response.headers.getSetCookie ? response.headers.getSetCookie() : [];
  return set.map((c) => c.split(";")[0]).filter(Boolean).join("; ");
}

async function req(method, path, { cookie = "", body, headers = {}, form } = {}) {
  const init = { method, headers: { origin: BASE, ...headers }, redirect: "manual" };
  if (cookie) init.headers.cookie = cookie;
  if (body !== undefined) {
    init.headers["content-type"] = "application/json";
    init.body = JSON.stringify(body);
  } else if (form !== undefined) {
    init.headers["content-type"] = "application/x-www-form-urlencoded";
    init.body = new URLSearchParams(form).toString();
  }
  const response = await fetch(`${BASE}${path}`, init);
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: response.status, json, text, cookie: cookieFrom(response) };
}

async function signUp(label) {
  const email = `probe-${label}-${randomUUID().slice(0, 8)}@example.com`;
  const res = await req("POST", "/api/auth/sign-up/email", {
    body: { email, password: "Probe-Password-123!", name: `Probe ${label}` },
  });
  if (res.status >= 400 || !res.cookie) throw new Error(`sign-up failed for ${label}: ${res.status} ${res.text.slice(0, 200)}`);
  return { email, cookie: res.cookie, userId: res.json?.user?.id ?? null };
}

const biz = `probe-biz-${randomUUID().slice(0, 8)}`;

async function main() {
  if (!INSTALL_TOKEN || !CRON_SECRET || !DATABASE_URL) {
    console.error("Set OBP_INSTALL_TOKEN, OBP_CRON_SECRET and DATABASE_URL (probe database).");
    process.exit(2);
  }

  // 0. Fresh-installation status must be public-safe (boolean only).
  const status = await req("GET", "/api/install/status");
  check("install status is reachable and boolean-only", status.status === 200 && typeof status.json?.initialized === "boolean", `status=${status.status} initialized=${status.json?.initialized}`);
  check("fresh probe DB starts uninitialized", status.json?.initialized === false, `initialized=${status.json?.initialized}`);

  // 1. Unauthenticated claim must fail.
  const unauthClaim = await req("POST", "/api/install/claim", {
    body: { token: INSTALL_TOKEN, noticeVersion: "1.1.1-2026-12-18.3", workspaceName: "Probe Biz", slug: biz, phoneE164: "+19025550177", timeZone: "UTC" },
  });
  check("claim without a session is rejected", unauthClaim.status === 401 || unauthClaim.status === 403, `status=${unauthClaim.status}`);

  const owner = await signUp("owner");
  const outsider = await signUp("outsider");
  const member = await signUp("member");

  // 2. Wrong token must fail even when authenticated.
  const wrongToken = await req("POST", "/api/install/claim", {
    cookie: owner.cookie,
    body: { token: "wrong-token-wrong-token-wrong-token-0000", noticeVersion: "1.1.1-2026-12-18.3", workspaceName: "Probe Biz", slug: biz, timeZone: "UTC" },
  });
  check("claim with wrong token is rejected", wrongToken.status === 401, `status=${wrongToken.status}`);

  for (const noticeVersion of [undefined, "1.1.1-2026-12-18.2"]) {
    const incomplete = await req("POST", "/api/install/claim", {
      cookie: owner.cookie, body: { token: INSTALL_TOKEN, workspaceName: "Notice check", noticeVersion },
    });
    check(noticeVersion ? "stale notice refused" : "missing notice refused", incomplete.status === 400);
  }

  // 3. Legitimate claim succeeds exactly once.
  const claim = await req("POST", "/api/install/claim", {
    cookie: owner.cookie,
    body: { token: INSTALL_TOKEN, noticeVersion: "1.1.1-2026-12-18.3", workspaceName: "Probe Biz", slug: biz, phoneE164: "+19025550177", timeZone: "UTC" },
  });
  check("legitimate claim succeeds", claim.status === 200, `status=${claim.status} ${claim.text.slice(0, 160)}`);

  const replay = await req("POST", "/api/install/claim", {
    cookie: outsider.cookie,
    body: { token: INSTALL_TOKEN, noticeVersion: "1.1.1-2026-12-18.3", workspaceName: "Hijack Biz", slug: `${biz}-hijack`, timeZone: "UTC" },
  });
  check("bootstrap replay by a second user is rejected", replay.status === 409 || replay.status === 401, `status=${replay.status}`);

  const bq = `?business=${biz}`;

  // 4. Tenant isolation on settings.
  const ownerSettings = await req("GET", `/api/business/settings${bq}`, { cookie: owner.cookie });
  check("owner can read own settings", ownerSettings.status === 200 && ownerSettings.json?.role === "owner", `status=${ownerSettings.status} role=${ownerSettings.json?.role}`);

  const outsiderSettings = await req("GET", `/api/business/settings${bq}`, { cookie: outsider.cookie });
  check("non-member cannot read another business' settings", outsiderSettings.status === 403 || outsiderSettings.status === 404, `status=${outsiderSettings.status}`);

  const anonSettings = await req("GET", `/api/business/settings${bq}`);
  check("unauthenticated settings read is rejected", anonSettings.status === 401, `status=${anonSettings.status}`);

  // 5. Invites: create -> claim once -> replay and revoke fail.
  const inviteRes = await req("POST", `/api/business/members${bq}`, {
    cookie: owner.cookie,
    body: { action: "invite", email: member.email, role: "member" },
  });
  const inviteToken = inviteRes.json?.invite?.token;
  check("owner can create an invite", inviteRes.status === 200 && typeof inviteToken === "string" && inviteToken.length >= 32, `status=${inviteRes.status}`);

  const claimInvite = await req("POST", "/api/invite/claim", { cookie: member.cookie, body: { token: inviteToken } });
  check("invited member can claim once", claimInvite.status === 200 && claimInvite.json?.role === "member", `status=${claimInvite.status} role=${claimInvite.json?.role}`);

  const replayInvite = await req("POST", "/api/invite/claim", { cookie: outsider.cookie, body: { token: inviteToken } });
  check("invite replay by another user is rejected", replayInvite.status >= 400, `status=${replayInvite.status}`);

  const invite2Res = await req("POST", `/api/business/members${bq}`, {
    cookie: owner.cookie,
    body: { action: "invite", role: "member" },
  });
  const invite2 = invite2Res.json?.invite;
  await req("POST", `/api/business/members${bq}`, { cookie: owner.cookie, body: { action: "revoke", inviteId: invite2?.id } });
  const revokedClaim = await req("POST", "/api/invite/claim", { cookie: outsider.cookie, body: { token: invite2?.token } });
  check("revoked invite cannot be claimed", revokedClaim.status >= 400, `status=${revokedClaim.status}`);

  // 6. Role enforcement: plain member cannot configure telecom or export.
  const memberPatch = await req("PATCH", `/api/business/settings${bq}`, {
    cookie: member.cookie,
    body: { voiceMode: "in_app" },
  });
  check("member cannot change voice/telecom settings", memberPatch.status === 403, `status=${memberPatch.status}`);

  const memberExport = await req("GET", `/api/export?business=${biz}&type=contacts`, { cookie: member.cookie });
  check("member without export permission cannot export", memberExport.status === 403, `status=${memberExport.status}`);

  const memberSettings = await req("GET", `/api/business/settings${bq}`, { cookie: member.cookie });
  check("member can read own workspace settings", memberSettings.status === 200, `status=${memberSettings.status}`);

  // 7. Cron endpoint requires the secret.
  const cronNoSecret = await req("POST", "/api/cron/tick", { body: {} });
  check("cron tick without secret is rejected", cronNoSecret.status === 401, `status=${cronNoSecret.status}`);
  const cronWrong = await req("POST", "/api/cron/tick", { headers: { authorization: "Bearer wrong-secret" }, body: {} });
  check("cron tick with wrong secret is rejected", cronWrong.status === 401, `status=${cronWrong.status}`);

  // 8. Webhook forgery: unsigned inbound SMS must not create a message.
  const forged = await req("POST", "/api/twilio/inbound", {
    form: { From: "+19025550100", To: "+19025550177", Body: "forged probe", MessageSid: `SM${randomUUID().replace(/-/g, "")}` },
  });
  check("unsigned Twilio webhook is rejected", forged.status === 403 || forged.status === 400, `status=${forged.status}`);

  // 9. Private media IDOR: seed rows, then try cross-workspace reads.
  const { Pool } = await import("pg");
  const pool = new Pool({ connectionString: DATABASE_URL, max: 1 });
  try {
    const bizRow = await pool.query("SELECT id FROM businesses WHERE slug = $1", [biz]);
    const businessId = bizRow.rows[0]?.id;
    if (!businessId) throw new Error("seed: business not found");
    const conversationId = randomUUID();
    const messageId = randomUUID();
    const attachmentId = randomUUID();
    const voicemailId = randomUUID();
    await pool.query(
      "INSERT INTO conversations(id, business_id, remote_phone_e164, created_at, updated_at) VALUES($1,$2,$3,now(),now())",
      [conversationId, businessId, "+19025550100"],
    );
    await pool.query(
      "INSERT INTO messages(id, conversation_id, business_id, direction, body, provider_status, num_media, media, created_at) VALUES($1,$2,$3,'inbound','seeded probe message','received',1,$4::jsonb,now())",
      [messageId, conversationId, businessId, JSON.stringify([{ attachmentId }])],
    );
    await pool.query(
      "INSERT INTO attachments(id, conversation_id, business_id, user_id, content_type, data, created_at) VALUES($1,$2,$3,$4,'text/plain','c2VlZGVkLXByb2Jl',now())",
      [attachmentId, conversationId, businessId, owner.userId ?? owner.email],
    );
    await pool.query(
      "INSERT INTO voicemails(id, business_id, from_e164, recording_sid, created_at, updated_at) VALUES($1,$2,'+19025550100','REprobe0000000000000000000000000',now(),now())",
      [voicemailId, businessId],
    );

    const outsiderMedia = await req("GET", `/api/messages/${messageId}/media/0${bq}`, { cookie: outsider.cookie });
    check("outsider cannot read another workspace's attachment", outsiderMedia.status === 403 || outsiderMedia.status === 404, `status=${outsiderMedia.status}`);

    const ownerMedia = await req("GET", `/api/messages/${messageId}/media/0${bq}`, { cookie: owner.cookie });
    check("owner can read own attachment (control)", ownerMedia.status === 200, `status=${ownerMedia.status}`);

    const outsiderVm = await req("GET", `/api/voicemails/${voicemailId}/audio${bq}`, { cookie: outsider.cookie });
    check("outsider cannot stream another workspace's voicemail", outsiderVm.status === 403 || outsiderVm.status === 404, `status=${outsiderVm.status}`);

    const ownerVm = await req("GET", `/api/voicemails/${voicemailId}/audio${bq}`, { cookie: owner.cookie });
    check("owner voicemail request passes authorization (upstream may fail with dummy creds)", ![403, 404, 401].includes(ownerVm.status), `status=${ownerVm.status}`);

    const outsiderThread = await req("GET", `/api/conversations/${conversationId}${bq}`, { cookie: outsider.cookie });
    check("outsider cannot read another workspace's conversation", outsiderThread.status === 403 || outsiderThread.status === 404, `status=${outsiderThread.status}`);
  } finally {
    await pool.end();
  }

  // 9b. MFA enforcement: after enabling TOTP, a fresh password sign-in must
  // not yield a usable session until the second factor verifies.
  const enableRes = await req("POST", "/api/auth/two-factor/enable", {
    cookie: owner.cookie,
    body: { password: "Probe-Password-123!" },
  });
  const totpUri = enableRes.json?.totpURI || "";
  const totpSecret = new URLSearchParams(totpUri.split("?")[1] || "").get("secret") || "";
  check("owner can enroll TOTP", enableRes.status === 200 && totpSecret.length >= 16, `status=${enableRes.status}`);

  if (totpSecret) {
    const verifyRes = await req("POST", "/api/auth/two-factor/verify-totp", {
      cookie: owner.cookie,
      body: { code: totpCode(totpSecret) },
    });
    check("TOTP enrollment verifies with a valid code", verifyRes.status === 200, `status=${verifyRes.status}`);

    const freshSignIn = await req("POST", "/api/auth/sign-in/email", {
      body: { email: owner.email, password: "Probe-Password-123!" },
    });
    const pendingCookie = freshSignIn.cookie;
    const sessionProbe = await req("GET", "/api/business/settings" + bq, { cookie: pendingCookie });
    check(
      "fresh sign-in is challenged for the second factor (no usable session yet)",
      freshSignIn.json?.twoFactorRedirect === true || sessionProbe.status === 401 || sessionProbe.status === 403,
      `signIn=${freshSignIn.status} twoFactorRedirect=${freshSignIn.json?.twoFactorRedirect} settings=${sessionProbe.status}`,
    );

    const wrongCode = await req("POST", "/api/auth/two-factor/verify-totp", {
      cookie: pendingCookie,
      body: { code: "000000" },
    });
    check("wrong TOTP code is rejected", wrongCode.status >= 400, `status=${wrongCode.status}`);

    const goodCode = await req("POST", "/api/auth/two-factor/verify-totp", {
      cookie: pendingCookie,
      body: { code: totpCode(totpSecret) },
    });
    const authedCookie = goodCode.cookie || pendingCookie;
    const afterMfa = await req("GET", "/api/business/settings" + bq, { cookie: authedCookie });
    check("valid TOTP completes sign-in", goodCode.status === 200 && afterMfa.status === 200, `verify=${goodCode.status} settings=${afterMfa.status}`);
  }

  // 10. Cron with the real secret succeeds (after forgery checks).
  const cronOk = await req("POST", "/api/cron/tick", { headers: { authorization: `Bearer ${CRON_SECRET}` }, body: {} });
  check("cron tick with correct secret succeeds", cronOk.status === 200, `status=${cronOk.status}`);

  const failed = results.filter((r) => !r.pass);
  console.log(`\n${results.length - failed.length}/${results.length} probes passed.`);
  if (failed.length > 0) {
    console.log("Failing:");
    for (const f of failed) console.log(`  - ${f.name}${f.detail ? ` (${f.detail})` : ""}`);
    process.exit(1);
  }
}

main().catch((error) => {
  console.error(`Probe run aborted: ${error instanceof Error ? error.message : error}`);
  process.exit(2);
});
