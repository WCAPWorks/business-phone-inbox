import { and, eq } from "drizzle-orm";
import { pushSubscriptions } from "@/db/schema";
import { getDb } from "@/lib/db";
import { cookies } from "next/headers";
import { withUserJson } from "@/lib/api/guard";
import { savePushSubscription } from "@/lib/push/notify";
import { pushConfiguration } from "@/lib/push/config";
import { PUSH_DEVICE_COOKIE, parsePushDeviceId, subscriptionSchema } from "@/lib/push/registration";
import { sha256Hex } from "@/lib/crypto";
import { globalUnreadCount } from "@/lib/messages/queries";
import { noStoreJson } from "@/lib/security/origin";
import { logWarn } from "@/lib/logging";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return withUserJson(request, async (user) => {
    const configuration = pushConfiguration();
    const deviceId = parsePushDeviceId((await cookies()).get(PUSH_DEVICE_COOKIE)?.value);
    const db = await getDb();
    const [device] = deviceId ? await db.select({ status: pushSubscriptions.lastDeliveryStatus, userId: pushSubscriptions.userId }).from(pushSubscriptions)
      .where(eq(pushSubscriptions.id, deviceId)).limit(1) : [];
    // A removed endpoint (410/404) must be replaced at the browser too.
    const resetSubscription = Boolean(deviceId && (!device || device.userId === user.id && (device.status === 401 || device.status === 403)));
    return noStoreJson({ configured: Boolean(configuration), publicKey: configuration?.publicKey ?? null,
      unreadCount: await globalUnreadCount(user.id), resetSubscription });
  });
}

export async function POST(request: Request) {
  return withUserJson(request, async (user) => {
    if (!pushConfiguration()) {
      logWarn("push.registration_failed", { category: "configuration" });
      return noStoreJson({ error: "Push configuration needs repair.", code: "PUSH_CONFIGURATION" }, 503);
    }
    const parsed = subscriptionSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return noStoreJson({ error: "Invalid subscription." }, 400);
    const saved = await savePushSubscription({ userId: user.id, endpoint: parsed.data.endpoint,
      p256dh: parsed.data.keys.p256dh, auth: parsed.data.keys.auth, userAgent: request.headers.get("user-agent") });
    const jar = await cookies();
    const previousId = parsePushDeviceId(jar.get(PUSH_DEVICE_COOKIE)?.value);
    if (previousId && previousId !== saved.id) {
      const db = await getDb();
      await db.delete(pushSubscriptions).where(and(eq(pushSubscriptions.id, previousId), eq(pushSubscriptions.userId, user.id)));
    }
    // Device-specific logout works even if JS, permission or PushManager fails.
    jar.set(PUSH_DEVICE_COOKIE, saved.id, { httpOnly: true, sameSite: "strict",
      secure: new URL(request.url).protocol === "https:", path: "/", maxAge: 60 * 60 * 24 * 365 });
    return noStoreJson({ ok: true, recipient: sha256Hex(user.id), unreadCount: await globalUnreadCount(user.id),
      deliveryProblem: saved.lastDeliveryStatus !== null && (saved.lastDeliveryStatus === 0 || saved.lastDeliveryStatus >= 400) });
  });
}
