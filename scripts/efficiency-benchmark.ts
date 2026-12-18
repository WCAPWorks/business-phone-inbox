/** Synthetic only: never loads .env files or connects to Neon/Twilio. */
import { writeFileSync } from "node:fs";
async function main() {
Object.assign(process.env, { NODE_ENV: "test" });
process.env.DB_DRIVER = "pglite";
delete process.env.PGLITE_DATA_DIR;
process.env.TWILIO_LIVE_SEND_ENABLED = "false";
process.env.ALLOW_MOCK_SEND = "true";
process.env.ALLOWED_USER_EMAILS = "bench@example.test";
process.env.VOICE_OPERATOR_CALLBACKS = "{}";
process.env.SMS_RATE_LIMIT_PER_USER_PER_MINUTE = "1000";
process.env.SMS_RATE_LIMIT_PER_RECIPIENT_PER_MINUTE = "1000";
process.env.VOICE_RATE_LIMIT_PER_USER_PER_MINUTE = "1000";
process.env.VOICE_RATE_LIMIT_PER_USER_PER_HOUR = "1000";
process.env.VOICE_RATE_LIMIT_GLOBAL_PER_DAY = "1000";
process.env.VOICE_RATE_LIMIT_PER_RECIPIENT_PER_MINUTE = "1000";
const { getDb } = await import("../lib/db");
const queries = await import("../lib/messages/queries");
const { listInbox, unreadConversationCount, getConversation, listMessages, markRead } = queries;
const { provisionUserAccess, requireBusinessMembership } = await import("../lib/business/access");
const { DETAILING_BUSINESS_ID: businessId, DETAILING_SLUG: slug } = await import("../lib/business/ids");
const { newId } = await import("../lib/crypto");
const { conversations, messages, businessMemberships } = await import("../db/schema");
const db = await getDb();
const now = new Date("2026-11-08T12:00:00Z");
const userId = "bench-user";
await db.insert(businessMemberships).values({ id: newId(), businessId, userId, role: "owner", status: "active", createdAt: now, updatedAt: now });
const contacts = Array.from({ length: 2000 }, (_, i) => ({ id: newId(), businessId, remotePhoneE164: `+1902${String(1000000 + i)}`, displayName: `Synthetic ${i}`, lastMessagePreview: "A realistic synthetic preview for an operator inbox", lastMessageAt: new Date(now.getTime() - i * 60000), lastMessageDirection: "inbound", createdAt: now, updatedAt: now }));
await db.insert(conversations).values(contacts);
const conversationId = contacts[0].id;
await db.insert(messages).values(Array.from({ length: 100 }, (_, i) => ({ id: newId(), businessId, conversationId, body: "Synthetic communication. ".repeat(12), direction: "inbound", providerStatus: "received", createdAt: new Date(now.getTime() - (99 - i) * 1000) })));
// Instrument actual PGlite driver results, including driver array mode.
type Result = { rows: unknown[]; affectedRows?: number };
const client = (db as unknown as { $client: { query: (...args: unknown[]) => Promise<Result> } }).$client;
const original = client.query.bind(client);
// Synthetic audit triggers count real tuple mutations, including writes made by
// revision/rate-reservation triggers/functions that driver row counts omit.
try {
await original(`CREATE TEMP TABLE efficiency_mutations (relation text, operation text)`);
await original(`CREATE FUNCTION pg_temp.efficiency_audit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN INSERT INTO efficiency_mutations VALUES(TG_TABLE_NAME, TG_OP); RETURN NULL; END; $$;`);
for (const table of ["conversations", "conversation_reads", "messages", "business_memberships", "business_membership_invites", "operator_voice_profiles", "user_workspace_preferences", "rate_limit_events", "send_requests", "campaign_recipients", "calls"]) {
  await original(`CREATE TRIGGER efficiency_audit AFTER INSERT OR UPDATE OR DELETE ON ${table} FOR EACH ROW EXECUTE FUNCTION pg_temp.efficiency_audit()`);
}
let metrics = { sqlCalls: 0, rows: 0, resultBytes: 0, affectedRows: 0, exceptions: 0 };
client.query = async (...args) => {
  metrics.sqlCalls++;
  try {
    const result = await original(...args);
    metrics.rows += result.rows.length;
    metrics.resultBytes += Buffer.byteLength(JSON.stringify(result.rows));
    if (/^\s*(insert|update|delete|with)/i.test(String(args[0]))) metrics.affectedRows += result.affectedRows ?? 0;
    return result;
  } catch (error) { metrics.exceptions++; throw error; }
};
const results: Record<string, unknown> = {};
async function sample(name: string, action: () => Promise<unknown>, iterations = 20) {
  await action(); // warm caches/first read receipt outside measured interval
  await original("TRUNCATE efficiency_mutations");
  metrics = { sqlCalls: 0, rows: 0, resultBytes: 0, affectedRows: 0, exceptions: 0 };
  const durations: number[] = [];
  for (let i = 0; i < iterations; i++) {
    const start = performance.now(); await action(); durations.push(performance.now() - start);
  }
  durations.sort((a,b) => a-b);
  const writes = await original("SELECT relation, operation, count(*)::int AS n FROM efficiency_mutations GROUP BY relation, operation ORDER BY relation, operation");
  results[name] = { iterations, ...metrics, rowMutations: writes.rows, p50Ms: durations[Math.floor(iterations * .5)], p95Ms: durations[Math.floor(iterations * .95)] };
}
async function guard() { await provisionUserAccess({ id: userId, email: "bench@example.test" }); await requireBusinessMembership({ userId, slug }); }
await sample("activeInbox", async () => { await guard(); await listInbox({ businessId, userId }); await unreadConversationCount(userId, businessId); });
await sample("searchInbox", async () => { await guard(); await listInbox({ businessId, userId, query: "Synthetic 1999" }); await unreadConversationCount(userId, businessId); });
let revision: string | undefined;
let refreshCount = 0;
await sample("activeThread", async () => {
  await guard(); const conversation = queries.getThreadState ? await queries.getThreadState(businessId, conversationId, userId) : await getConversation(businessId, conversationId);
  if (!conversation) throw new Error("Missing fixture");
  // After revision support is implemented, mirror the conditional GET path.
  const next = "messageRevision" in conversation ? `${conversation.messageRevision}:${conversation.updatedAt.toISOString()}` : undefined;
  if (!next || next !== revision) await listMessages({ businessId, businessSlug: slug, conversationId,
    after: !next && ++refreshCount % 5 !== 0 ? now : null });
  if (!("lastReadAt" in conversation) || queries.needsReadAdvance(conversation)) await markRead(userId, businessId, conversationId, conversation.lastMessageAt);
  revision = next;
});
await sample("workspaceNavigation", async () => { const { rememberWorkspace } = await import("../lib/business/access"); await guard(); await rememberWorkspace(userId, businessId); });
const { assertSendRateLimit, assertVoiceRateLimit } = await import("../lib/security/rate-limit");
await sample("smsRateReservation", () => assertSendRateLimit(userId, conversationId));
await sample("voiceRateReservation", () => assertVoiceRateLimit(userId, conversationId));
const { applyStatusCallback } = await import("../lib/messages/status-callback");
const { handleInboundSms } = await import("../lib/messages/inbound");
const { DETAILING_PHONE_E164 } = await import("../lib/business/ids");
let incoming = 0;
await sample("incomingMessage", () => handleInboundSms({ From: "+19025559998", To: DETAILING_PHONE_E164,
  MessageSid: `SMsynthetic${incoming++}`, Body: "Synthetic incoming communication" }));
let callback = 0;
const statusIds = Array.from({ length: 21 }, (_, i) => `SMcallback${i}`);
await db.insert(messages).values(statusIds.map((twilioSid) => ({ id: newId(), businessId, conversationId,
  direction: "outbound", body: "Synthetic callback fixture", twilioSid, providerStatus: "queued", createdAt: now })));
await sample("statusCallbackCycle", async () => {
  const sid = statusIds[callback++];
  for (const status of ["sent", "delivered", "delivered"]) await applyStatusCallback({ MessageSid: sid, MessageStatus: status });
});
const { campaigns, campaignRecipients } = await import("../db/schema");
const campaignId = newId();
await db.insert(campaigns).values({ id: campaignId, businessId, name: "Synthetic", createdAt: now, updatedAt: now });
await db.insert(campaignRecipients).values(Array.from({ length: 21 }, (_, i) => ({ id: newId(), campaignId,
  phoneE164: `+1902555${String(i).padStart(4, "0")}`, cohort: "synthetic", templateKey: "synthetic",
  eligibility: "ready", sendStatus: "pending", createdAt: now, updatedAt: now })));
const { claimNextRecipient } = await import("../lib/campaigns/sender");
await sample("campaignClaim", () => claimNextRecipient(campaignId));
const { calls } = await import("../db/schema");
const { applyVoiceStatusCallback } = await import("../lib/voice/status");
const callSids = Array.from({ length: 21 }, (_, i) => `CAsynthetic${i}`);
await db.insert(calls).values(callSids.map((twilioParentSid) => ({ id: newId(), businessId, conversationId,
  clientCallId: newId(), twilioParentSid, remotePhoneE164: "+19025559997", status: "ringing", createdAt: now, updatedAt: now })));
let voiceCallback = 0;
await sample("voiceCallbackCycle", async () => {
  const CallSid = callSids[voiceCallback++];
  for (const CallStatus of ["in-progress", "in-progress", "completed"]) await applyVoiceStatusCallback({ CallSid, CallStatus });
});
results.fixture = { conversations: contacts.length, messages: 100, messageBodyBytes: Buffer.byteLength("Synthetic communication. ".repeat(12)), engine: "PGlite PostgreSQL, warm, local WASM with identical synthetic mutation-audit triggers; excludes HTTP/auth provider/cold starts", closedTabsClientRequests: 0 };
const target = process.argv[2] ?? "docs/efficiency/baseline.json";
writeFileSync(target, JSON.stringify(results, null, 2) + "\n");
console.log(JSON.stringify(results, null, 2));
} finally { await (client as unknown as { close(): Promise<void> }).close(); }

}
main().catch((error) => { console.error(error); process.exitCode = 1; });
