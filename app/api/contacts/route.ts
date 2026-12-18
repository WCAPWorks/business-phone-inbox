import { z } from "zod";
import { withBusinessJson } from "@/lib/api/guard";
import { requirePermission } from "@/lib/business/permissions";
import { createContact, listContacts } from "@/lib/contacts/service";
import { normalizeToE164 } from "@/lib/phone";
import { noStoreJson } from "@/lib/security/origin";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return withBusinessJson(request, async (_user, access) => {
    requirePermission(access, "view_conversations");
    const url = new URL(request.url);
    const query = url.searchParams.get("q") ?? undefined;
    const limit = Number(url.searchParams.get("limit") ?? "100");
    const offset = Number(url.searchParams.get("offset") ?? "0");
    const result = await listContacts({ businessId: access.business.id, query, limit, offset });
    return noStoreJson(result);
  });
}

const createSchema = z.object({
  phoneE164: z.string().min(5).max(32),
  displayName: z.string().max(120).nullable().optional(),
  email: z.string().email().max(254).nullable().optional(),
  company: z.string().max(120).nullable().optional(),
  tags: z.array(z.string().max(40)).max(20).optional(),
  notes: z.string().max(4000).nullable().optional(),
});

export async function POST(request: Request) {
  return withBusinessJson(request, async (_user, access) => {
    requirePermission(access, "manage_contacts");
    let json: unknown;
    try {
      json = await request.json();
    } catch {
      return noStoreJson({ error: "Invalid contact.", code: "BAD_REQUEST" }, 400);
    }
    const parsed = createSchema.safeParse(json);
    if (!parsed.success) return noStoreJson({ error: "Invalid contact details.", code: "BAD_REQUEST" }, 400);
    const contact = await createContact({
      businessId: access.business.id,
      phoneE164: parsed.data.phoneE164,
      displayName: parsed.data.displayName ?? null,
      email: parsed.data.email ?? null,
      company: parsed.data.company ?? null,
      tags: parsed.data.tags ?? [],
      notes: parsed.data.notes ?? null,
    });
    return noStoreJson({ contact });
  });
}

const importSchema = z.object({ csvText: z.string().min(1).max(512_000) });

/** CSV import: header row with phone,name,email,company columns (phone required). */
export async function PUT(request: Request) {
  return withBusinessJson(request, async (_user, access) => {
    requirePermission(access, "manage_contacts");
    let json: unknown;
    try {
      json = await request.json();
    } catch {
      return noStoreJson({ error: "Invalid import.", code: "BAD_REQUEST" }, 400);
    }
    const parsed = importSchema.safeParse(json);
    if (!parsed.success) return noStoreJson({ error: "Invalid import.", code: "BAD_REQUEST" }, 400);
    const lines = parsed.data.csvText.split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (lines.length < 2 || lines.length > 5001) {
      return noStoreJson({ error: "Import must contain a header row and between 1 and 5000 contacts.", code: "BAD_CSV" }, 400);
    }
    const header = lines[0].split(",").map((h) => h.trim().toLowerCase());
    const col = (name: string) => header.indexOf(name);
    const phoneIdx = col("phone") >= 0 ? col("phone") : col("phone_e164");
    if (phoneIdx < 0) return noStoreJson({ error: "CSV must include a phone (or phone_e164) column.", code: "BAD_CSV" }, 400);
    let created = 0;
    let skipped = 0;
    for (const line of lines.slice(1)) {
      const cells = line.split(",");
      const phone = normalizeToE164((cells[phoneIdx] ?? "").trim());
      if (!phone) {
        skipped++;
        continue;
      }
      try {
        await createContact({
          businessId: access.business.id,
          phoneE164: phone,
          displayName: col("name") >= 0 ? cells[col("name")]?.trim() || null : null,
          email: col("email") >= 0 ? cells[col("email")]?.trim() || null : null,
          company: col("company") >= 0 ? cells[col("company")]?.trim() || null : null,
        });
        created++;
      } catch {
        skipped++;
      }
    }
    return noStoreJson({ created, skipped });
  });
}
