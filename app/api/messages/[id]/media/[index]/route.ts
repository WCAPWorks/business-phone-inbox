import { and, eq } from "drizzle-orm";
import { attachments, messages } from "@/db/schema";
import { withBusinessJson } from "@/lib/api/guard";
import { requirePermission } from "@/lib/business/permissions";
import { getDb } from "@/lib/db";
import { getRuntimeTelecomConfig } from "@/lib/twilio/runtime-config";
import { imageResponse } from "@/lib/media/server";
import { imageType, readLimited } from "@/lib/media/validation";
import { noStoreJson } from "@/lib/security/origin";

// Twilio answers media-content requests with a redirect to a short-lived signed
// CDN URL (mms.twiliocdn.com). Follow that hop manually so the API-key
// Authorization header is never forwarded off api.twilio.com.
async function fetchTwilioMediaContent(url: string, auth: string): Promise<Response> {
  let current = url;
  let authed = true;
  for (let hop = 0; hop < 3; hop += 1) {
    const response = await fetch(current, {
      ...(authed ? { headers: { Authorization: auth } } : {}),
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
    if (response.status < 300 || response.status > 399) return response;
    const location = response.headers.get("location");
    if (!location) throw new Error("Media redirect without location.");
    const target = new URL(location, current);
    const allowedHost =
      target.hostname === "api.twilio.com" ||
      target.hostname === "twiliocdn.com" ||
      target.hostname.endsWith(".twiliocdn.com");
    if (target.protocol !== "https:" || !allowedHost) throw new Error("Media redirect refused.");
    current = target.toString();
    authed = false;
  }
  throw new Error("Too many media redirects.");
}

export async function GET(request: Request, context: { params: Promise<{ id: string; index: string }> }) {
  return withBusinessJson(request, async (_user, access) => {
    requirePermission(access, "view_conversations");
    const { id, index } = await context.params;
    if (!/^[a-f0-9-]{36}$/i.test(id) || !/^[0-9]$/.test(index)) return noStoreJson({ error: "Not found." }, 404);
    const db = await getDb();
    const [message] = await db
      .select()
      .from(messages)
      .where(and(eq(messages.id, id), eq(messages.businessId, access.business.id)))
      .limit(1);
    if (!message || Number(index) >= message.numMedia) return noStoreJson({ error: "Not found." }, 404);
    const local = message.media?.[Number(index)]?.attachmentId;
    if (local) {
      const [row] = await db.select().from(attachments).where(eq(attachments.id, local)).limit(1);
      if (!row || row.conversationId !== message.conversationId) return noStoreJson({ error: "Image unavailable." }, 404);
      return imageResponse(Buffer.from(row.data, "base64"), row.contentType);
    }
    if (!/^(SM|MM)[a-f0-9]{32}$/i.test(message.twilioSid ?? "")) return noStoreJson({ error: "Image unavailable." }, 404);
    const config = await getRuntimeTelecomConfig();
    if (!config.accountSid || (!config.apiKeySid && !config.authToken)) {
      return noStoreJson({ error: "Twilio media access is not configured." }, 503);
    }
    const base = `https://api.twilio.com/2010-04-01/Accounts/${config.accountSid}/Messages/${message.twilioSid}/Media`;
    const authUser = config.apiKeySid && config.apiKeySecret ? config.apiKeySid : config.accountSid;
    const authPass = config.apiKeySid && config.apiKeySecret ? config.apiKeySecret : config.authToken!;
    const auth = `Basic ${Buffer.from(`${authUser}:${authPass}`).toString("base64")}`;
    let listing: Response;
    try {
      // The JSON listing must come from api.twilio.com directly; unlike media
      // bytes, it is never redirected, so any 3xx here is a failure.
      listing = await fetch(`${base}.json?PageSize=10`, { headers: { Authorization: auth }, redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(15_000) });
    } catch {
      return noStoreJson({ error: "Image unavailable." }, 502);
    }
    if (!listing.ok) return noStoreJson({ error: "Image unavailable." }, 502);
    let list: { media_list?: Array<{ sid?: unknown }> };
    try {
      list = JSON.parse((await readLimited(listing.body, 64_000)).toString());
    } catch {
      return noStoreJson({ error: "Image unavailable." }, 502);
    }
    const medium = list.media_list?.[Number(index)];
    if (!medium || typeof medium.sid !== "string" || !/^ME[a-f0-9]{32}$/i.test(medium.sid)) return noStoreJson({ error: "Image unavailable." }, 404);
    // Construct the URL ourselves: webhook/provider URLs never become fetch targets.
    let response: Response;
    try {
      response = await fetchTwilioMediaContent(`${base}/${medium.sid}`, auth);
    } catch {
      return noStoreJson({ error: "Image unavailable." }, 502);
    }
    if (!response.ok) return noStoreJson({ error: "Image unavailable." }, 502);
    let data: Buffer;
    try {
      data = await readLimited(response.body, 5_000_000);
    } catch (error) {
      if ((error as { status?: number }).status === 413) throw error;
      return noStoreJson({ error: "Image unavailable." }, 502);
    }
    const type = imageType(data);
    if (!type) return noStoreJson({ error: "This attachment is not a supported image." }, 415);
    return imageResponse(data, type);
  });
}
