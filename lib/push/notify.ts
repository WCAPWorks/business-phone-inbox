import { sendNotification } from "web-push";
import { and, eq, inArray, or } from "drizzle-orm";
import { businessMemberships, businesses, pushSubscriptions } from "@/db/schema";
import { getDb } from "@/lib/db";
import { pushConfiguration } from "@/lib/push/config";
import { sha256Hex } from "@/lib/crypto";
import { logInfo, logWarn } from "@/lib/logging";
import { workspacePath } from "@/lib/business/paths";
import { globalUnreadCount } from "@/lib/messages/queries";

type PushPayload = {
  title: string;
  body: string;
  url: string;
  unreadCount: number;
  kind: "inbound" | "outbound" | "voicemail";
  conversationId?: string;
  tag?: string;
};

async function broadcastToSubs(
  businessId: string,
  subs: Array<{ id?: string; endpoint: string; p256dh: string; auth: string; userId: string }>,
  build: (unread: number) => PushPayload,
) {
  const db = await getDb();
  // One inbox scan per operator, not per device: several subscriptions usually
  // share the same user id.
  const unreadByUser = new Map<string, Promise<number>>();
  async function unreadFor(userId: string) {
    const cached = unreadByUser.get(userId);
    if (cached !== undefined) return cached;
    const unread = globalUnreadCount(userId);
    unreadByUser.set(userId, unread);
    return unread;
  }
  // Bound provider and database concurrency across multiple devices.
  for (let offset = 0; offset < subs.length; offset += 8) await Promise.all(
    subs.slice(offset, offset + 8).map(async (sub) => {
      const fields = { businessId, subscriptionId: sub.id };
      try {
        const unread = await unreadFor(sub.userId);
        const payload = JSON.stringify({ ...build(unread), recipient: sha256Hex(sub.userId) });
        for (let attempt = 1; attempt <= 2; attempt++) {
          // Recheck ownership and membership before every attempt, including retries.
          const [eligible] = await db.select({ id: pushSubscriptions.id }).from(pushSubscriptions)
            .innerJoin(businessMemberships, and(eq(businessMemberships.userId, pushSubscriptions.userId),
              eq(businessMemberships.businessId, businessId), eq(businessMemberships.status, "active")))
            .where(and(eq(pushSubscriptions.endpoint, sub.endpoint), eq(pushSubscriptions.userId, sub.userId),
              eq(pushSubscriptions.auth, sub.auth), eq(pushSubscriptions.p256dh, sub.p256dh))).limit(1);
          if (!eligible) { logInfo("push.skipped", { ...fields, category: "access_or_owner_changed" }); return; }
          try {
            await sendNotification(
              { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, payload,
              { TTL: 3600, urgency: "high", timeout: 5000 },
            );
            await db.update(pushSubscriptions).set({ lastDeliveryStatus: 202, lastDeliveryAt: new Date() })
              .where(and(eq(pushSubscriptions.endpoint, sub.endpoint), eq(pushSubscriptions.userId, sub.userId), eq(pushSubscriptions.auth, sub.auth)))
              .catch(() => logWarn("push.health_update_failed", { ...fields, category: "database", accepted: true }));
            logInfo("push.accepted", { ...fields, attempt });
            return;
          } catch (error) {
            const status = (error as { statusCode?: number }).statusCode;
            const invalid = status === 404 || status === 410;
            const transient = !status || status === 429 || status >= 500;
            logWarn("push.send_failed", { ...fields, status, attempt,
              category: invalid ? "expired" : transient ? "transient" : "configuration_or_rejected", final: !transient || attempt === 2 });
            if (!invalid) await db.update(pushSubscriptions).set({ lastDeliveryStatus: status ?? 0, lastDeliveryAt: new Date() })
              .where(and(eq(pushSubscriptions.endpoint, sub.endpoint), eq(pushSubscriptions.userId, sub.userId), eq(pushSubscriptions.auth, sub.auth)))
              .catch(() => logWarn("push.health_update_failed", { ...fields, category: "database" }));
            if (invalid) {
              await db.delete(pushSubscriptions).where(and(eq(pushSubscriptions.endpoint, sub.endpoint),
                eq(pushSubscriptions.userId, sub.userId), eq(pushSubscriptions.auth, sub.auth)));
              logInfo("push.invalid_removed", fields);
            }
            if (!transient || attempt === 2) return;
            // Do not retry a long provider Retry-After within this invocation.
            const retryAfter = Number((error as { headers?: Record<string, string> }).headers?.["retry-after"]);
            if (retryAfter > 1) { logWarn("push.retry_deferred", { ...fields, category: "provider_backoff", final: true }); return; }
            await new Promise((resolve) => setTimeout(resolve, 250));
          }
        }
      } catch {
        logWarn("push.delivery_failed", { ...fields, category: "database_or_payload", final: true });
      }
    }),
  );
}

async function memberSubscriptions(businessId: string) {
  const db = await getDb();
  const members = await db
    .select({ userId: businessMemberships.userId })
    .from(businessMemberships)
    .where(and(eq(businessMemberships.businessId, businessId), eq(businessMemberships.status, "active")));
  const userIds = members.map((row) => row.userId);
  const subs = userIds.length ? await db.select().from(pushSubscriptions).where(inArray(pushSubscriptions.userId, userIds)) : [];
  logInfo("push.dispatch", { businessId, recipientCount: userIds.length, subscriptionCount: subs.length });
  if (userIds.length && !subs.length) logWarn("push.no_subscriptions", { businessId, recipientCount: userIds.length });
  return subs;
}

export async function notifyInbound(input: {
  businessId: string;
  businessSlug: string;
  conversationId: string;
  displayName: string | null;
  phone: string;
}) {
  if (!pushConfiguration()) { logWarn("push.configuration_missing", { businessId: input.businessId }); return; }
  const db = await getDb();
  const [business] = await db.select({ name: businesses.name }).from(businesses).where(eq(businesses.id, input.businessId)).limit(1);
  const businessName = business?.name ?? input.businessSlug;
  const subs = await memberSubscriptions(input.businessId);
  // Lock-screen privacy: push payloads transit provider infrastructure and
  // render on lock screens. Bodies stay generic; customer identity and
  // message content are only shown inside the authenticated app.
  await broadcastToSubs(input.businessId, subs, (unread) => ({
    title: `${businessName}, New Message`,
    body: "New message",
    url: workspacePath(input.businessSlug, `/c/${input.conversationId}`),
    unreadCount: unread,
    kind: "inbound",
    conversationId: input.conversationId,
    tag: `message:${input.conversationId}`,
  }));
}

/* Cross-device sync for sent replies: every operator EXCEPT the sender gets a
   push, so a reply sent from one phone appears on the other within seconds.
   (The sender's own device already shows it via its optimistic bubble and
   immediate refetch; polling is the fallback when push is unavailable.) */
export async function notifyOutbound(input: {
  businessId: string;
  businessSlug: string;
  conversationId: string;
  sentByUserId: string;
  sentByName: string;
  phone: string;
}) {
  if (!pushConfiguration()) { logWarn("push.configuration_missing", { businessId: input.businessId }); return; }
  const db = await getDb();
  const [business] = await db.select({ name: businesses.name }).from(businesses).where(eq(businesses.id, input.businessId)).limit(1);
  const subs = (await memberSubscriptions(input.businessId)).filter((sub) => sub.userId !== input.sentByUserId);
  if (subs.length === 0) return;
  await broadcastToSubs(input.businessId, subs, (unread) => ({
    title: `${business?.name ?? input.businessSlug}, Reply`,
    body: "New reply from a teammate",
    url: workspacePath(input.businessSlug, `/c/${input.conversationId}`),
    unreadCount: unread,
    kind: "outbound",
    conversationId: input.conversationId,
    tag: `message:${input.conversationId}`,
  }));
}

export async function notifyVoicemail(input: {
  businessId: string;
  businessSlug: string;
  conversationId: string | null;
  phone: string;
}) {
  if (!pushConfiguration()) { logWarn("push.configuration_missing", { businessId: input.businessId }); return; }
  const db = await getDb();
  const [business] = await db.select({ name: businesses.name }).from(businesses).where(eq(businesses.id, input.businessId)).limit(1);
  const subs = await memberSubscriptions(input.businessId);
  await broadcastToSubs(input.businessId, subs, (unread) => ({
    title: `${business?.name ?? input.businessSlug}, Voicemail`,
    body: "New voicemail",
    url: workspacePath(input.businessSlug, "/voicemails"),
    unreadCount: unread,
    kind: "voicemail",
    conversationId: input.conversationId ?? undefined,
    tag: `voicemail:new`,
  }));
}

export async function savePushSubscription(input: {
  userId: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  userAgent?: string | null;
}) {
  const db = await getDb();
  const now = new Date();
  const { newId } = await import("@/lib/crypto");
  const [saved] = await db.insert(pushSubscriptions).values({
    id: newId(), userId: input.userId, endpoint: input.endpoint, p256dh: input.p256dh, auth: input.auth,
    userAgent: input.userAgent ?? null, createdAt: now, lastSeenAt: now,
  }).onConflictDoUpdate({ target: pushSubscriptions.endpoint, set: {
    userId: input.userId, p256dh: input.p256dh, auth: input.auth,
    userAgent: input.userAgent ?? null, lastSeenAt: now,
  }, setWhere: or(eq(pushSubscriptions.userId, input.userId),
    and(eq(pushSubscriptions.p256dh, input.p256dh), eq(pushSubscriptions.auth, input.auth)))
  }).returning({ id: pushSubscriptions.id, lastDeliveryStatus: pushSubscriptions.lastDeliveryStatus });
  if (!saved) throw Object.assign(new Error("Subscription ownership could not be verified."), { status: 409 });
  logInfo("push.registration_healthy", { subscriptionId: saved.id });
  return saved;
}

export async function deletePushSubscription(endpoint: string, userId: string) {
  const db = await getDb();
  // Scoped by owner: one allowlisted user must not delete another's subscription.
  await db
    .delete(pushSubscriptions)
    .where(and(eq(pushSubscriptions.endpoint, endpoint), eq(pushSubscriptions.userId, userId)));
}
