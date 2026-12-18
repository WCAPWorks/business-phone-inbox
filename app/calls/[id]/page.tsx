import { notFound, redirect } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { businessMemberships, businesses, calls } from "@/db/schema";
import { requireSession } from "@/lib/business/load";
import { workspacePath } from "@/lib/business/paths";
import { getDb } from "@/lib/db";

export const dynamic = "force-dynamic";

export default async function LegacyCallPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireSession();
  const { id } = await params;
  const db = await getDb();
  const [row] = await db
    .select({ slug: businesses.slug })
    .from(calls)
    .innerJoin(businesses, eq(businesses.id, calls.businessId))
    .innerJoin(
      businessMemberships,
      and(
        eq(businessMemberships.businessId, calls.businessId),
        eq(businessMemberships.userId, user.id),
        eq(businessMemberships.status, "active"),
      ),
    )
    .where(eq(calls.id, id))
    .limit(1);
  if (!row) notFound();
  redirect(workspacePath(row.slug, `/calls/${id}`));
}
