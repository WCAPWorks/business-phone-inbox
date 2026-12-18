/**
 * Human campaign totals derived from the mutually exclusive
 * per-recipient send statuses. "Sent" in the UI means accepted by
 * the provider (sent + delivered + undelivered), "Failed" means the
 * provider did not deliver it (undelivered + failed), and "Pending"
 * means not yet resolved (pending + sending + needs_reconciliation).
 * Raw buckets stay available in diagnostics/exports.
 */
export type CampaignCountBuckets = {
  total: number;
  pending: number;
  sending: number;
  sent: number;
  delivered: number;
  undelivered: number;
  failed: number;
  needsReconciliation: number;
};

export function summarizeCampaignCounts(counts: CampaignCountBuckets) {
  return {
    total: counts.total,
    sent: counts.sent + counts.delivered + counts.undelivered,
    delivered: counts.delivered,
    failed: counts.undelivered + counts.failed,
    pending: counts.pending + counts.sending + counts.needsReconciliation,
  };
}
