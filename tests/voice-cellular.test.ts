import { DETAILING_BUSINESS_ID, DETAILING_PHONE_E164, DETAILING_SLUG } from "@/lib/business/ids";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import twilio from "twilio";
import { eq } from "drizzle-orm";
import { calls, conversations } from "@/db/schema";
import { BUSINESS_PHONE_E164 } from "@/lib/constants";
import { newId } from "@/lib/crypto";
import { getOperatorVoiceProfile } from "@/lib/business/access";
import { getDb } from "@/lib/db";
import { resetEnvCache } from "@/lib/env";
import { webhookUrl } from "@/lib/twilio/validate";
import {
  buildCellularBridgeTwiml,
  buildConferenceTwiml,
  conferenceCallbackUrl,
  cancelCellularCall,
  
  setCellularCallProviderForTests,
  startCellularCall,
} from "@/lib/voice/cellular";
import { POST as cellularPost } from "@/app/api/voice/cellular/route";
import { POST as hangupPost } from "@/app/api/voice/cellular/hangup/route";
import { POST as voiceStatusPost } from "@/app/api/twilio/voice-status/route";
import { POST as conferenceStatusPost } from "@/app/api/twilio/cellular-status/route";

vi.mock("@/lib/auth/session", () => ({
  requireAllowlistedUser: vi.fn(async () => ({ id: "user-alex", email: "alex@example.test", name: "Alex" })),
}));

const ORIGIN = "http://127.0.0.1:3000";
const ALEX_NUMBER = "+19025550111";
const SAM_NUMBER = "+19025550222";

const alexUser = { id: "user-alex", email: "alex@example.test", name: "Alex" };
const samUser = { id: "user-sam", email: "sam@example.test", name: "Sam" };

type LegCall = { to: string; from: string; twiml: string; statusCallback: string };
const createdLegs: LegCall[] = [];
const customerLegs: LegCall[] = [];
const completedSids: string[] = [];
let failNextCreate = false;

function authedPost(path: string, body: unknown) {
  const target = new URL(path, "http://127.0.0.1:3000");
  if (!target.searchParams.has("business")) target.searchParams.set("business", DETAILING_SLUG);
  return new Request(target, {
    method: "POST",
    headers: { origin: ORIGIN, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

let nextFixturePhoneSuffix = 7100;

async function seedConversation(phone = `+1902555${nextFixturePhoneSuffix++}`) {
  const db = await getDb();
  const id = newId();
  const now = new Date();
  await db.insert(conversations).values({ businessId: DETAILING_BUSINESS_ID, id, remotePhoneE164: phone, createdAt: now, updatedAt: now });
  return { id, phone };
}

async function seedCellularRow(input: {
  conversationId: string;
  phone: string;
  user?: typeof alexUser;
  status?: string;
  parentSid?: string | null;
}) {
  const db = await getDb();
  const callId = newId();
  const now = new Date();
  await db.insert(calls).values({ businessId: DETAILING_BUSINESS_ID, callerIdE164: DETAILING_PHONE_E164,
    id: callId,
    conversationId: input.conversationId,
    clientCallId: crypto.randomUUID(),
    twilioParentSid: input.parentSid ?? null,
    remotePhoneE164: input.phone,
    direction: "outbound",
    kind: "human",
    mode: "cellular",
    status: input.status ?? "dialing",
    initiatedByUserId: (input.user ?? alexUser).id,
    initiatedByName: (input.user ?? alexUser).name,
    createdAt: now,
    updatedAt: now,
  });
  return callId;
}

function signedVoiceStatus(params: Record<string, string>, token = process.env.TWILIO_AUTH_TOKEN!) {
  const url = webhookUrl("/api/twilio/voice-status");
  const signature = twilio.getExpectedTwilioSignature(token, url, params);
  return new Request(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", "X-Twilio-Signature": signature },
    body: new URLSearchParams(params),
  });
}

function signedConferenceStatus(callId: string, kind: "operator" | "customer" | "conference", params: Record<string, string>, token = process.env.TWILIO_AUTH_TOKEN!) {
  const url = conferenceCallbackUrl(callId, kind);
  return new Request(url, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", "X-Twilio-Signature": twilio.getExpectedTwilioSignature(token, url, params) }, body: new URLSearchParams(params) });
}

beforeEach(() => {
  process.env.TWILIO_VOICE_ENABLED = "true";
  process.env.TWILIO_CELLULAR_BRIDGE_MODE = "direct";
  resetEnvCache();
  createdLegs.length = 0;
  customerLegs.length = 0;
  completedSids.length = 0;
  failNextCreate = false;
  setCellularCallProviderForTests({
    async createOperatorLeg(input) {
      if (failNextCreate) throw new Error("provider down");
      createdLegs.push(input);
      return { sid: `CA${newId().replace(/-/g, "")}` };
    },
    async createCustomerLeg(input) { customerLegs.push(input); return { sid: `CA${newId().replace(/-/g, "")}` }; },
    async completeCall(sid) {
      completedSids.push(sid);
    },
  });
});

afterEach(() => {
  setCellularCallProviderForTests(null);
});

describe("operator callback resolution", () => {
  it("maps each authenticated operator to their own configured number", async () => {
    expect((await getOperatorVoiceProfile(alexUser.id))?.callbackPhoneE164).toBe(ALEX_NUMBER);
    expect((await getOperatorVoiceProfile(samUser.id))?.callbackPhoneE164).toBe(SAM_NUMBER);
    expect(await getOperatorVoiceProfile("user-stranger")).toBeNull();
  });

  it("refuses operators without a configured callback number", async () => {
    const { id } = await seedConversation();
    const result = await startCellularCall({ businessId: DETAILING_BUSINESS_ID,
      user: { id: "user-stranger", email: "stranger@example.test", name: "Stranger" },
      conversationId: id,
      clientCallId: crypto.randomUUID(),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("CELLULAR_NOT_CONFIGURED");
      expect(result.status).toBe(409);
    }
    expect(createdLegs).toHaveLength(0);
  });
});

describe("cellular dialing", () => {
  it("calls the operator cell and bridges the customer with the business caller id", async () => {
    const { id, phone } = await seedConversation();
    const result = await startCellularCall({ businessId: DETAILING_BUSINESS_ID, user: alexUser, conversationId: id, clientCallId: crypto.randomUUID() });
    expect(result.ok).toBe(true);
    expect(createdLegs).toHaveLength(1);
    const leg = createdLegs[0]!;
    expect(leg.to).toBe(ALEX_NUMBER);
    expect(leg.from).toBe(BUSINESS_PHONE_E164);
    expect(leg.twiml).toContain(`callerId="${BUSINESS_PHONE_E164}"`);
    expect(leg.twiml).toContain("<Dial");
    expect(leg.twiml).toContain(phone);
    expect(leg.statusCallback).toContain("/api/twilio/voice-status");
    if (result.ok) {
      const db = await getDb();
      const [row] = await db.select().from(calls).where(eq(calls.id, result.callId));
      expect(row?.mode).toBe("cellular");
      expect(row?.status).toBe("dialing");
      expect(row?.remotePhoneE164).toBe(phone);
      expect(row?.initiatedByUserId).toBe(alexUser.id);
      expect(row?.twilioParentSid).toMatch(/^CA/);
    }
  });

  it("never uses the operator private number as the customer caller id", async () => {
    const { id } = await seedConversation("+19025550777");
    await startCellularCall({ businessId: DETAILING_BUSINESS_ID, user: samUser, conversationId: id, clientCallId: crypto.randomUUID() });
    const leg = createdLegs[0]!;
    expect(leg.to).toBe(SAM_NUMBER);
    // The operator number is only the REST `to` target; the Dial the customer
    // sees carries the business number.
    expect(leg.twiml).not.toContain(SAM_NUMBER);
    expect(leg.twiml).toContain(`callerId="${BUSINESS_PHONE_E164}"`);
    const bridge = buildCellularBridgeTwiml({ callerId: DETAILING_PHONE_E164, toE164: "+19025550777" });
    expect(bridge).toContain(`callerId="${BUSINESS_PHONE_E164}"`);
    expect(bridge).toContain("+19025550777");
  });

  it("ignores arbitrary callback/destination fields posted by the browser", async () => {
    const { id, phone } = await seedConversation();
    const response = await cellularPost(
      authedPost("/api/voice/cellular", {
        conversationId: id,
        clientCallId: crypto.randomUUID(),
        to: "+19025559999",
        callbackNumber: "+19025559999",
        from: "+19025559999",
        callerId: "+19025559999",
      }),
    );
    expect(response.status).toBe(200);
    expect(createdLegs).toHaveLength(1);
    expect(createdLegs[0]!.to).toBe(ALEX_NUMBER);
    expect(createdLegs[0]!.from).toBe(BUSINESS_PHONE_E164);
    expect(createdLegs[0]!.twiml).toContain(phone);
    expect(createdLegs[0]!.twiml).not.toContain("+19025559999");
    const json = (await response.json()) as Record<string, unknown>;
    expect(JSON.stringify(json)).not.toContain(ALEX_NUMBER);
    expect(Object.keys(json).sort()).toEqual(["callId", "ok", "replayed", "status"].sort());
  });

  it("only calls the number of an existing conversation", async () => {
    const missing = await startCellularCall({ businessId: DETAILING_BUSINESS_ID,
      user: alexUser,
      conversationId: newId(),
      clientCallId: crypto.randomUUID(),
    });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.status).toBe(404);
    expect(createdLegs).toHaveLength(0);

    const bad = await cellularPost(authedPost("/api/voice/cellular", { conversationId: "nope", clientCallId: "nope" }));
    expect(bad.status).toBe(400);
  });

  it("refuses when the kill switch is off", async () => {
    process.env.TWILIO_VOICE_ENABLED = "false";
    resetEnvCache();
    const { id } = await seedConversation();
    const result = await startCellularCall({ businessId: DETAILING_BUSINESS_ID, user: alexUser, conversationId: id, clientCallId: crypto.randomUUID() });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("VOICE_DISABLED");
      expect(result.status).toBe(403);
    }
    expect(createdLegs).toHaveLength(0);
  });

  it("shares the voice call rate limit", async () => {
    process.env.VOICE_RATE_LIMIT_PER_USER_PER_MINUTE = "1";
    resetEnvCache();
    try {
      const first = await seedConversation();
      const second = await seedConversation();
      const caller = { id: "user-ratelimit-cell", email: "sam@example.test", name: "Sam" };
      const db = await getDb();
      const now = new Date();
      const { operatorVoiceProfiles } = await import("@/db/schema");
      await db
        .insert(operatorVoiceProfiles)
        .values({
          userId: caller.id,
          callbackPhoneE164: "+19025550999",
          cellularCallingEnabled: true,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoNothing();
      const one = await startCellularCall({ businessId: DETAILING_BUSINESS_ID, user: caller, conversationId: first.id, clientCallId: crypto.randomUUID() });
      expect(one.ok).toBe(true);
      const two = await startCellularCall({ businessId: DETAILING_BUSINESS_ID, user: caller, conversationId: second.id, clientCallId: crypto.randomUUID() });
      expect(two.ok).toBe(false);
      if (!two.ok) {
        expect(two.code).toBe("RATE_LIMIT");
        expect(two.status).toBe(429);
      }
      expect(createdLegs).toHaveLength(1);
    } finally {
      process.env.VOICE_RATE_LIMIT_PER_USER_PER_MINUTE = "100";
      resetEnvCache();
    }
  });
});

describe("cellular idempotency", () => {
  it("double-tap places a single provider leg", async () => {
    const { id } = await seedConversation();
    const clientCallId = crypto.randomUUID();
    const first = await startCellularCall({ businessId: DETAILING_BUSINESS_ID, user: alexUser, conversationId: id, clientCallId });
    expect(first.ok).toBe(true);
    const second = await startCellularCall({ businessId: DETAILING_BUSINESS_ID, user: alexUser, conversationId: id, clientCallId });
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.code).toBe("ALREADY_DIALED");
    expect(createdLegs).toHaveLength(1);
  });

  it("replays an in-flight claim without a second provider leg", async () => {
    const db = await getDb();
    const { id } = await seedConversation();
    const clientCallId = crypto.randomUUID();
    const callId = newId();
    const now = new Date();
    await db.insert(calls).values({ businessId: DETAILING_BUSINESS_ID, callerIdE164: DETAILING_PHONE_E164,
      id: callId,
      conversationId: id,
      clientCallId,
      remotePhoneE164: `+19025550142`,
      direction: "outbound",
      kind: "human",
      mode: "cellular",
      status: "initiated",
      initiatedByUserId: alexUser.id,
      initiatedByName: alexUser.name,
      createdAt: now,
      updatedAt: now,
    });
    const replay = await startCellularCall({ businessId: DETAILING_BUSINESS_ID, user: alexUser, conversationId: id, clientCallId });
    expect(replay.ok).toBe(true);
    if (replay.ok) {
      expect(replay.callId).toBe(callId);
      expect(replay.replayed).toBe(true);
    }
    expect(createdLegs).toHaveLength(0);
  });

  it("does not redial an ambiguous provider failure and rejects cross-user reuse", async () => {
    const { id } = await seedConversation();
    const clientCallId = crypto.randomUUID();
    failNextCreate = true;
    const failed = await startCellularCall({ businessId: DETAILING_BUSINESS_ID, user: alexUser, conversationId: id, clientCallId });
    expect(failed.ok).toBe(false);
    if (!failed.ok) {
      expect(failed.code).toBe("PROVIDER_ERROR");
      expect(failed.status).toBe(502);
    }
    failNextCreate = false;
    const retry = await startCellularCall({ businessId: DETAILING_BUSINESS_ID, user: alexUser, conversationId: id, clientCallId });
    expect(retry.ok).toBe(false);
    expect(createdLegs).toHaveLength(0);

    const other = await seedConversation();
    const conflict = await startCellularCall({ businessId: DETAILING_BUSINESS_ID, user: samUser, conversationId: other.id, clientCallId });
    expect(conflict.ok).toBe(false);
    if (!conflict.ok) expect(conflict.code).toBe("IDEMPOTENCY_CONFLICT");
  });
});

describe("private cellular conference", () => {
  beforeEach(() => { process.env.TWILIO_CELLULAR_BRIDGE_MODE = "conference-small"; resetEnvCache(); });

  it("joins operator first, dials customer once, and uses the business caller ID", async () => {
    const { id, phone } = await seedConversation();
    const clientCallId = crypto.randomUUID();
    const started = await startCellularCall({ businessId: DETAILING_BUSINESS_ID, user: alexUser, conversationId: id, clientCallId });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    const db = await getDb();
    let [row] = await db.select().from(calls).where(eq(calls.id, started.callId));
    expect(row?.cellularBridgeMode).toBe("conference-small");
    expect(row?.conferenceName).toMatch(/^obp-/);
    expect(createdLegs[0]?.to).toBe(ALEX_NUMBER);
    expect(createdLegs[0]?.twiml).toContain('jitterBufferSize="small"');
    expect(createdLegs[0]?.twiml).toContain('waitUrl=""');
    expect(createdLegs[0]?.twiml).not.toContain(phone);
    expect(customerLegs).toHaveLength(0);
    const sid = row!.twilioParentSid!;
    const conferenceSid = `CF${newId().replace(/-/g, "")}`;
    const joined = { AccountSid: process.env.TWILIO_ACCOUNT_SID!, CallSid: sid, ConferenceSid: conferenceSid, FriendlyName: row!.conferenceName!, StatusCallbackEvent: "participant-join" };
    expect((await conferenceStatusPost(signedConferenceStatus(started.callId, "conference", joined))).status).toBe(200);
    expect((await conferenceStatusPost(signedConferenceStatus(started.callId, "conference", joined))).status).toBe(200);
    expect(customerLegs).toHaveLength(1);
    expect(customerLegs[0]?.to).toBe(phone);
    expect(customerLegs[0]?.from).toBe(DETAILING_PHONE_E164);
    expect(customerLegs[0]?.twiml).toContain(row!.conferenceName!);
    expect(customerLegs[0]?.twiml).toContain('jitterBufferSize="small"');
    expect(customerLegs[0]?.twiml).not.toContain(ALEX_NUMBER);
    [row] = await db.select().from(calls).where(eq(calls.id, started.callId));
    expect(row?.conferenceSid).toBe(conferenceSid);
    expect(row?.twilioChildSid).toMatch(/^CA/);
    const replay = await startCellularCall({ businessId: DETAILING_BUSINESS_ID, user: alexUser, conversationId: id, clientCallId });
    expect(replay.ok).toBe(false);
    expect(createdLegs).toHaveLength(1);
  });

  it("supports medium and prevents customer dialing after operator no-answer", async () => {
    process.env.TWILIO_CELLULAR_BRIDGE_MODE = "conference-medium"; resetEnvCache();
    expect(buildConferenceTwiml({ name: "private-test", callId: newId(), buffer: "medium" })).toContain('jitterBufferSize="medium"');
    const { id } = await seedConversation();
    const started = await startCellularCall({ businessId: DETAILING_BUSINESS_ID, user: alexUser, conversationId: id, clientCallId: crypto.randomUUID() });
    if (!started.ok) throw new Error("Call did not start");
    const db = await getDb();
    const [row] = await db.select().from(calls).where(eq(calls.id, started.callId));
    expect(createdLegs[0]?.twiml).toContain('jitterBufferSize="medium"');
    await conferenceStatusPost(signedConferenceStatus(started.callId, "operator", { AccountSid: process.env.TWILIO_ACCOUNT_SID!, CallSid: row!.twilioParentSid!, CallStatus: "no-answer" }));
    expect(customerLegs).toHaveLength(0);
    const [final] = await db.select().from(calls).where(eq(calls.id, started.callId));
    expect(final?.status).toBe("no-answer");
  });

  it("releases operator after customer no-answer and both legs on app hangup", async () => {
    const { id } = await seedConversation();
    const started = await startCellularCall({ businessId: DETAILING_BUSINESS_ID, user: alexUser, conversationId: id, clientCallId: crypto.randomUUID() });
    if (!started.ok) throw new Error("Call did not start");
    const db = await getDb();
    let [row] = await db.select().from(calls).where(eq(calls.id, started.callId));
    await conferenceStatusPost(signedConferenceStatus(started.callId, "conference", { AccountSid: process.env.TWILIO_ACCOUNT_SID!, CallSid: row!.twilioParentSid!, ConferenceSid: `CF${newId().replace(/-/g, "")}`, FriendlyName: row!.conferenceName!, StatusCallbackEvent: "participant-join" }));
    [row] = await db.select().from(calls).where(eq(calls.id, started.callId));
    await conferenceStatusPost(signedConferenceStatus(started.callId, "customer", { AccountSid: process.env.TWILIO_ACCOUNT_SID!, CallSid: row!.twilioChildSid!, CallStatus: "no-answer" }));
    expect(completedSids).toContain(row!.twilioParentSid);
    const [final] = await db.select().from(calls).where(eq(calls.id, started.callId));
    expect(final?.status).toBe("no-answer");
    const second = await seedConversation();
    const started2 = await startCellularCall({ businessId: DETAILING_BUSINESS_ID, user: alexUser, conversationId: second.id, clientCallId: crypto.randomUUID() });
    if (!started2.ok) throw new Error("Call did not start");
    let [row2] = await db.select().from(calls).where(eq(calls.id, started2.callId));
    await conferenceStatusPost(signedConferenceStatus(started2.callId, "conference", { AccountSid: process.env.TWILIO_ACCOUNT_SID!, CallSid: row2!.twilioParentSid!, ConferenceSid: `CF${newId().replace(/-/g, "")}`, FriendlyName: row2!.conferenceName!, StatusCallbackEvent: "participant-join" }));
    [row2] = await db.select().from(calls).where(eq(calls.id, started2.callId));
    await cancelCellularCall({ callId: started2.callId });
    expect(completedSids).toContain(row2!.twilioParentSid);
    expect(completedSids).toContain(row2!.twilioChildSid);
  });

  it("ends the other leg on operator or customer hangup after answer", async () => {
    for (const endingRole of ["operator", "customer"] as const) {
      const { id } = await seedConversation();
      const started = await startCellularCall({ businessId: DETAILING_BUSINESS_ID, user: alexUser, conversationId: id, clientCallId: crypto.randomUUID() });
      if (!started.ok) throw new Error("Call did not start");
      const db = await getDb();
      let [row] = await db.select().from(calls).where(eq(calls.id, started.callId));
      await conferenceStatusPost(signedConferenceStatus(started.callId, "conference", { AccountSid: process.env.TWILIO_ACCOUNT_SID!, CallSid: row!.twilioParentSid!, ConferenceSid: `CF${newId().replace(/-/g, "")}`, FriendlyName: row!.conferenceName!, StatusCallbackEvent: "participant-join" }));
      [row] = await db.select().from(calls).where(eq(calls.id, started.callId));
      await conferenceStatusPost(signedConferenceStatus(started.callId, "customer", { AccountSid: process.env.TWILIO_ACCOUNT_SID!, CallSid: row!.twilioChildSid!, CallStatus: "in-progress" }));
      const endingSid = endingRole === "operator" ? row!.twilioParentSid! : row!.twilioChildSid!;
      const peerSid = endingRole === "operator" ? row!.twilioChildSid! : row!.twilioParentSid!;
      await conferenceStatusPost(signedConferenceStatus(started.callId, endingRole, { AccountSid: process.env.TWILIO_ACCOUNT_SID!, CallSid: endingSid, CallStatus: "completed", CallDuration: "20" }));
      expect(completedSids).toContain(peerSid);
      const [final] = await db.select().from(calls).where(eq(calls.id, started.callId));
      expect(final?.status).toBe("completed");
    }
  });

  it("falls back to direct for invalid bridge configuration", async () => {
    process.env.TWILIO_CELLULAR_BRIDGE_MODE = "invalid"; resetEnvCache();
    const { id } = await seedConversation();
    const started = await startCellularCall({ businessId: DETAILING_BUSINESS_ID, user: alexUser, conversationId: id, clientCallId: crypto.randomUUID() });
    expect(started.ok).toBe(true);
    expect(createdLegs[0]?.twiml).toContain("<Number>");
    expect(customerLegs).toHaveLength(0);
  });

  it("rejects forged conference callbacks", async () => {
    const { id } = await seedConversation();
    const started = await startCellularCall({ businessId: DETAILING_BUSINESS_ID, user: alexUser, conversationId: id, clientCallId: crypto.randomUUID() });
    if (!started.ok) throw new Error("Call did not start");
    const db = await getDb();
    const [row] = await db.select().from(calls).where(eq(calls.id, started.callId));
    const payload = { AccountSid: process.env.TWILIO_ACCOUNT_SID!, CallSid: row!.twilioParentSid!, ConferenceSid: `CF${newId().replace(/-/g, "")}`, FriendlyName: row!.conferenceName!, StatusCallbackEvent: "participant-join" };
    expect((await conferenceStatusPost(signedConferenceStatus(started.callId, "conference", payload, "wrong"))).status).toBe(403);
    expect(customerLegs).toHaveLength(0);
  });
});

describe("cellular hangup", () => {
  it("completes the Twilio leg for an active call", async () => {
    const { id, phone } = await seedConversation();
    const parentSid = `CA${newId().replace(/-/g, "").slice(0, 30)}hang`;
    const callId = await seedCellularRow({ conversationId: id, phone, parentSid, status: "in-progress" });
    const response = await hangupPost(authedPost("/api/voice/cellular/hangup", { callId }));
    expect(response.status).toBe(200);
    expect(completedSids).toEqual([parentSid]);
  });

  it("cancels locally when Twilio was never reached and ignores ended calls", async () => {
    const { id, phone } = await seedConversation();
    const pending = await seedCellularRow({ conversationId: id, phone, parentSid: null, status: "initiated" });
    const result = await cancelCellularCall({ callId: pending });
    expect(result).toEqual({ ok: true, alreadyEnded: false });
    expect(completedSids).toHaveLength(0);
    const db = await getDb();
    const [row] = await db.select().from(calls).where(eq(calls.id, pending));
    expect(row?.status).toBe("canceled");

    const ended = await seedCellularRow({ conversationId: id, phone, status: "completed" });
    const again = await cancelCellularCall({ callId: ended });
    expect(again).toEqual({ ok: true, alreadyEnded: true });
  });

  it("404s unknown calls and refuses browser rows", async () => {
    const missing = await cancelCellularCall({ callId: newId() });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.status).toBe(404);

    const { id, phone } = await seedConversation();
    const db = await getDb();
    const browserId = newId();
    const now = new Date();
    await db.insert(calls).values({ businessId: DETAILING_BUSINESS_ID, callerIdE164: DETAILING_PHONE_E164,
      id: browserId,
      conversationId: id,
      clientCallId: crypto.randomUUID(),
      remotePhoneE164: phone,
      direction: "outbound",
      kind: "human",
      mode: "browser",
      status: "in-progress",
      initiatedByUserId: alexUser.id,
      initiatedByName: alexUser.name,
      createdAt: now,
      updatedAt: now,
    });
    const wrong = await cancelCellularCall({ callId: browserId });
    expect(wrong.ok).toBe(false);
    if (!wrong.ok) expect(wrong.code).toBe("WRONG_MODE");
  });
});

describe("cellular status transitions", () => {
  it("advances queued to completed with duration and the child leg", async () => {
    const { id, phone } = await seedConversation();
    const callId = await seedCellularRow({ conversationId: id, phone, parentSid: `CA${newId().replace(/-/g, "").slice(0, 30)}cell`, status: "dialing" });
    const db = await getDb();
    const [row] = await db.select().from(calls).where(eq(calls.id, callId));
    const parentSid = row!.twilioParentSid!;

    const queued = await voiceStatusPost(signedVoiceStatus({ CallSid: parentSid, CallStatus: "queued" }));
    expect(queued.status).toBe(200);
    const ringing = await voiceStatusPost(signedVoiceStatus({ CallSid: parentSid, CallStatus: "ringing" }));
    expect(ringing.status).toBe(200);
    const answered = await voiceStatusPost(signedVoiceStatus({ CallSid: parentSid, CallStatus: "in-progress" }));
    expect(answered.status).toBe(200);
    const done = await voiceStatusPost(
      signedVoiceStatus({
        CallSid: parentSid,
        CallStatus: "completed",
        CallDuration: "63",
        DialCallSid: "CAchildcell00000000000000000001",
        DialCallStatus: "completed",
        DialCallDuration: "55",
      }),
    );
    expect(done.status).toBe(200);
    const [final] = await db.select().from(calls).where(eq(calls.id, callId));
    expect(final?.status).toBe("completed");
    expect(final?.durationSeconds).toBe(55);
    expect(final?.twilioChildSid).toBe("CAchildcell00000000000000000001");
    expect(final?.answeredAt).not.toBeNull();
    expect(final?.endedAt).not.toBeNull();
  });

  it("validates webhook signatures on cellular legs", async () => {
    const { id, phone } = await seedConversation();
    const callId = await seedCellularRow({
      conversationId: id,
      phone,
      parentSid: `CA${newId().replace(/-/g, "").slice(0, 30)}sigx`,
      status: "dialing",
    });
    const db = await getDb();
    const [row] = await db.select().from(calls).where(eq(calls.id, callId));
    const forged = await voiceStatusPost(signedVoiceStatus({ CallSid: row!.twilioParentSid!, CallStatus: "completed" }, "nope"));
    expect(forged.status).toBe(403);
    const [unchanged] = await db.select().from(calls).where(eq(calls.id, callId));
    expect(unchanged?.status).toBe("dialing");
  });
});
