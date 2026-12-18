import { parsePhoneNumberFromString, type CountryCode } from "libphonenumber-js/max";

const DEFAULT_REGION: CountryCode = "CA";

export function normalizeToE164(input: string, defaultRegion: CountryCode = DEFAULT_REGION): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const parsed = parsePhoneNumberFromString(trimmed, defaultRegion);
  if (!parsed || !parsed.isValid()) return null;
  return parsed.number;
}

export function formatPhoneDisplay(e164: string, defaultRegion: CountryCode = DEFAULT_REGION): string {
  const parsed = parsePhoneNumberFromString(e164, defaultRegion);
  if (!parsed) return e164;
  if (parsed.country === "CA" || parsed.country === "US") {
    return parsed.formatNational();
  }
  return parsed.formatInternational();
}

/**
 * Outbound destination policy (toll-fraud control).
 *
 * Rate limits bound how often an account can spend; this policy bounds
 * WHERE the money can go. By default only Canadian and US numbers are
 * payable destinations, and premium-rate/satellite types are always
 * refused. Operators serving other countries set
 * OBP_ALLOWED_DESTINATION_COUNTRIES to a comma-separated ISO list
 * (or "*" to allow every country; premium types stay refused unless
 * OBP_ALLOW_PREMIUM_DESTINATIONS=1). Read fresh from the environment
 * on each call so tests and operators need no cache reset.
 */
export function destinationRejection(e164: string): string | null {
  const parsed = parsePhoneNumberFromString(e164, DEFAULT_REGION);
  if (!parsed || !parsed.isValid()) return "Enter a valid phone number in international format.";
  const type: string | undefined = parsed.getType();
  const allowPremium = process.env.OBP_ALLOW_PREMIUM_DESTINATIONS === "1";
  if (!allowPremium && (type === "PREMIUM_RATE" || type === "SATELLITE")) {
    return "That destination type is not allowed for outbound messages or calls.";
  }
  const raw = (process.env.OBP_ALLOWED_DESTINATION_COUNTRIES ?? "CA,US").trim();
  if (raw !== "*" && raw.toLowerCase() !== "all") {
    const allowed = raw
      .split(",")
      .map((item) => item.trim().toUpperCase())
      .filter(Boolean);
    if (allowed.length === 0 || (!parsed.country || !allowed.includes(parsed.country))) {
      return "Outbound messages and calls to that country are not enabled for this installation.";
    }
  }
  return null;
}

export function phonesMatch(a: string, b: string): boolean {
  const left = normalizeToE164(a);
  const right = normalizeToE164(b);
  if (!left || !right) return a.replace(/\s/g, "") === b.replace(/\s/g, "");
  return left === right;
}

export function last4(e164: string): string {
  const digits = e164.replace(/\D/g, "");
  return digits.slice(-4);
}
