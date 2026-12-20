import { z } from "zod";
import { DEFAULT_TIME_ZONE } from "@/lib/constants";

const booleanFromEnv = z.preprocess((value) => {
  if (typeof value === "boolean") return value;
  if (typeof value !== "string") return false;
  return ["1", "true", "yes", "on"].includes(value.trim().toLowerCase());
}, z.boolean());

const cellularBridgeModeFromEnv = z.preprocess((value) => {
  if (value === "direct" || value === "conference-small" || value === "conference-medium") return value;
  if (value != null && value !== "") console.warn("Invalid TWILIO_CELLULAR_BRIDGE_MODE; using direct.");
  return "direct";
}, z.enum(["direct", "conference-small", "conference-medium"]));

const csvEmails = z.preprocess((value) => {
  if (Array.isArray(value)) return value;
  if (typeof value !== "string" || value.trim() === "") return [];
  return value
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
}, z.array(z.string().email()));

function lowercaseCallbackKeys(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key.trim().toLowerCase(), item]),
  );
}

const operatorCallbacks = z.preprocess((value) => {
  if (value == null || value === "") return {};
  if (typeof value === "object") return lowercaseCallbackKeys(value);
  if (typeof value !== "string" || value.trim() === "") return {};
  try {
    return lowercaseCallbackKeys(JSON.parse(value.trim()) as unknown);
  } catch {
    return value;
  }
}, z.record(z.string(), z.string()));

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  APP_ORIGIN: z.string().min(1).default("http://localhost:3000"),
  APP_TIME_ZONE: z.string().min(1).default(DEFAULT_TIME_ZONE),
  // Encryption key for runtime-managed Twilio credentials (OBP_CREDENTIALS_KEY).
  CREDENTIALS_KEY: z.string().optional(),
  CREDENTIALS_PREVIOUS_KEYS: z.string().optional(),
  // Optional email gate. Empty means "any authenticated account may sign in;
  // workspace membership still gates all business data". Set it to restrict
  // which accounts can become operators. See docs/AUTH.md.
  ALLOWED_USER_EMAILS: csvEmails,
  DATABASE_URL: z.string().optional(),
  // The public edition uses self-managed Better Auth (passkeys + MFA).
  // Kept for explicitness; "better-auth" is the only value.
  AUTH_PROVIDER: z.enum(["better-auth"]).optional(),
  BETTER_AUTH_SECRET: z.string().optional(),
  BETTER_AUTH_URL: z.string().optional(),
  // First-run bootstrap token (OBP_INSTALL_TOKEN). Required only until the
  // installation is claimed; the claim endpoint compares it in constant time
  // and the installation can never be re-claimed. See docs/INSTALLATION.md.
  INSTALL_TOKEN: z.string().optional(),
  // Shared secret for POST /api/cron/tick (scheduled-message worker).
  CRON_SECRET: z.string().optional(),
  // Optional update check (Settings -> Software updates). Off by default:
  // when off, the app makes no release requests at all. When on, it asks
  // GitHub for the newest public release version only. See docs/RELEASING.md.
  CHECK_FOR_UPDATES: booleanFromEnv,
  UPDATE_REPOSITORY: z.string().optional(),
  TWILIO_WEBHOOK_BASE_URL: z.string().optional(),
  TWILIO_ACCOUNT_SID: z.string().optional(),
  TWILIO_AUTH_TOKEN: z.string().optional(),
  TWILIO_API_KEY_SID: z.string().optional(),
  TWILIO_API_KEY_SECRET: z.string().optional(),
  // Legacy fallback number for single-number installs. Public installs set
  // their number per workspace during setup; there is no default number.
  TWILIO_PHONE_NUMBER: z.string().default(""),
  TWILIO_MESSAGING_SERVICE_SID: z.string().optional(),
  TWILIO_LIVE_SEND_ENABLED: booleanFromEnv,
  ALLOW_LIVE_SMS_CAMPAIGNS: booleanFromEnv,
  // Persistent hard cap on campaign sends (rolling 24h, all campaigns,
  // enforced in Postgres so restarts/replicas cannot bypass it).
  CAMPAIGN_MAX_SENDS_PER_DAY: z.coerce.number().int().positive().default(5000),
  ALLOW_NEW_OUTBOUND: booleanFromEnv,
  MAX_SMS_SEGMENTS_PER_MESSAGE: z.coerce.number().int().min(1).max(10).default(4),
  TWILIO_TEST_ACCOUNT_SID: z.string().optional(),
  TWILIO_TEST_AUTH_TOKEN: z.string().optional(),
  TWILIO_VOICE_ENABLED: booleanFromEnv,
  TWILIO_CELLULAR_BRIDGE_MODE: cellularBridgeModeFromEnv,
  TWILIO_VOICE_INSIGHTS_ENABLED: booleanFromEnv,
  TWILIO_VOICE_API_KEY_SID: z.string().optional(),
  TWILIO_VOICE_API_KEY_SECRET: z.string().optional(),
  TWILIO_VOICE_TWIML_APP_SID: z.string().optional(),
  TWILIO_VOICE_PREFLIGHT_TWIML_APP_SID: z.string().optional(),
  TWILIO_VOICE_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(600),
  // Hard cap on any single outbound or forwarded call leg, in seconds,
  // applied as Twilio <Dial timeLimit>. Default one hour.
  VOICE_MAX_DURATION_SECONDS: z.coerce.number().int().min(60).max(14400).default(3600),
  VOICE_RATE_LIMIT_PER_USER_PER_MINUTE: z.coerce.number().int().positive().default(3),
  VOICE_RATE_LIMIT_PER_USER_PER_HOUR: z.coerce.number().int().positive().default(20),
  VOICE_RATE_LIMIT_PER_RECIPIENT_PER_MINUTE: z.coerce.number().int().positive().default(2),
  VOICE_RATE_LIMIT_GLOBAL_PER_DAY: z.coerce.number().int().positive().default(60),
  VOICE_OPERATOR_CALLBACKS: operatorCallbacks,
  NEXT_PUBLIC_VAPID_PUBLIC_KEY: z.string().optional(),
  VAPID_PRIVATE_KEY: z.string().optional(),
  VAPID_SUBJECT: z.string().optional(),
  SMS_RATE_LIMIT_PER_USER_PER_MINUTE: z.coerce.number().int().positive().default(10),
  SMS_RATE_LIMIT_PER_USER_PER_HOUR: z.coerce.number().int().positive().default(60),
  SMS_RATE_LIMIT_PER_RECIPIENT_PER_MINUTE: z.coerce.number().int().positive().default(8),
  SMS_RATE_LIMIT_GLOBAL_PER_DAY: z.coerce.number().int().positive().default(250),
  DB_DRIVER: z.enum(["neon", "pg", "pglite"]).optional(),
  TEST_AUTH_SECRET: z.string().optional(),
  ALLOW_MOCK_SEND: booleanFromEnv,
});

export type AppEnv = z.infer<typeof schema>;

let cached: AppEnv | null = null;
const resetListeners: Array<() => void> = [];

export function registerEnvResetListener(listener: () => void) {
  resetListeners.push(listener);
}

export function resetEnvCache() {
  cached = null;
  for (const listener of resetListeners) listener();
}

/**
 * Returns true/false when the operator explicitly set an environment variable
 * to a non-empty string, or undefined when unset/empty so app-managed settings
 * can apply cleanly without ambiguous defaults.
 */
export function rawEnvBooleanOverride(name: string): boolean | undefined {
  const raw = process.env[name];
  if (raw == null || raw.trim() === "") return undefined;
  return ["1", "true", "yes", "on"].includes(raw.trim().toLowerCase());
}

/**
 * Canonical variable names are OBP_* (plus provider-standard names).
 * Bare provider-standard names are honored as fallbacks. Legacy
 * private-deployment names (WCAP_*) exist only in the private edition.
 */
function withLegacyAliases(source: NodeJS.ProcessEnv): Record<string, string | undefined> {
  const pick = (...names: string[]) => {
    for (const name of names) {
      if (source[name]) return source[name];
    }
    return undefined;
  };
  const derivedOrigin =
    !source.APP_ORIGIN && source.RAILWAY_PUBLIC_DOMAIN
      ? `https://${source.RAILWAY_PUBLIC_DOMAIN.replace(/^https?:\/\//i, "").replace(/\/$/, "")}`
      : source.APP_ORIGIN;
  return {
    ...source,
    APP_ORIGIN: derivedOrigin,
    CREDENTIALS_KEY: pick("OBP_CREDENTIALS_KEY", "CREDENTIALS_KEY"),
    CREDENTIALS_PREVIOUS_KEYS: pick("OBP_CREDENTIALS_PREVIOUS_KEYS", "CREDENTIALS_PREVIOUS_KEYS"),
    DB_DRIVER: pick("OBP_DB_DRIVER", "DB_DRIVER"),
    TEST_AUTH_SECRET: pick("OBP_TEST_AUTH_SECRET", "TEST_AUTH_SECRET"),
    ALLOW_MOCK_SEND: pick("OBP_ALLOW_MOCK_SEND", "ALLOW_MOCK_SEND"),
    INSTALL_TOKEN: pick("OBP_INSTALL_TOKEN", "INSTALL_TOKEN"),
    CRON_SECRET: pick("OBP_CRON_SECRET", "CRON_SECRET"),
    CHECK_FOR_UPDATES: pick("OBP_CHECK_FOR_UPDATES", "CHECK_FOR_UPDATES"),
    UPDATE_REPOSITORY: pick("OBP_UPDATE_REPOSITORY", "UPDATE_REPOSITORY"),
    CAMPAIGN_MAX_SENDS_PER_DAY: pick("OBP_CAMPAIGN_MAX_SENDS_PER_DAY", "CAMPAIGN_MAX_SENDS_PER_DAY"),
  };
}

export function getEnv(): AppEnv {
  if (cached) return cached;
  const parsed = schema.safeParse(withLegacyAliases(process.env));
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ");
    throw new Error(`Invalid environment: ${issues}`);
  }
  const env = parsed.data;
  if (env.NODE_ENV === "production") {
    if (env.DB_DRIVER === "pglite") {
      throw new Error("OBP_DB_DRIVER=pglite is not allowed in production.");
    }
    if (env.TEST_AUTH_SECRET) {
      throw new Error("OBP_TEST_AUTH_SECRET must not be set in production.");
    }
    if (env.ALLOW_MOCK_SEND) {
      throw new Error("OBP_ALLOW_MOCK_SEND must not be set in production.");
    }
    if (!env.BETTER_AUTH_SECRET) {
      throw new Error("BETTER_AUTH_SECRET is required in production. Run: npm run env:generate");
    }
    if (env.BETTER_AUTH_SECRET && env.BETTER_AUTH_SECRET.length < 32) {
      throw new Error("BETTER_AUTH_SECRET must be at least 32 characters in production.");
    }
    if (env.INSTALL_TOKEN && env.INSTALL_TOKEN.length < 32) {
      throw new Error("OBP_INSTALL_TOKEN must be at least 32 characters in production.");
    }
  }
  cached = env;
  return env;
}

export type AuthProvider = "better-auth";

// The public edition always uses self-managed Better Auth. (The private
// WCAP edition keeps its own Neon Auth integration in its own tree.)
export function resolveAuthProvider(): AuthProvider {
  return "better-auth";
}

export function isLiveSendEnabled(env: AppEnv = getEnv()) {
  return env.TWILIO_LIVE_SEND_ENABLED === true;
}

export function isLiveCampaignSendEnabled(env: AppEnv = getEnv()) {
  return env.ALLOW_LIVE_SMS_CAMPAIGNS === true;
}

export function isVoiceEnabled(env: AppEnv = getEnv()) {
  return env.TWILIO_VOICE_ENABLED === true;
}

export function isVoiceConfigured(env: AppEnv = getEnv()) {
  return Boolean(env.TWILIO_VOICE_API_KEY_SID && env.TWILIO_VOICE_API_KEY_SECRET && env.TWILIO_VOICE_TWIML_APP_SID);
}

export function isMockSendAllowed(env: AppEnv = getEnv()) {
  if (isLiveSendEnabled(env)) return false;
  if (env.NODE_ENV === "production") return false;
  return env.ALLOW_MOCK_SEND === true;
}

export function parseAllowlist(raw?: string | string[]) {
  if (Array.isArray(raw)) return raw.map((item) => item.trim().toLowerCase()).filter(Boolean);
  if (!raw) return getEnv().ALLOWED_USER_EMAILS;
  return raw
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
}

export function isAllowlistedEmail(email: string | null | undefined, env: AppEnv = getEnv()) {
  if (!email) return false;
  if (env.ALLOWED_USER_EMAILS.length === 0) return true;
  return env.ALLOWED_USER_EMAILS.includes(email.trim().toLowerCase());
}

export function isAllowlistConfigured(env: AppEnv = getEnv()) {
  return env.ALLOWED_USER_EMAILS.length > 0;
}
