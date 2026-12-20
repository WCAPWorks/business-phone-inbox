import { getAppSession } from "@/lib/auth/session";
import { listMemberships, operatorCallingStatus, getOperatorVoiceProfile, provisionUserAccess } from "@/lib/business/access";
import { getEnv, isAllowlistedEmail, isMockSendAllowed } from "@/lib/env";
import { getRuntimeTelecomConfig } from "@/lib/twilio/runtime-config";
import { unreadConversationCount } from "@/lib/messages/queries";
import { noStoreJson } from "@/lib/security/origin";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const session = await getAppSession();
  if (!session) return noStoreJson({ user: null }, 401);
  const allowed = isAllowlistedEmail(session.user.email);
  // Generic shape on 403: do not reflect the profile back to non-allowlisted callers.
  if (!allowed) return noStoreJson({ user: null, allowed: false }, 403);
  await provisionUserAccess(session.user);
  const env = getEnv();
  const [memberships, operatorProfile, runtimeConfig] = await Promise.all([
    listMemberships(session.user.id),
    getOperatorVoiceProfile(session.user.id),
    getRuntimeTelecomConfig(),
  ]);
  const requested = new URL(request.url).searchParams.get("business");
  const active = memberships.find((item) => item.business.slug === requested) ?? memberships[0] ?? null;
  const unreadCount = active ? await unreadConversationCount(session.user.id, active.businessId) : 0;
  const operator = operatorCallingStatus(operatorProfile);
  return noStoreJson({
    user: session.user,
    allowed: true,
    unreadCount,
    workspaces: memberships.map((item) => ({
      id: item.business.id,
      slug: item.business.slug,
      name: item.business.name,
      role: item.role,
      accentColor: item.business.accentColor ?? "#0e7c5b",
      updatedAt: item.business.updatedAt instanceof Date
        ? item.business.updatedAt.toISOString()
        : item.business.updatedAt ?? null,
    })),
    operator,
    flags: {
      liveSend: runtimeConfig.liveSendEnabled,
      mockSend: isMockSendAllowed(env),
      allowNewOutbound: runtimeConfig.allowNewOutbound,
      voiceEnabled: runtimeConfig.voiceEnabled,
      telecomSource: runtimeConfig.source,
      maxSegments: env.MAX_SMS_SEGMENTS_PER_MESSAGE,
      vapidPublicKey: env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ?? null,
    },
  });
}
