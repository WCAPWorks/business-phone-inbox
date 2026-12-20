import { z } from "zod";
import { withBusinessJson } from "@/lib/api/guard";
import { requirePermission } from "@/lib/business/permissions";
import { noStoreJson } from "@/lib/security/origin";
import { getCallByClientId, getCallById, saveCallQualitySummary } from "@/lib/voice/queries";
import type { CallQualitySummary } from "@/lib/voice/quality";

export const dynamic = "force-dynamic";

const warningSummarySchema = z.object({
  count: z.number().int().min(0).max(100000),
  firstOffsetMs: z.number().nullable(),
  lastOffsetMs: z.number().nullable(),
});

const metricSchema = z.object({
  avg: z.number().nullable(),
  min: z.number().nullable(),
  max: z.number().nullable(),
});

/** Shape check for the aggregated browser-call summary. Deliberately
 *  tolerant (unknown keys pass through) so newer clients keep working. */
const summarySchema = z
  .object({
    version: z.literal(1),
    mode: z.literal("browser"),
    sampleCount: z.number().int().min(0).max(86400),
    edge: z.string().max(64).nullable(),
    codec: z.object({ predominant: z.string().max(32).nullable(), samplesByCodec: z.record(z.string(), z.number()) }),
    mos: metricSchema,
    rtt: metricSchema,
    jitter: metricSchema,
    packetLossFraction: metricSchema,
    packets: z.object({ lost: z.number(), sent: z.number(), received: z.number() }),
    bytes: z.object({ sent: z.number(), received: z.number() }),
    audioInputLevel: metricSchema,
    audioOutputLevel: metricSchema,
    silentInputSamples: z.number().int().min(0),
    silentOutputSamples: z.number().int().min(0),
    warnings: z.record(z.string(), warningSummarySchema),
    warningsCleared: z.record(z.string(), z.number()),
  })
  .passthrough();

const bodySchema = z
  .object({
    callId: z.string().uuid().optional(),
    clientCallId: z.string().uuid().optional(),
    summary: summarySchema,
  })
  .refine((body) => body.callId ?? body.clientCallId, { message: "Call id required." });

const MAX_SUMMARY_BYTES = 64 * 1024;

/**
 * Store one aggregated quality summary for a finished browser call.
 * Internal diagnostics only (authenticated operators). Not gated by the kill
 * switch: a call already in flight must still report when it ends.
 */
export async function POST(request: Request) {
  return withBusinessJson(request, async (_user, access) => {
    requirePermission(access, "make_calls");
    let json: unknown;
    try {
      json = await request.json();
    } catch {
      return noStoreJson({ error: "Invalid quality report.", code: "BAD_REQUEST" }, 400);
    }
    const parsed = bodySchema.safeParse(json);
    if (!parsed.success) {
      return noStoreJson({ error: "Invalid quality report.", code: "BAD_REQUEST" }, 400);
    }
    const raw = JSON.stringify(parsed.data.summary);
    if (raw.length > MAX_SUMMARY_BYTES) {
      return noStoreJson({ error: "Quality report too large.", code: "PAYLOAD_TOO_LARGE" }, 413);
    }
    const row = parsed.data.callId
      ? await getCallById(parsed.data.callId)
      : await getCallByClientId(parsed.data.clientCallId!);
    if (!row || row.businessId !== access.business.id || row.initiatedByUserId !== _user.id) {
      return noStoreJson({ error: "Call not found.", code: "NOT_FOUND" }, 404);
    }
    if ((row.mode ?? "browser") !== "browser") {
      return noStoreJson({ error: "Quality reports are only for browser calls.", code: "QUALITY_BROWSER_ONLY" }, 400);
    }
    await saveCallQualitySummary(row.id, parsed.data.summary as CallQualitySummary);
    return noStoreJson({ ok: true });
  });
}
