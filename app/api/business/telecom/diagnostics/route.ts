import { withBusinessJson } from "@/lib/api/guard";
import { requirePermission } from "@/lib/business/permissions";
import { noStoreJson } from "@/lib/security/origin";
import { buildSanitizedDiagnosticReport, runConnectionDiagnostics } from "@/lib/twilio/diagnostics";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return withBusinessJson(request, async (_user, access) => {
    requirePermission(access, "configure_telecom");
    const url = new URL(request.url);
    if (url.searchParams.get("format") === "report") {
      const report = await buildSanitizedDiagnosticReport(access.business.id);
      return noStoreJson({ report });
    }
    const live = url.searchParams.get("live") === "1";
    const diagnostics = await runConnectionDiagnostics(access.business.id, { live });
    return noStoreJson(diagnostics);
  });
}
