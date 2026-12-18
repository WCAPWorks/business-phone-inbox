import { getBetterAuth } from "@/lib/auth/better-auth-server";
import { guardAuthEntry, isGuardedAuthEntryPath } from "@/lib/auth/entry-guard";
import { isAllowlistedEmail, isAllowlistConfigured } from "@/lib/env";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ path: string[] }> };

export async function GET(request: Request) {
  const auth = await getBetterAuth();
  return auth.handler(request);
}

export async function POST(request: Request, context: RouteContext) {
  const auth = await getBetterAuth();
  const path = (await context.params).path.join("/");
  if (isGuardedAuthEntryPath(path)) {
    const body = (await request.clone().json().catch(() => null)) as { email?: unknown } | null;
    // Email gate for credential endpoints that carry an email. Passkey
    // assertions carry no email; getAppSession enforces the same gate
    // after authentication for those flows.
    if (typeof body?.email === "string" && isAllowlistConfigured() && !isAllowlistedEmail(body.email)) {
      return Response.json(
        { message: "This account is not authorized for Business Phone Inbox.", code: "NOT_ALLOWLISTED" },
        { status: 403 },
      );
    }
    if (!guardAuthEntry(path, body).allowed) {
      return Response.json({ message: "This account is not authorized for Business Phone Inbox." }, { status: 403 });
    }
  }
  return auth.handler(request);
}
