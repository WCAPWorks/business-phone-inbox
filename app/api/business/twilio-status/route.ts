import { withBusinessJson } from "@/lib/api/guard";
import { requireInstallationTelecomAdmin } from "@/lib/business/access";
import { requirePermission } from "@/lib/business/permissions";
import { getTwilioStatus, listAccountNumbers } from "@/lib/twilio/connection";
import { noStoreJson } from "@/lib/security/origin";

export const dynamic = "force-dynamic";

/** Read-only Twilio connection checklist + account numbers for onboarding. */
export async function GET(request: Request) {
  return withBusinessJson(request, async (user, access) => {
    requirePermission(access, "configure_telecom");
    const status = await getTwilioStatus(access.business.id);
    let accountNumbers: Awaited<ReturnType<typeof listAccountNumbers>> = [];
    let accountNumbersError: string | null = null;
    if (status.credentialsConfigured) {
      let canListAccount = false;
      try {
        await requireInstallationTelecomAdmin(user.id, access);
        canListAccount = true;
      } catch {
        canListAccount = false;
      }
      if (canListAccount) {
        try {
          accountNumbers = await listAccountNumbers(access.business.id);
        } catch {
          accountNumbersError = "Your Twilio numbers could not be listed. Check the server credentials and try again.";
        }
      }
    }
    return noStoreJson({ ...status, accountNumbers, accountNumbersError });
  });
}
