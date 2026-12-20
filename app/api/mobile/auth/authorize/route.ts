import { z } from "zod";
import { withUserJson } from "@/lib/api/guard";
import { issueMobileCode } from "@/lib/auth/mobile";
import { noStoreJson } from "@/lib/security/origin";
import { checkBoundedIpRateLimit } from "@/lib/security/rate-limit";

export const dynamic = "force-dynamic";
const schema = z.object({ state: z.string().regex(/^[A-Za-z0-9_-]{24,128}$/), codeChallenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }).strict();

export async function POST(request: Request) {
  return withUserJson(request, async (user) => {
    if (!checkBoundedIpRateLimit("mobile-authorize", user.id, 20, 60_000)) {
      return noStoreJson({ error: "Too many authorization attempts. Wait a minute and try again.", code: "RATE_LIMIT" }, 429);
    }
    const body = schema.safeParse(await request.json().catch(() => null));
    if (!body.success) return noStoreJson({ error: "Invalid authorization request." }, 400);
    return noStoreJson({ code: await issueMobileCode(user, body.data.codeChallenge) });
  });
}
