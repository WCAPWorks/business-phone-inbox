import { z } from "zod";
import { exchangeMobileCode } from "@/lib/auth/mobile";
import { noStoreJson } from "@/lib/security/origin";

export const dynamic = "force-dynamic";
const schema = z.object({ code: z.string(), codeVerifier: z.string() }).strict();
export async function POST(request: Request) {
  if (request.headers.get("content-type")?.split(";")[0] !== "application/json") return noStoreJson({ error: "JSON required." }, 415);
  const body = schema.safeParse(await request.json().catch(() => null));
  if (!body.success) return noStoreJson({ error: "Invalid exchange." }, 400);
  try { return noStoreJson(await exchangeMobileCode(body.data.code, body.data.codeVerifier)); }
  catch { return noStoreJson({ error: "Authorization expired or invalid." }, 401); }
}
