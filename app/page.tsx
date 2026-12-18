import { redirect } from "next/navigation";
import { getAppSession } from "@/lib/auth/session";
import { listMemberships } from "@/lib/business/access";
import { redirectToWorkspace } from "@/lib/business/load";
import { getInstallationStatus } from "@/lib/install/bootstrap";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  try {
    const session = await getAppSession();
    if (session) {
      const status = await getInstallationStatus();
      if (!status.initialized) {
        const memberships = await listMemberships(session.user.id);
        if (memberships.length === 0) redirect("/setup");
      }
    }
  } catch {
    // Fall through: workspace resolution surfaces the real error.
  }
  await redirectToWorkspace("/inbox");
}
