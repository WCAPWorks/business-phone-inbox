import { NextResponse } from "next/server";
import { APP_VERSION } from "@/lib/constants";
import { getAppSession } from "@/lib/auth/session";
import { listMemberships } from "@/lib/business/access";
import { roleHasPermission } from "@/lib/business/permissions";
import { getEnv } from "@/lib/env";
import { fetchLatestRelease, updateIsAvailable } from "@/lib/version-check";

/**
 * Software-updates status for Settings. Owners/admins only.
 *
 * Default (OBP_CHECK_FOR_UPDATES unset/false): returns the installed version
 * and makes no outbound request at all. When enabled, asks GitHub for the
 * newest public release version (public metadata only; nothing about this
 * installation is sent) and reports whether an update exists. Never installs
 * anything. See docs/RELEASING.md.
 */
export async function GET() {
  const session = await getAppSession();
  if (!session) {
    return NextResponse.json({ error: "Sign-in required." }, { status: 401 });
  }

  const memberships = await listMemberships(session.user.id);
  const isOperator = memberships.some((membership) =>
    roleHasPermission(membership.role, "manage_workspace"),
  );
  if (!isOperator) {
    return NextResponse.json(
      { error: "Only business owners and administrators can check for software updates." },
      { status: 403 },
    );
  }

  const env = getEnv();
  if (!env.CHECK_FOR_UPDATES) {
    return NextResponse.json({ enabled: false, current: APP_VERSION });
  }

  const latest = await fetchLatestRelease(env.UPDATE_REPOSITORY);
  return NextResponse.json({
    enabled: true,
    current: APP_VERSION,
    latest: latest?.version ?? null,
    releaseUrl: latest?.url ?? null,
    updateAvailable: updateIsAvailable(APP_VERSION, latest?.version ?? null),
  });
}
