/**
 * Optional read-only import of recent Twilio SMS history.
 * Default is --dry-run. Never calls Message Create. Never changes Voice.
 */
import twilio from "twilio";
import { and, eq } from "drizzle-orm";
import { conversations, messages } from "../db/schema";
import { resolveInboundBusinessByPhone } from "../lib/business/access";
import { getDb } from "../lib/db";
import { getEnv } from "../lib/env";
import { normalizeToE164 } from "../lib/phone";
import { previewText } from "../lib/time";
import { newId } from "../lib/crypto";

function arg(name: string) {
  return process.argv.includes(name);
}

async function main() {
  const apply = arg("--apply");
  const env = getEnv();
  if (!env.TWILIO_ACCOUNT_SID || !env.TWILIO_API_KEY_SID || !env.TWILIO_API_KEY_SECRET) {
    throw new Error("Twilio API key credentials required.");
  }
  const client = twilio(env.TWILIO_API_KEY_SID, env.TWILIO_API_KEY_SECRET, {
    accountSid: env.TWILIO_ACCOUNT_SID,
  });
  const businessNumber = env.TWILIO_PHONE_NUMBER;
  const inbound = await client.messages.list({ to: businessNumber, limit: 200 });
  const outbound = await client.messages.list({ from: businessNumber, limit: 200 });
  const all = [...inbound, ...outbound].filter((item) => item.sid);
  const unique = new Map(all.map((item) => [item.sid, item]));
  console.log(`Found ${unique.size} Twilio messages involving the configured number.`);
  console.log(apply ? "Applying import." : "Dry run. Re-run with --apply to write.");
  if (!apply) return;

  const db = await getDb();
  const destination = await resolveInboundBusinessByPhone(businessNumber);
  let imported = 0;
  let skipped = 0;
  for (const item of unique.values()) {
    const direction = item.from === businessNumber ? "outbound" : "inbound";
    const remote = direction === "inbound" ? item.from : item.to;
    const phone = normalizeToE164(remote) ?? remote;
    const existingConv = await db
      .select()
      .from(conversations)
      .where(and(eq(conversations.businessId, destination.business.id), eq(conversations.remotePhoneE164, phone)))
      .limit(1);
    let conversationId = existingConv[0]?.id;
    if (!conversationId) {
      conversationId = newId();
      await db.insert(conversations).values({
        id: conversationId,
        businessId: destination.business.id,
        remotePhoneE164: phone,
        lastMessagePreview: previewText(item.body ?? ""),
        lastMessageDirection: direction,
        lastMessageAt: item.dateSent ?? item.dateCreated ?? new Date(),
        createdAt: item.dateCreated ?? new Date(),
        updatedAt: new Date(),
      });
    }
    try {
      await db.insert(messages).values({
        id: newId(),
        businessId: destination.business.id,
        conversationId,
        direction,
        body: item.body ?? "",
        twilioSid: item.sid,
        providerStatus: item.status,
        numSegments: item.numSegments ? Number(item.numSegments) : null,
        errorCode: item.errorCode != null ? String(item.errorCode) : null,
        createdAt: item.dateCreated ?? new Date(),
        providerCreatedAt: item.dateCreated ?? null,
        sentAt: item.dateSent ?? null,
        numMedia: 0,
      });
      imported += 1;
    } catch {
      skipped += 1;
    }
  }
  console.log(`Imported ${imported}. Skipped ${skipped} duplicates.`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : "Import failed");
  process.exit(1);
});
