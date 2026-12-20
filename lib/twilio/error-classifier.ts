import { toPlainEnglishError, type PlainEnglishError } from "@/lib/errors/plain-english";

export type TwilioErrorCategory =
  | "invalid_credentials"
  | "insufficient_permissions"
  | "account_suspended"
  | "trial_account"
  | "rate_limited"
  | "provider_outage"
  | "network_error"
  | "regulatory_required"
  | "unsupported_config"
  | "unknown";

export type ClassifiedTwilioError = {
  category: TwilioErrorCategory;
  httpStatus: number;
  providerCode: string | null;
  code: string;
  plain: PlainEnglishError;
};

/**
 * Classifies Twilio REST errors, network failures, and account states into
 * safe plain-English diagnostics without ever exposing credentials or tokens.
 */
export function classifyTwilioError(error: unknown): ClassifiedTwilioError {
  const rec = (error && typeof error === "object" ? error : {}) as {
    status?: number;
    code?: number | string;
    message?: string;
    name?: string;
  };
  const status = typeof rec.status === "number" ? rec.status : 0;
  const providerCode = rec.code != null && String(rec.code).trim() !== "" ? String(rec.code).trim() : null;
  const rawMessage = typeof rec.message === "string" ? rec.message : "";

  let category: TwilioErrorCategory = "unknown";
  let httpStatus = status >= 400 && status <= 599 ? status : 502;
  let code = "TWILIO_ERROR";

  if (providerCode === "20003" || status === 401) {
    category = "invalid_credentials";
    httpStatus = 401;
    code = "TWILIO_INVALID_CREDENTIALS";
  } else if (providerCode === "20008" || status === 403) {
    category = "insufficient_permissions";
    httpStatus = 403;
    code = "TWILIO_INSUFFICIENT_PERMISSIONS";
  } else if (providerCode === "20429" || status === 429) {
    category = "rate_limited";
    httpStatus = 429;
    code = "TWILIO_RATE_LIMITED";
  } else if (providerCode === "21608") {
    category = "trial_account";
    httpStatus = 400;
    code = "TWILIO_TRIAL_RESTRICTION";
  } else if (["21610", "21614", "30007", "30034", "21264", "21408"].includes(providerCode ?? "")) {
    category = "regulatory_required";
    httpStatus = 400;
    code = "TWILIO_REGULATORY_REQUIRED";
  } else if (providerCode === "20500" || status >= 500) {
    category = "provider_outage";
    httpStatus = 502;
    code = "TWILIO_PROVIDER_OUTAGE";
  } else if (/ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket|timeout|fetch failed|aborted|UND_ERR/i.test(rawMessage)) {
    category = "network_error";
    httpStatus = 504;
    code = "TWILIO_NETWORK_ERROR";
  }

  const fallbackByCategory: Record<TwilioErrorCategory, string> = {
    invalid_credentials: "The Account SID or Auth Token did not match an active Twilio account.",
    insufficient_permissions: "This Twilio key does not have permission for this action.",
    account_suspended: "This Twilio account is suspended or closed.",
    trial_account: "This Twilio account is in free trial mode with limited calling and texting.",
    rate_limited: "Twilio temporarily slowed down requests. Wait a minute and try again.",
    provider_outage: "Twilio is experiencing a temporary issue on their side.",
    network_error: "Could not reach Twilio. Check your internet connection and try again.",
    regulatory_required: "Carrier registration or country permission is required in Twilio Console.",
    unsupported_config: "This account or server configuration is not supported for this action.",
    unknown: "Twilio could not complete that request.",
  };

  const plain = toPlainEnglishError({
    providerCode,
    code,
    status: httpStatus,
    message: fallbackByCategory[category],
    context: "twilio",
  });

  return {
    category,
    httpStatus,
    providerCode,
    code,
    plain,
  };
}
