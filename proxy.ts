import { NextRequest, NextResponse } from "next/server";
import { getAppSession, publicPath } from "@/lib/auth/session";
import { isAllowlistedEmail } from "@/lib/env";

export async function proxy(request: NextRequest) {
  // NOTE: no 127.0.0.1 -> localhost normalization here. On this Next version
  // request.url carries the listen hostname (localhost) while the Host header
  // carries 127.0.0.1, so any host-rewriting redirect is emitted as a relative
  // Location and self-loops forever. Access dev/E2E on one host consistently;
  // E2E uses 127.0.0.1 with a matching APP_ORIGIN.

  const { pathname } = request.nextUrl;
  if (publicPath(pathname)) {
    return NextResponse.next();
  }

  const session = await getAppSession();
  if (!session) {
    if (pathname.startsWith("/api/")) {
      return NextResponse.json({ error: "Sign in required." }, { status: 401 });
    }
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.search = "";
    if (pathname !== "/") url.searchParams.set("from", pathname);
    return NextResponse.redirect(url);
  }

  if (!isAllowlistedEmail(session.user.email)) {
    if (pathname.startsWith("/api/")) {
      return NextResponse.json({ error: "Not allowed." }, { status: 403 });
    }
    if (pathname !== "/denied") {
      return NextResponse.redirect(new URL("/denied", request.url));
    }
  }

  return NextResponse.next();
}

// public/ is intentionally unauthenticated: it holds only the PWA service worker,
// webmanifest, and brand icons. Never place per-user or sensitive files there;
// the matcher below (plus publicPath in lib/auth/session.ts) bypasses auth for
// these static assets.
export const config = {
  matcher: ["/((?!_next/static|_next/image|.*\\.png$|.*\\.ico$|favicon\\.svg$|.*\\.webmanifest$).*)"],
};
