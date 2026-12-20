import { z } from "zod";
import { withBusinessJson } from "@/lib/api/guard";
import { requireInstallationTelecomAdmin } from "@/lib/business/access";
import { requirePermission } from "@/lib/business/permissions";
import { requireRecentAdminAuth } from "@/lib/security/admin-reauth";
import { noStoreJson } from "@/lib/security/origin";
import {
  disconnectAppTwilioAccount,
  listRecentProvisioningSnapshots,
  updateAppTelecomFlags,
  validateAndSaveTwilioAccount,
} from "@/lib/twilio/provisioning";
import { getMaskedTelecomSummary } from "@/lib/twilio/runtime-config";

export const dynamic = "force-dynamic";

const putSchema = z.object({
  accountSid: z.string().min(10).max(64).optional(),
  authToken: z.string().min(10).max(128).optional(),
  apiKeySid: z.string().max(64).nullable().optional(),
  apiKeySecret: z.string().max(128).nullable().optional(),
  voiceApiKeySid: z.string().max(64).nullable().optional(),
  voiceApiKeySecret: z.string().max(128).nullable().optional(),
  liveSendEnabled: z.boolean().optional(),
  voiceEnabled: z.boolean().optional(),
  allowNewOutbound: z.boolean().optional(),
  allowLiveSmsCampaigns: z.boolean().optional(),
});

export async function GET(request: Request) {
  return withBusinessJson(request, async (_user, access) => {
    requirePermission(access, "configure_telecom");
    const [summary, snapshots] = await Promise.all([
      getMaskedTelecomSummary(),
      listRecentProvisioningSnapshots(access.business.id, 10),
    ]);
    return noStoreJson({ summary, snapshots });
  });
}

export async function PUT(request: Request) {
  return withBusinessJson(request, async (user, access) => {
    await requireInstallationTelecomAdmin(user.id, access);
    await requireRecentAdminAuth(request, user);
    let json: unknown;
    try {
      json = await request.json();
    } catch {
      return noStoreJson({ error: "Invalid request.", code: "BAD_REQUEST" }, 400);
    }
    const parsed = putSchema.safeParse(json);
    if (!parsed.success) {
      return noStoreJson({ error: "Check your Twilio details and try again.", code: "BAD_REQUEST" }, 400);
    }
    const data = parsed.data;
    if (data.accountSid && data.authToken) {
      const result = await validateAndSaveTwilioAccount({
        accountSid: data.accountSid,
        authToken: data.authToken,
        apiKeySid: data.apiKeySid,
        apiKeySecret: data.apiKeySecret,
        voiceApiKeySid: data.voiceApiKeySid,
        voiceApiKeySecret: data.voiceApiKeySecret,
        actorUserId: user.id,
        businessId: access.business.id,
      });
      return noStoreJson(result);
    }
    if (
      data.liveSendEnabled !== undefined ||
      data.voiceEnabled !== undefined ||
      data.allowNewOutbound !== undefined ||
      data.allowLiveSmsCampaigns !== undefined
    ) {
      const summary = await updateAppTelecomFlags({
        businessId: access.business.id,
        actorUserId: user.id,
        liveSendEnabled: data.liveSendEnabled,
        voiceEnabled: data.voiceEnabled,
        allowNewOutbound: data.allowNewOutbound,
        allowLiveSmsCampaigns: data.allowLiveSmsCampaigns,
      });
      return noStoreJson({ summary, warnings: [] });
    }
    return noStoreJson(
      { error: "Enter both your Twilio Account SID and Auth Token to connect.", code: "BAD_REQUEST" },
      400,
    );
  });
}

export async function DELETE(request: Request) {
  return withBusinessJson(request, async (user, access) => {
    await requireInstallationTelecomAdmin(user.id, access);
    await requireRecentAdminAuth(request, user);
    return noStoreJson(await disconnectAppTwilioAccount({ businessId: access.business.id, actorUserId: user.id }));
  });
}
