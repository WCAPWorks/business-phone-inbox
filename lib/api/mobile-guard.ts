import { provisionUserAccess, requireBusinessMembership, type BusinessAccess } from "@/lib/business/access";
import { requireMobileUser } from "@/lib/auth/mobile";
import type { AppUser } from "@/lib/auth/session";
import { logWarn } from "@/lib/logging";
import { noStoreJson } from "@/lib/security/origin";

export async function withMobileUser(request: Request, handler: (user: AppUser) => Promise<Response>) {
  try {
    if (request.method !== "GET" && request.headers.get("content-type")?.split(";")[0] !== "application/json") {
      return noStoreJson({ error: "JSON required.", code: "BAD_CONTENT_TYPE" }, 415);
    }
    return await handler(await requireMobileUser(request));
  } catch (error) {
    const status = (error as { status?: number }).status ?? 500;
    if (status >= 500) logWarn("mobile.api.error", { status });
    return noStoreJson({ error: status < 500 && error instanceof Error ? error.message : "Request failed.", code: (error as { code?: string }).code }, status);
  }
}

export async function withMobileBusiness(request: Request, handler: (user: AppUser, access: BusinessAccess) => Promise<Response>) {
  return withMobileUser(request, async (user) => {
    await provisionUserAccess(user);
    const slug = new URL(request.url).searchParams.get("business")?.trim().toLowerCase() ?? "";
    const access = await requireBusinessMembership({ userId: user.id, slug });
    return handler(user, access);
  });
}
