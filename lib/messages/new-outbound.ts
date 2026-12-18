import { isBusinessPrimaryPhone } from "@/lib/business/access";
import { getEnv } from "@/lib/env";
import { destinationRejection, normalizeToE164 } from "@/lib/phone";
import { createConversationForOutbound } from "@/lib/messages/send";

export async function startOutboundConversation(businessId: string, rawPhone: string) {
  const env = getEnv();
  if (!env.ALLOW_NEW_OUTBOUND) {
    throw Object.assign(new Error("New outbound conversations are disabled."), {
      status: 403,
      code: "NEW_OUTBOUND_DISABLED",
    });
  }
  const e164 = normalizeToE164(rawPhone);
  if (!e164) {
    throw Object.assign(new Error("Enter a valid phone number."), { status: 400, code: "INVALID_PHONE" });
  }
  if (await isBusinessPrimaryPhone(businessId, e164)) {
    throw Object.assign(new Error("That is this workspace's own sending number, so a message would loop back to itself. Choose a different destination number to test or reach another line."), { status: 400, code: "INVALID_PHONE" });
  }
  const rejection = destinationRejection(e164);
  if (rejection) {
    throw Object.assign(new Error(rejection), { status: 400, code: "DESTINATION_NOT_ALLOWED" });
  }
  return createConversationForOutbound(businessId, e164);
}
