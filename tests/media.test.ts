import { DETAILING_BUSINESS_ID, DETAILING_SLUG } from "@/lib/business/ids";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { attachments, conversations, messages } from "@/db/schema";
import { newId } from "@/lib/crypto";
import { getDb } from "@/lib/db";
import { imageType, readLimited } from "@/lib/media/validation";
import { loadSendAttachments, providerMediaUrl, validMediaToken } from "@/lib/media/server";
import { sendOutboundSms } from "@/lib/messages/send";
import { listMessages } from "@/lib/messages/queries";
import { mockSmsProvider } from "@/lib/twilio/mock-provider";
import { POST as upload } from "@/app/api/media/route";
import { GET as providerGet, HEAD as providerHead } from "@/app/api/twilio/media/[id]/route";
import { GET as imageGet } from "@/app/api/messages/[id]/media/[index]/route";

const user = { id: "media-user", email: "alex@example.test", name: "Alex" };
vi.mock("@/lib/auth/session", () => ({ requireAllowlistedUser: vi.fn(async () => user) }));
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3ioAAAAASUVORK5CYII=", "base64");
async function seed() {
  const db = await getDb();
  const conversationId = newId();
  await db.insert(conversations).values({ businessId: DETAILING_BUSINESS_ID, id: conversationId, remotePhoneE164: `+1${Date.now()}`, createdAt: new Date(), updatedAt: new Date() });
  const id = newId();
  await db.insert(attachments).values({ businessId: DETAILING_BUSINESS_ID, id, conversationId, userId: user.id, contentType: "image/png", data: png.toString("base64"), createdAt: new Date() });
  return { id, conversationId };
}

beforeEach(() => { mockSmsProvider.reset(); vi.restoreAllMocks(); });
describe("private MMS images", () => {
  it("rejects active formats and enforces streamed limits without content-length", async () => {
    expect(imageType(Buffer.from('<svg onload="alert(1)"></svg>'))).toBeNull();
    expect(imageType(png)).toBe("image/png");
    await expect(readLimited(new Response("12345").body, 4)).rejects.toMatchObject({ status: 413 });
  });
  it("scopes attachments to uploader and conversation", async () => {
    const { id, conversationId } = await seed();
    await expect(loadSendAttachments([id], conversationId, "other")).rejects.toMatchObject({ status: 400 });
    await expect(loadSendAttachments([id], newId(), user.id)).rejects.toMatchObject({ status: 400 });
    await expect(loadSendAttachments([id, id], conversationId, user.id)).rejects.toMatchObject({ status: 400 });
  });
  it("sends an image without text, persists it, and replays only matching requests", async () => {
    const { id, conversationId } = await seed();
    const command = {
      user,
      businessId: DETAILING_BUSINESS_ID,
      businessSlug: DETAILING_SLUG,
      conversationId,
      body: "",
      attachmentIds: [id],
      clientRequestId: newId(),
    };
    const result = await sendOutboundSms(command);
    expect(result.ok).toBe(true);
    expect((await sendOutboundSms(command)).ok).toBe(true);
    expect(mockSmsProvider.sends).toHaveLength(1);
    expect(await sendOutboundSms({ ...command, body: "changed" })).toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
    if (!result.ok) throw new Error("send failed");
    const db = await getDb();
    const [row] = await db.select().from(messages).where(eq(messages.id, result.messageId));
    expect(row.numMedia).toBe(1);
    expect(row.media?.[0].attachmentId).toBe(id);
    const [display] = await listMessages({ businessId: DETAILING_BUSINESS_ID, businessSlug: DETAILING_SLUG, conversationId });
    const mediaUrl = display?.media?.[0]?.url;
    expect(mediaUrl).toBe(`/api/messages/${row.id}/media/0?business=${DETAILING_SLUG}`);
    if (!mediaUrl) throw new Error("Missing media URL");
    const displayedImage = await imageGet(new Request(`http://localhost${mediaUrl}`), { params: Promise.resolve({ id: row.id, index: "0" }) });
    expect(displayedImage.status).toBe(200);
    const response = await imageGet(new Request("http://localhost/api/messages?business=detailing"), { params: Promise.resolve({ id: row.id, index: "0" }) });
    expect(response.status).toBe(200);
    expect(Buffer.from(await response.arrayBuffer())).toEqual(png);
    expect(response.headers.get("cache-control")).toContain("no-store");
  });
  it("requires an unexpired, untampered token for provider GET and HEAD", async () => {
    const { id } = await seed();
    const url = new URL(providerMediaUrl(id));
    expect(validMediaToken(id, url)).toBe(true);
    expect(validMediaToken(newId(), url)).toBe(false);
    const context = { params: Promise.resolve({ id }) };
    expect((await providerGet(new Request(url), context)).status).toBe(200);
    const head = await providerHead(new Request(url, { method: "HEAD" }), context);
    expect(head.headers.get("content-length")).toBe(String(png.length));
    expect(await head.text()).toBe("");
    url.searchParams.set("expires", "1000000000");
    expect((await providerGet(new Request(url), context)).status).toBe(404);
  });
  it("upload rejects cross-origin, invalid image and oversized payloads", async () => {
    const { conversationId } = await seed();
    function request(data: string, origin = "http://127.0.0.1:3000") {
      return new Request("http://127.0.0.1:3000/api/media?business=detailing", { method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify({ conversationId, data }) });
    }
    expect((await upload(request(png.toString("base64"), "https://evil.example"))).status).toBe(403);
    expect((await upload(request(Buffer.from("<svg></svg>").toString("base64")))).status).toBe(400);
    expect((await upload(request("A".repeat(1_400_001)))).status).toBe(413);
    expect((await upload(request(png.toString("base64")))).status).toBe(200);
  });
  it("fetches received images only from fixed authenticated Twilio endpoints", async () => {
    const { conversationId } = await seed();
    const id = newId();
    const db = await getDb();
    await db.insert(messages).values({ businessId: DETAILING_BUSINESS_ID, id, conversationId, direction: "inbound", body: "", twilioSid: `SM${"b".repeat(32)}`, providerStatus: "received", numMedia: 1, createdAt: new Date() });
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({ media_list: [{ sid: `ME${"c".repeat(32)}`, uri: "https://evil.example" }] })).mockResolvedValueOnce(new Response(png));
    const response = await imageGet(new Request("http://localhost/api/messages?business=detailing"), { params: Promise.resolve({ id, index: "0" }) });
    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [url, options] of fetchMock.mock.calls) {
      expect(String(url)).toMatch(/^https:\/\/api.twilio.com\/2010-04-01\/Accounts\//);
      expect(options?.redirect).toBe("manual");
    }
  });
  it("follows Twilio's media CDN redirect without forwarding credentials, and maps network failures to 502", async () => {
    const { conversationId } = await seed();
    const db = await getDb();
    const sid = `ME${"d".repeat(32)}`;
    const listing = Response.json({ media_list: [{ sid }] });
    let sidCounter = 0;
    async function seedInbound() {
      const id = newId();
      sidCounter += 1;
      await db.insert(messages).values({ businessId: DETAILING_BUSINESS_ID, id, conversationId, direction: "inbound", body: "", twilioSid: `SM${"e".repeat(31)}${sidCounter}`, providerStatus: "received", numMedia: 1, createdAt: new Date() });
      return id;
    }
    const redirect = new Response(null, { status: 307, headers: { location: "https://mms.twiliocdn.com/signed-bytes" } });
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(listing)
      .mockResolvedValueOnce(redirect)
      .mockResolvedValueOnce(new Response(png));
    const response = await imageGet(new Request("http://localhost/api/messages?business=detailing"), { params: Promise.resolve({ id: await seedInbound(), index: "0" }) });
    expect(response.status).toBe(200);
    expect(Buffer.from(await response.arrayBuffer())).toEqual(png);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const [, authedCall, cdnCall] = fetchMock.mock.calls;
    expect(String(authedCall[0])).toContain(`/Media/${sid}`);
    expect((authedCall[1]?.headers as Record<string, string>).Authorization).toMatch(/^Basic /);
    expect(String(cdnCall[0])).toBe("https://mms.twiliocdn.com/signed-bytes");
    expect(cdnCall[1]?.headers).toBeUndefined();
    fetchMock.mockReset();
    // A redirect to a non-HTTPS target is refused, and a dead network maps to
    // 502 "Image unavailable." rather than a 500 "Request failed.".
    const badRedirect = new Response(null, { status: 302, headers: { location: "http://evil.example/x" } });
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({ media_list: [{ sid }] })).mockResolvedValueOnce(badRedirect);
    expect((await imageGet(new Request("http://localhost/api/messages?business=detailing"), { params: Promise.resolve({ id: await seedInbound(), index: "0" }) })).status).toBe(502);
    vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new Error("boom"));
    const failed = await imageGet(new Request("http://localhost/api/messages?business=detailing"), { params: Promise.resolve({ id: await seedInbound(), index: "0" }) });
    expect(failed.status).toBe(502);
    expect(await failed.json()).toEqual({ error: "Image unavailable." });
  });
});
