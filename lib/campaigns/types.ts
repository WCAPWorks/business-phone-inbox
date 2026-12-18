export const CAMPAIGN_STATUSES = [
  "draft",
  "review",
  "approved",
  "sending",
  "paused",
  "completed",
  "cancelled",
  "failed",
] as const;

export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number];

// Strict server-side state machine. Anything not listed here is rejected.
export const CAMPAIGN_TRANSITIONS: Record<CampaignStatus, CampaignStatus[]> = {
  draft: ["review", "cancelled"],
  review: ["draft", "approved", "cancelled"],
  approved: ["review", "sending", "cancelled"],
  sending: ["paused", "completed", "cancelled", "failed"],
  paused: ["sending", "cancelled", "failed"],
  completed: [],
  cancelled: [],
  failed: [],
};

export function canTransitionCampaign(from: string, to: CampaignStatus): boolean {
  const allowed = CAMPAIGN_TRANSITIONS[from as CampaignStatus];
  return Array.isArray(allowed) && allowed.includes(to);
}

export const RECIPIENT_ELIGIBILITY = ["ready", "review", "excluded"] as const;
export type RecipientEligibility = (typeof RECIPIENT_ELIGIBILITY)[number];

export const RECIPIENT_SEND_STATUS = [
  "pending",
  "sending",
  "sent",
  "delivered",
  "undelivered",
  "failed",
  "skipped_suppressed",
  "cancelled",
  "needs_reconciliation",
] as const;
export type RecipientSendStatus = (typeof RECIPIENT_SEND_STATUS)[number];

export const CAMPAIGN_COHORTS = ["2025", "2026"] as const;
export type CampaignCohort = (typeof CAMPAIGN_COHORTS)[number];

export const CONSENT_BASES = ["existing_business_relationship", "express_consent"] as const;
export type ConsentBasis = (typeof CONSENT_BASES)[number];

export type CampaignGate = { ok: boolean; code: string; detail: string };

export const TERMINAL_RECIPIENT_STATUS: RecipientSendStatus[] = [
  "delivered",
  "undelivered",
  "failed",
  "skipped_suppressed",
  "cancelled",
];
