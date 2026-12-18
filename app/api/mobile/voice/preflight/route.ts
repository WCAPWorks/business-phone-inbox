import { withMobileUser } from "@/lib/api/mobile-guard";
import { noStoreJson } from "@/lib/security/origin";
import { mintPreflightToken } from "@/lib/voice/preflight";

export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  return withMobileUser(request, async (user) => {
    const result = await mintPreflightToken(user);
    return noStoreJson(result, result.ok ? 200 : result.status);
  });
}
