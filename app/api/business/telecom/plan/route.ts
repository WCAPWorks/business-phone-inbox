import { z } from "zod";
import { withBusinessJson } from "@/lib/api/guard";
import { requirePermission } from "@/lib/business/permissions";
import { noStoreJson } from "@/lib/security/origin";
import { createProvisioningPlan } from "@/lib/twilio/provisioning";

export const dynamic = "force-dynamic";

const schema = z.object({
  twilioPhoneNumberSid: z.string().regex(/^PN[0-9a-fA-F]{32}$/),
  capabilities: z.object({
    sms: z.boolean(),
    outboundVoice: z.boolean(),
    inboundVoice: z.boolean(),
    externalReceptionist: z.boolean(),
    enableLiveSendNow: z.boolean().optional(),
    forwardingE164: z.string().max(32).nullable().optional(),
  }),
});

export async function POST(request: Request) {
  return withBusinessJson(request, async (user, access) => {
    requirePermission(access, "configure_telecom");
    let json: unknown;
    try {
      json = await request.json();
    } catch {
      return noStoreJson({ error: "Invalid setup plan request.", code: "BAD_REQUEST" }, 400);
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      return noStoreJson({ error: "Choose a valid phone number and communication options.", code: "BAD_REQUEST" }, 400);
    }
    const plan = await createProvisioningPlan({
      businessId: access.business.id,
      actorUserId: user.id,
      twilioPhoneNumberSid: parsed.data.twilioPhoneNumberSid,
      capabilities: parsed.data.capabilities,
    });
    return noStoreJson({ plan });
  });
}
