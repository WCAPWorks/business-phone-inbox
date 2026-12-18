import { z } from "zod";
import { revokeMobileSession } from "@/lib/auth/mobile";
import { noStoreJson } from "@/lib/security/origin";

export const dynamic = "force-dynamic";

// Logout authenticates by possession of the access or refresh token being
// revoked, so it still works after the access token expired or rotated
// (previously the refresh token survived silently in that case).
const bodySchema = z.object({
  refreshToken: z.string().regex(/^[A-Za-z0-9_-]{43}$/).optional(),
}).strict();

export async function POST(request: Request) {
  const parsed = bodySchema.safeParse(await request.json().catch(() => ({})));
  await revokeMobileSession(request, parsed.success ? parsed.data.refreshToken : undefined);
  return noStoreJson({ ok: true });
}
