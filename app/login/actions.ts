"use server";

import { cookies } from "next/headers";
import { and, eq } from "drizzle-orm";
import { pushSubscriptions } from "@/db/schema";
import { getDb } from "@/lib/db";
import { PUSH_DEVICE_COOKIE, parsePushDeviceId } from "@/lib/push/registration";
import { TEST_SESSION_COOKIE } from "@/lib/constants";
import { getAppSession } from "@/lib/auth/session";
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { getBetterAuth } from "@/lib/auth/better-auth-server";
import { getEnv } from "@/lib/env";
import { isAllowlistedEmail } from "@/lib/env";

export async function assertAllowlistedEmail(email: string) {
  const normalized = email.trim().toLowerCase();
  if (!normalized) return { error: "Enter your email." };
  if (!isAllowlistedEmail(normalized)) {
    return { error: "This account is not authorized for Business Phone Inbox." };
  }
  return { error: "", email: normalized };
}

export async function signOutAction() {
  const jar = await cookies();
  const deviceId = parsePushDeviceId(jar.get(PUSH_DEVICE_COOKIE)?.value);
  const session = await getAppSession();
  if (deviceId && session) {
    const db = await getDb();
    await db.delete(pushSubscriptions).where(and(eq(pushSubscriptions.id, deviceId), eq(pushSubscriptions.userId, session.user.id)));
  }
  jar.delete(PUSH_DEVICE_COOKIE);
  jar.delete(TEST_SESSION_COOKIE);
  // Test sessions end by clearing the test cookie below; BA sessions are
  // revoked server-side so the cookie cannot be replayed.
  if (getEnv().BETTER_AUTH_SECRET) {
    try {
      const auth = await getBetterAuth();
      const response = await auth.api.signOut({ headers: await headers(), asResponse: true });
      for (const setCookie of response.headers.getSetCookie()) {
        const [pair] = setCookie.split(";");
        const eq = pair.indexOf("=");
        if (eq > 0) jar.set(pair.slice(0, eq).trim(), "", { path: "/", maxAge: 0 });
      }
    } catch {
      // No active BA session (test-auth or already signed out): the test
      // cookie clear below still completes sign-out.
    }
  }
  redirect("/login");
}
