import { createHash, randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { calls, conversations } from "@/db/schema";
import { POST as nativeToken } from "@/app/api/voice/native/token/route";
import { exchangeMobileCode, issueMobileCode } from "@/lib/auth/mobile";
import { DETAILING_BUSINESS_ID } from "@/lib/business/ids";
import { newId } from "@/lib/crypto";
import { getDb } from "@/lib/db";
import { resetEnvCache } from "@/lib/env";
import { claimDialForCall } from "@/lib/voice/twiml";

async function mobileAccess() {
  const verifier = randomBytes(32).toString("base64url");
  const code = await issueMobileCode({ id: "user-alex", email: "alex@example.test", name: "Alex" }, createHash("sha256").update(verifier).digest("base64url"));
  return (await exchangeMobileCode(code, verifier)).accessToken;
}

describe("native call authorization", () => {
  beforeEach(() => { process.env.TWILIO_VOICE_ENABLED = "true"; resetEnvCache(); });

  it("ties the token to a workspace conversation and stored business caller ID", async () => {
    const db = await getDb();
    const conversationId = newId();
    const now = new Date();
    await db.insert(conversations).values({ id: conversationId, businessId: DETAILING_BUSINESS_ID, remotePhoneE164: "+19025550123", createdAt: now, updatedAt: now });
    const access = await mobileAccess();
    const clientCallId = newId();
    const request = (business: string, body: unknown) => new Request(`http://127.0.0.1:3000/api/voice/native/token?business=${business}`, {
      method: "POST", headers: { authorization: `Bearer ${access}`, "content-type": "application/json" }, body: JSON.stringify(body),
    });
    expect((await nativeToken(request("detailing", { conversationId, clientCallId, callerId: "+19025559999" }))).status).toBe(400);
    expect((await nativeToken(request("works", { conversationId, clientCallId: newId() }))).status).toBe(404);
    const response = await nativeToken(request("detailing", { conversationId, clientCallId }));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.to).toBe("+19025550123");
    expect(body.callerId).toBeUndefined();
    const [row] = await db.select().from(calls).where(eq(calls.clientCallId, clientCallId));
    expect(row?.mode).toBe("native");
    expect(row?.callerIdE164).toBe("+19025550101");
    expect(await claimDialForCall({ clientCallId, parentSid: "CAwrongnative", to: "+19025559999" })).toMatchObject({ ok: false, reason: "destination_mismatch" });
  });
});
