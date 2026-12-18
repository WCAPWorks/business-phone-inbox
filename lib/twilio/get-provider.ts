import { getEnv, isLiveSendEnabled, isMockSendAllowed } from "@/lib/env";
import { mockSmsProvider } from "@/lib/twilio/mock-provider";
import { twilioSmsProvider } from "@/lib/twilio/production-provider";
import { getSmsProviderOverride, type SmsProvider } from "@/lib/twilio/provider";

export function getSmsProvider(): SmsProvider {
  const override = getSmsProviderOverride();
  if (override) return override;
  if (isLiveSendEnabled()) return twilioSmsProvider;
  if (isMockSendAllowed()) return mockSmsProvider;
  throw new Error("Live SMS sending is disabled.");
}

export function assertLiveSendAllowed() {
  const env = getEnv();
  if (isLiveSendEnabled(env)) return;
  if (isMockSendAllowed(env)) return;
  const error = new Error("Live SMS sending is disabled.");
  (error as Error & { code: string }).code = "LIVE_SEND_DISABLED";
  throw error;
}
