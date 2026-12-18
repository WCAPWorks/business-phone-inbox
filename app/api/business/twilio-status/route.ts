import { withBusinessJson } from "@/lib/api/guard";
import { requirePermission } from "@/lib/business/permissions";
import { getTwilioStatus, listAccountNumbers } from "@/lib/twilio/connection";
import { noStoreJson } from "@/lib/security/origin";

export const dynamic = "force-dynamic";

/** Read-only Twilio connection checklist + account numbers for onboarding. */
export async function GET(request: Request) {
  return withBusinessJson(request, async (_user, access) => {
    requirePermission(access, "configure_telecom");
    const status = await getTwilioStatus(access.business.id);
    let accountNumbers: Awaited<ReturnType<typeof listAccountNumbers>> = [];
    let accountNumbersError: string | null = null;
    if (status.credentialsConfigured) {
      try {
        accountNumbers = await listAccountNumbers();
      } catch {
        accountNumbersError = "Your Twilio numbers could not be listed. Check the server credentials and try again.";
      }
    }
    return noStoreJson({ ...status, accountNumbers, accountNumbersError });
  });
}
