import { sha256Hex } from "@/lib/crypto";
import { BOOKING_URL_TOKEN, BUSINESS_NAME_TOKEN, FIRST_NAME_TOKEN, getTemplate } from "@/lib/campaigns/templates";

const BLOCKED_NAMES = new Set([
  "null", "undefined", "n/a", "na", "customer", "client", "unknown",
  "test", "none", "nil", "nobody", "-", "--", ".", "?", "???",
]);

const VALID_NAME = /^[\p{L}][\p{L} .'\-]*$/u;
const MAX_NAME_LENGTH = 40;

export type SanitizedName = { firstName: string | null; usedFallback: boolean; issue: string | null };

// Never guess. Anything that is not clearly a real first name renders the
// template's non-personalized fallback instead.
export function sanitizeFirstName(raw: string | null | undefined): SanitizedName {
  const trimmed = (raw ?? "").replace(/\s+/g, " ").trim();
  if (!trimmed) return { firstName: null, usedFallback: true, issue: "missing_name" };
  const folded = trimmed.toLowerCase();
  if (BLOCKED_NAMES.has(folded)) return { firstName: null, usedFallback: true, issue: "blocked_name" };
  if (trimmed.length > MAX_NAME_LENGTH) return { firstName: null, usedFallback: true, issue: "name_too_long" };
  if (/[@<>{}[\]\\]/.test(trimmed)) return { firstName: null, usedFallback: true, issue: "name_invalid_chars" };
  if (/^[=+\-@]/.test(trimmed)) return { firstName: null, usedFallback: true, issue: "name_formula" };
  if (/https?:|www\.|\.com|\.ca|\.net|\.org/i.test(trimmed)) {
    return { firstName: null, usedFallback: true, issue: "name_url" };
  }
  if ((trimmed.match(/\d/g) ?? []).length >= 4 || /\d{4,}/.test(trimmed)) {
    return { firstName: null, usedFallback: true, issue: "name_has_digits" };
  }
  if (/[\u0000-\u001F\u007F]/.test(trimmed)) return { firstName: null, usedFallback: true, issue: "name_control_chars" };
  if (!VALID_NAME.test(trimmed)) return { firstName: null, usedFallback: true, issue: "name_malformed" };
  return { firstName: trimmed, usedFallback: false, issue: null };
}

// The ONLY supported token is {first_name}. No expression evaluation.
export function renderTemplateBody(
  templateKey: string,
  firstName: string | null,
  vars?: { businessName?: string | null; bookingUrl?: string | null },
): string {
  const template = getTemplate(templateKey);
  let body = firstName ? template.personalized.replace(FIRST_NAME_TOKEN, firstName) : template.fallback;
  const businessName = (vars?.businessName ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
  body = body.replace(BUSINESS_NAME_TOKEN, businessName || "our team");
  const bookingUrl = (vars?.bookingUrl ?? "").trim();
  if (bookingUrl) {
    body = body.replace(BOOKING_URL_TOKEN, bookingUrl);
  } else {
    body = body.replace(/Book: \{booking_url\}\n?/, "");
  }
  assertSendableBody(body);
  return body;
}

// Final guard shared by approval preview and the send path. Anything with an
// unresolved token or brace can never reach Twilio.
export function assertSendableBody(body: string) {
  if (!body || !body.trim()) throw new Error("Rendered body is empty.");
  if (body.includes(FIRST_NAME_TOKEN)) throw new Error("Unresolved {first_name} token.");
  if (body.includes("{") || body.includes("}")) throw new Error("Unresolved template braces.");
  if (body.length > 1600) throw new Error("Rendered body exceeds 1600 characters.");
}

export function hashBody(body: string) {
  return sha256Hex(body);
}
