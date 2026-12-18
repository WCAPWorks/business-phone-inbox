import { z } from "zod";
import { withBusinessJson } from "@/lib/api/guard";
import { requirePermission, roleHasPermission } from "@/lib/business/permissions";
import { addBusinessPhone, getWorkspaceSettings, listBusinessPhones, removeBusinessPhone, updateWorkspaceSettings } from "@/lib/business/settings";
import { noStoreJson } from "@/lib/security/origin";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return withBusinessJson(request, async (_user, access) => {
    const [settings, phones] = await Promise.all([
      getWorkspaceSettings(access.business.id),
      listBusinessPhones(access.business.id),
    ]);
    // Telephony identifiers and call-routing configuration are
    // configure_telecom data. Other members keep the read-only summary
    // (name, hours, mode) without provider SIDs or forwarding targets.
    if (!roleHasPermission(access.membership.role, "configure_telecom")) {
      return noStoreJson({
        settings: { ...settings, voiceForwardingE164: null, voicemailGreetingUrl: null },
        phones: phones.map((phone) => ({ ...phone, twilioPhoneNumberSid: null })),
        role: access.membership.role,
      });
    }
    return noStoreJson({ settings, phones, role: access.membership.role });
  });
}

const hoursSchema = z.record(
  z.string(),
  z.tuple([z.string().regex(/^\d{2}:\d{2}$/), z.string().regex(/^\d{2}:\d{2}$/) ]).nullable(),
).nullable();

const patchSchema = z.object({
  name: z.string().min(1).max(80).optional(),
  timeZone: z.string().min(1).max(64).optional(),
  voiceMode: z.enum(["disabled", "external_receptionist", "in_app"]).optional(),
  voiceForwardingE164: z.string().max(32).nullable().optional(),
  voiceRingTimeoutSeconds: z.number().int().min(5).max(60).optional(),
  businessHours: hoursSchema.optional(),
  afterHoursBehavior: z.enum(["voicemail", "forwarding", "external_receptionist"]).optional(),
  voicemailGreetingUrl: z.string().max(500).nullable().optional(),
  accentColor: z.string().max(16).optional(),
});

const VOICE_KEYS = ["voiceMode", "voiceForwardingE164", "voiceRingTimeoutSeconds", "afterHoursBehavior", "voicemailGreetingUrl"] as const;

export async function PATCH(request: Request) {
  return withBusinessJson(request, async (_user, access) => {
    let json: unknown;
    try {
      json = await request.json();
    } catch {
      return noStoreJson({ error: "Invalid settings.", code: "BAD_REQUEST" }, 400);
    }
    const parsed = patchSchema.safeParse(json);
    if (!parsed.success) return noStoreJson({ error: "Invalid settings.", code: "BAD_REQUEST" }, 400);
    const touchesVoice = VOICE_KEYS.some((key) => key in parsed.data);
    requirePermission(access, touchesVoice ? "configure_telecom" : "manage_workspace");
    const settings = await updateWorkspaceSettings(access.business.id, parsed.data);
    return noStoreJson({ settings });
  });
}

const phoneSchema = z.object({
  phoneE164: z.string().min(5).max(32),
  twilioPhoneNumberSid: z.string().max(64).nullable().optional(),
  makePrimary: z.boolean().optional(),
  voiceEnabled: z.boolean().optional(),
  smsEnabled: z.boolean().optional(),
});

export async function POST(request: Request) {
  return withBusinessJson(request, async (user, access) => {
    requirePermission(access, "configure_telecom");
    let json: unknown;
    try {
      json = await request.json();
    } catch {
      return noStoreJson({ error: "Invalid phone number.", code: "BAD_REQUEST" }, 400);
    }
    const parsed = phoneSchema.safeParse(json);
    if (!parsed.success) return noStoreJson({ error: "Invalid phone number.", code: "BAD_REQUEST" }, 400);
    const phone = await addBusinessPhone({ businessId: access.business.id, actorUserId: user.id, ...parsed.data });
    return noStoreJson({ phone });
  });
}

export async function DELETE(request: Request) {
  return withBusinessJson(request, async (user, access) => {
    requirePermission(access, "configure_telecom");
    const phoneId = new URL(request.url).searchParams.get("phoneId") ?? "";
    if (!phoneId) return noStoreJson({ error: "Missing phone id.", code: "BAD_REQUEST" }, 400);
    try {
      return noStoreJson(await removeBusinessPhone({ businessId: access.business.id, phoneId, actorUserId: user.id }));
    } catch (error) {
      const status = (error as { status?: number }).status ?? 500;
      const code = (error as { code?: string }).code;
      return noStoreJson({ error: error instanceof Error ? error.message : "Request failed.", code }, status);
    }
  });
}
