import { getInstallationStatus } from "@/lib/install/bootstrap";
import { noStoreJson } from "@/lib/security/origin";

export const dynamic = "force-dynamic";

/** Public: reveals only whether first-run setup is complete. */
export async function GET() {
  try {
    const status = await getInstallationStatus();
    return noStoreJson(status);
  } catch {
    return noStoreJson({ error: "Setup status is unavailable.", code: "STATUS_UNAVAILABLE" }, 503);
  }
}
