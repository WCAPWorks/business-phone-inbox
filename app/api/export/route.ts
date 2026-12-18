import { withBusinessJson } from "@/lib/api/guard";
import { requirePermission } from "@/lib/business/permissions";
import { EXPORT_TYPES, exportCsv, type ExportType } from "@/lib/export/service";
import { noStoreJson } from "@/lib/security/origin";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return withBusinessJson(request, async (_user, access) => {
    requirePermission(access, "export_data");
    const type = new URL(request.url).searchParams.get("type") ?? "";
    if (!(EXPORT_TYPES as readonly string[]).includes(type)) {
      return noStoreJson({ error: "Choose contacts, messages, or calls to export.", code: "BAD_TYPE" }, 400);
    }
    const { csv, truncated, rows } = await exportCsv(access.business.id, type as ExportType);
    return new Response(csv, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="business-phone-inbox-${type}-export.csv"`,
        "Cache-Control": "private, no-store, max-age=0",
        "X-Export-Rows": String(rows),
        "X-Export-Truncated": truncated ? "1" : "0",
      },
    });
  });
}
