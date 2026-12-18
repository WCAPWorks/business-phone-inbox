import { beforeEach, describe, expect, it, vi } from "vitest";
import twilio from "twilio";
import { conversations, messages } from "@/db/schema";
import { DETAILING_BUSINESS_ID } from "@/lib/business/ids";
import { listContacts } from "@/lib/contacts/service";
import { getDb } from "@/lib/db";
import { handleInboundSms } from "@/lib/messages/inbound";
import { webhookUrl } from "@/lib/twilio/validate";
import { POST as inboundPost } from "@/app/api/twilio/inbound/route";
import { mockSmsProvider } from "@/lib/twilio/mock-provider";

vi.mock("@/lib/push/notify", () => ({
  notifyInbound: vi.fn(async () => {
    throw new Error("push failed");
  }),
}));

function signedRequest(params: Record<string, string>, token = process.env.TWILIO_AUTH_TOKEN!) {
  const body = new URLSearchParams(params);
  const url = webhookUrl("/api/twilio/inbound");
  const signature = twilio.getExpectedTwilioSignature(token, url, params);
  return new Request(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", "X-Twilio-Signature": signature },
    body,
  });
}

describe("inbound webhook", () => {
  beforeEach(() => {
    mockSmsProvider.reset();
  });

  it("accepts a valid Twilio signature and stores one message", async () => {
    const request = signedRequest({
      MessageSid: "SM11111111111111111111111111111111",
      AccountSid: process.env.TWILIO_ACCOUNT_SID!,
      From: "+19025550100",
      To: "+19025550101",
      Body: "Hello, shop",
    });
    const response = await inboundPost(request);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/xml");
    expect(await response.text()).toBe("<Response></Response>");
    const db = await getDb();
    const rows = await db.select().from(messages);
    expect(rows).toHaveLength(1);
    expect(mockSmsProvider.sends).toHaveLength(0);
  });

  it("rejects an invalid signature", async () => {
    const request = signedRequest(
      {
        MessageSid: "SM22222222222222222222222222222222",
        AccountSid: process.env.TWILIO_ACCOUNT_SID!,
        From: "+19025550100",
        To: "+19025550101",
        Body: "Nope",
      },
      "wrong-token",
    );
    const response = await inboundPost(request);
    expect(response.status).toBe(403);
  });

  it("rejects a missing signature", async () => {
    const response = await inboundPost(
      new Request(webhookUrl("/api/twilio/inbound"), {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ MessageSid: "SM3", From: "+19025550100", To: "+19025550101", Body: "x" }),
      }),
    );
    expect(response.status).toBe(403);
  });

  it("rejects the wrong destination number", async () => {
    const request = signedRequest({
      MessageSid: "SM33333333333333333333333333333333",
      AccountSid: process.env.TWILIO_ACCOUNT_SID!,
      From: "+19025550100",
      To: "+15555550100",
      Body: "Wrong dest",
    });
    const response = await inboundPost(request);
    expect(response.status).toBe(403);
  });

  it("dedupes the same MessageSid", async () => {
    const params = {
      MessageSid: "SM44444444444444444444444444444444",
      AccountSid: process.env.TWILIO_ACCOUNT_SID!,
      From: "+19025550111",
      To: "+19025550101",
      Body: "Dedupe",
    };
    await inboundPost(signedRequest(params));
    await inboundPost(signedRequest(params));
    const db = await getDb();
    const rows = await db.select().from(messages);
    expect(rows.filter((row) => row.twilioSid === params.MessageSid)).toHaveLength(1);
  });

  it("handles concurrent duplicate submissions", async () => {
    const params = {
      MessageSid: "SM55555555555555555555555555555555",
      From: "+19025550122",
      To: "+19025550101",
      Body: "Race",
      NumMedia: "0",
    };
    await Promise.all([handleInboundSms(params), handleInboundSms(params)]);
    const db = await getDb();
    const rows = await db.select().from(messages);
    expect(rows.filter((row) => row.twilioSid === params.MessageSid)).toHaveLength(1);
    const convos = await db.select().from(conversations);
    expect(convos.filter((row) => row.remotePhoneE164 === "+19025550122").length).toBe(1);
  });

  it("does not call outbound Twilio from inbound handling", async () => {
    expect(mockSmsProvider.sends).toHaveLength(0);
    await handleInboundSms({
      MessageSid: "SM66666666666666666666666666666666",
      From: "+19025550133",
      To: "+19025550101",
      Body: "Hi",
    });
    expect(mockSmsProvider.sends).toHaveLength(0);
  });

  it("adds a new inbound sender to Contacts", async () => {
    const phone = "+19025550199";
    const result = await handleInboundSms({
      MessageSid: "SMCONTACTSYNC0000000000001",
      From: phone,
      To: "+19025550101",
      Body: "Please put me in contacts",
    });
    expect(result.stored).toBe(true);
    const listed = await listContacts({ businessId: DETAILING_BUSINESS_ID, query: "0199" });
    expect(listed.contacts.some((contact) => contact.phoneE164 === phone)).toBe(true);
  });

  it("still succeeds when push notification throws", async () => {
    const result = await handleInboundSms({
      MessageSid: "SM77777777777777777777777777777777",
      From: "+19025550144",
      To: "+19025550101",
      Body: "Push fail",
    });
    expect(result.stored || result.duplicate).toBe(true);
  });
});
