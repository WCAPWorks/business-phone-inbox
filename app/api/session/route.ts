import { getAppSession } from "@/lib/auth/session";
import { listMemberships, operatorCallingStatus, getOperatorVoiceProfile, provisionUserAccess } from "@/lib/business/access";
import { getEnv, isAllowlistedEmail, isLiveSendEnabled, isMockSendAllowed } from "@/lib/env";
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
  const memberships = await listMemberships(session.user.id);
  const requested = new URL(request.url).searchParams.get("business");
  const active = memberships.find((item) => item.business.slug === requested) ?? memberships[0] ?? null;
  const unreadCount = active ? await unreadConversationCount(session.user.id, active.businessId) : 0;
  const operator = operatorCallingStatus(await getOperatorVoiceProfile(session.user.id));
  return noStoreJson({
    user: session.user,
    allowed: true,
    unreadCount,
    workspaces: memberships.map((item) => ({ id: item.business.id, slug: item.business.slug, name: item.business.name, role: item.role })),
    operator,
    flags: {
      liveSend: isLiveSendEnabled(env),
      mockSend: isMockSendAllowed(env),
      allowNewOutbound: env.ALLOW_NEW_OUTBOUND,
      maxSegments: env.MAX_SMS_SEGMENTS_PER_MESSAGE,
      vapidPublicKey: env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ?? null,
    },
  });
}
