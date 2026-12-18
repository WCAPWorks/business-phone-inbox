import type { CampaignCohort } from "@/lib/campaigns/types";

// Generic outreach templates. Tokens:
//   {first_name}    recipient first name (sanitized; fallback copy otherwise)
//   {business_name} the sending business (campaign brand)
//   {booking_url}   optional campaign booking/link URL
// Straight ASCII apostrophes keep bodies on the GSM-7 path (fewer segments).

export const FIRST_NAME_TOKEN = "{first_name}";
export const BUSINESS_NAME_TOKEN = "{business_name}";
export const BOOKING_URL_TOKEN = "{booking_url}";

export const TEMPLATE_KEYS = ["recent_clients", "past_clients"] as const;
export type TemplateKey = (typeof TEMPLATE_KEYS)[number];

export const COHORT_TEMPLATE: Record<CampaignCohort, TemplateKey> = {
  "2026": "recent_clients",
  "2025": "past_clients",
};

type TemplateDef = {
  key: TemplateKey;
  cohort: CampaignCohort;
  label: string;
  personalized: string;
  fallback: string;
};

const RECENT_NAMED = [
  "Hey {first_name}, it's {business_name}! Thanks for being a customer. We'd love to help you again soon.",
  "",
  "Book: {booking_url}",
  "Reply STOP to unsubscribe.",
].join("\n");

const RECENT_FALLBACK = [
  "Hey, it's {business_name}! Thanks for being a customer. We'd love to help you again soon.",
  "",
  "Book: {booking_url}",
  "Reply STOP to unsubscribe.",
].join("\n");

const WINBACK_NAMED = [
  "Hey {first_name}, it's {business_name}! It's been a minute. We'd love to welcome you back whenever you're ready.",
  "",
  "Book: {booking_url}",
  "Reply STOP to unsubscribe.",
].join("\n");

const WINBACK_FALLBACK = [
  "Hey, it's {business_name}! It's been a minute. We'd love to welcome you back whenever you're ready.",
  "",
  "Book: {booking_url}",
  "Reply STOP to unsubscribe.",
].join("\n");

const TEMPLATES: Record<TemplateKey, TemplateDef> = {
  recent_clients: {
    key: "recent_clients",
    cohort: "2026",
    label: "Recent clients",
    personalized: RECENT_NAMED,
    fallback: RECENT_FALLBACK,
  },
  past_clients: {
    key: "past_clients",
    cohort: "2025",
    label: "Past clients",
    personalized: WINBACK_NAMED,
    fallback: WINBACK_FALLBACK,
  },
};

export function isTemplateKey(value: string): value is TemplateKey {
  return (TEMPLATE_KEYS as readonly string[]).includes(value);
}

export function getTemplate(key: string): TemplateDef {
  if (!isTemplateKey(key)) throw new Error(`Unknown template: ${key}`);
  return TEMPLATES[key];
}

export function templateForCohort(cohort: string): TemplateKey | null {
  if (cohort === "2026" || cohort === "2025") return COHORT_TEMPLATE[cohort];
  return null;
}
