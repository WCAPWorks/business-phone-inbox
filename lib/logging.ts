type LogFields = Record<string, unknown>;

const REDACT_KEYS = new Set([
  "body",
  "message",
  "sms",
  "phone",
  "auth",
  "p256dh",
  "token",
  "authorization",
  "cookie",
  "secret",
  "password",
  "authToken",
  "twilioAuthToken",
  "apiKeySecret",
  "voiceApiKeySecret",
  "encryptedAuthToken",
  "encryptedApiKeySecret",
  "encryptedVoiceApiKeySecret",
  "credentialsKey",
  "accountSid",
  "databaseUrl",
]);

function redactValue(key: string, value: unknown): unknown {
  if (value == null) return value;
  const lower = key.toLowerCase();
  if (
    REDACT_KEYS.has(key) ||
    REDACT_KEYS.has(lower) ||
    lower.includes("token") ||
    lower.includes("secret") ||
    lower.includes("password") ||
    lower.includes("credentialskey")
  ) {
    return "[redacted]";
  }
  if (lower.includes("phone") || lower === "from" || lower === "to") {
    return "[redacted]";
  }
  if (typeof value === "object" && !Array.isArray(value)) {
    return redact(value as LogFields);
  }
  return value;
}

export function redact(fields: LogFields): LogFields {
  const out: LogFields = {};
  for (const [key, value] of Object.entries(fields)) {
    out[key] = redactValue(key, value);
  }
  return out;
}

export function logInfo(event: string, fields: LogFields = {}) {
  console.info(JSON.stringify({ level: "info", event, ...redact(fields) }));
}

export function logWarn(event: string, fields: LogFields = {}) {
  console.warn(JSON.stringify({ level: "warn", event, ...redact(fields) }));
}

export function logError(event: string, fields: LogFields = {}) {
  console.error(JSON.stringify({ level: "error", event, ...redact(fields) }));
}
