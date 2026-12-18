import { notFound, redirect } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { businessMemberships, businesses, campaigns } from "@/db/schema";
import { requireSession } from "@/lib/business/load";
import { workspacePath } from "@/lib/business/paths";
import { getDb } from "@/lib/db";

export const dynamic = "force-dynamic";

export default async function LegacyCampaignPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireSession();
  const { id } = await params;
  const db = await getDb();
  const [row] = await db
    .select({ slug: businesses.slug })
    .from(campaigns)
    .innerJoin(businesses, eq(businesses.id, campaigns.businessId))
    .innerJoin(
      businessMemberships,
      and(
        eq(businessMemberships.businessId, campaigns.businessId),
        eq(businessMemberships.userId, user.id),
        eq(businessMemberships.status, "active"),
      ),
    )
    .where(eq(campaigns.id, id))
    .limit(1);
  if (!row) notFound();
  redirect(workspacePath(row.slug, `/campaigns/${id}`));
}
