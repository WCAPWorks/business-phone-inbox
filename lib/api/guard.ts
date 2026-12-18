import { provisionUserAccess, requireBusinessMembership, type BusinessAccess } from "@/lib/business/access";
import { requireAllowlistedUser, type AppUser } from "@/lib/auth/session";
import { logWarn } from "@/lib/logging";
import { assertJsonContentType, assertMutationOrigin, noStoreJson } from "@/lib/security/origin";

// Security model: allowlisted operators share a business inbox only when they
// have an active membership. The `business` query param names the workspace;
// membership is checked here before any business data is read or written.
// Per-user resources (push subscriptions, read receipts, callback phones)
// stay bound to the authenticated user id.
export async function withUserJson(
  request: Request,
  handler: (user: AppUser) => Promise<Response>,
): Promise<Response> {
  try {
    if (request.method !== "GET" && request.method !== "HEAD") {
      assertMutationOrigin(request);
      if (request.method !== "DELETE") {
        const contentType = request.headers.get("content-type");
        if (contentType) assertJsonContentType(request);
      }
    }
    const user = await requireAllowlistedUser();
    const response = await handler(user);
    response.headers.set("Cache-Control", "private, no-store, max-age=0");
    return response;
  } catch (error) {
    const status = (error as { status?: number }).status ?? 500;
    const code = (error as { code?: string }).code;
    if (status >= 500) {
      logWarn("api.error", { status, code, name: error instanceof Error ? error.name : "Error" });
    }
    const message =
      status === 401
        ? "Sign in required."
        : status < 500 && error instanceof Error && error.message
          ? error.message
          : "Request failed.";
    return noStoreJson({ error: message, code }, status);
  }
}

export async function withBusinessJson(
  request: Request,
  handler: (user: AppUser, access: BusinessAccess) => Promise<Response>,
): Promise<Response> {
  return withUserJson(request, async (user) => {
    await provisionUserAccess(user);
    const slug = new URL(request.url).searchParams.get("business")?.trim().toLowerCase() ?? "";
    const access = await requireBusinessMembership({ userId: user.id, slug });
    return handler(user, access);
  });
}

export const dynamicApi = {
  dynamic: "force-dynamic" as const,
  fetchCache: "force-no-store" as const,
  revalidate: 0,
};
