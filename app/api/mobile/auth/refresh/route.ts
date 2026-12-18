import { z } from "zod";
import { refreshMobileSession } from "@/lib/auth/mobile";
import { noStoreJson } from "@/lib/security/origin";

export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  if (request.headers.get("content-type")?.split(";")[0] !== "application/json") return noStoreJson({ error: "JSON required." }, 415);
  const body = z.object({ refreshToken: z.string() }).strict().safeParse(await request.json().catch(() => null));
  if (!body.success) return noStoreJson({ error: "Invalid refresh." }, 400);
  try { return noStoreJson(await refreshMobileSession(body.data.refreshToken)); }
  catch { return noStoreJson({ error: "Session expired." }, 401); }
}
