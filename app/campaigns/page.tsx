import { redirectToWorkspace } from "@/lib/business/load";

export const dynamic = "force-dynamic";

export default async function LegacyCampaignsPage() {
  await redirectToWorkspace("/campaigns");
}
