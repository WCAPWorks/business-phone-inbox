import { eq } from "drizzle-orm";
import { attachments } from "@/db/schema";
import { getDb } from "@/lib/db";
import { imageResponse, validMediaTokenAsync } from "@/lib/media/server";
import { noStoreJson } from "@/lib/security/origin";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  if (!/^[a-f0-9-]{36}$/i.test(id) || !(await validMediaTokenAsync(id, new URL(request.url)))) return noStoreJson({ error: "Not found." }, 404);
  const db = await getDb();
  const [row] = await db.select().from(attachments).where(eq(attachments.id, id)).limit(1);
  if (!row) return noStoreJson({ error: "Not found." }, 404);
  return imageResponse(Buffer.from(row.data, "base64"), row.contentType, request.method === "HEAD");
}
export const HEAD = GET;
