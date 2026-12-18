import { beforeEach, vi } from "vitest";

vi.mock("next/server", async (importOriginal) => ({ ...await importOriginal<typeof import("next/server")>(), after: (work: () => Promise<void>) => { void work(); } }));
import { resetDbCache, getDb } from "@/lib/db";
import { rateLimitEvents } from "@/db/schema";
import { resetEnvCache } from "@/lib/env";
import { setSmsProviderForTests } from "@/lib/twilio/provider";
import { mockSmsProvider } from "@/lib/twilio/mock-provider";

process.env.DB_DRIVER = "pglite";
// Tests must never reach a network database, even when the developer
// shell or a local env file points DATABASE_URL elsewhere. The isolated
// in-process database above is the only test database.
delete process.env.DATABASE_URL;
delete process.env.DATABASE_URL_UNPOOLED;
delete process.env.NEON_BRANCH;
process.env.OBP_ENVIRONMENT = "test";
process.env.ALLOW_MOCK_SEND = "true";
process.env.ALLOWED_USER_EMAILS = "alex@example.test,sam@example.test";
process.env.APP_ORIGIN = "http://127.0.0.1:3000";
process.env.APP_TIME_ZONE = "America/Halifax";
process.env.TWILIO_PHONE_NUMBER = "+19025550101";
process.env.TWILIO_ACCOUNT_SID = "ACaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
process.env.TWILIO_AUTH_TOKEN = "test_auth_token_unit";
process.env.TWILIO_API_KEY_SID = "SKaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
process.env.TWILIO_API_KEY_SECRET = "test_api_key_secret";
process.env.TWILIO_WEBHOOK_BASE_URL = "http://127.0.0.1:3000";
process.env.TWILIO_LIVE_SEND_ENABLED = "false";
process.env.ALLOW_NEW_OUTBOUND = "false";
process.env.MAX_SMS_SEGMENTS_PER_MESSAGE = "4";
process.env.SMS_RATE_LIMIT_PER_USER_PER_MINUTE = "10";
process.env.SMS_RATE_LIMIT_PER_USER_PER_HOUR = "60";
process.env.SMS_RATE_LIMIT_PER_RECIPIENT_PER_MINUTE = "8";
process.env.SMS_RATE_LIMIT_GLOBAL_PER_DAY = "250";
process.env.TWILIO_VOICE_ENABLED = "false";
process.env.TWILIO_VOICE_API_KEY_SID = "SKvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvv";
process.env.TWILIO_VOICE_API_KEY_SECRET = "test_voice_api_key_secret_unit";
process.env.TWILIO_VOICE_TWIML_APP_SID = "APvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvv";
process.env.TWILIO_VOICE_PREFLIGHT_TWIML_APP_SID = "APpppppppppppppppppppppppppppppppp";
process.env.TWILIO_VOICE_TOKEN_TTL_SECONDS = "600";
process.env.VOICE_RATE_LIMIT_PER_USER_PER_MINUTE = "100";
process.env.VOICE_RATE_LIMIT_PER_USER_PER_HOUR = "1000";
process.env.VOICE_RATE_LIMIT_PER_RECIPIENT_PER_MINUTE = "100";
process.env.VOICE_RATE_LIMIT_GLOBAL_PER_DAY = "10000";
process.env.VOICE_OPERATOR_CALLBACKS = JSON.stringify({
  "alex@example.test": "+19025550111",
  "sam@example.test": "+19025550222",
});

resetEnvCache();
resetDbCache();
mockSmsProvider.reset();
setSmsProviderForTests(mockSmsProvider);

// Persistent rate-limit reservations are database state: clear them between
// tests so limiter behavior stays deterministic per test.
beforeEach(async () => {
  const db = await getDb();
  await db.delete(rateLimitEvents);
});
