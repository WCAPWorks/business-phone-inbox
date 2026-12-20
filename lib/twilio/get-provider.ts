import { getEnv, isLiveSendEnabled, isMockSendAllowed } from "@/lib/env";
import { mockSmsProvider } from "@/lib/twilio/mock-provider";
import { twilioSmsProvider } from "@/lib/twilio/production-provider";
import { getSmsProviderOverride, type SmsProvider } from "@/lib/twilio/provider";
import { getRuntimeTelecomConfig } from "@/lib/twilio/runtime-config";

export function getSmsProvider(): SmsProvider {
  const override = getSmsProviderOverride();
  if (override) return override;
  if (isLiveSendEnabled()) return twilioSmsProvider;
  if (isMockSendAllowed()) return mockSmsProvider;
  throw new Error("Live SMS sending is disabled.");
}

export async function getSmsProviderAsync(): Promise<SmsProvider> {
  const override = getSmsProviderOverride();
  if (override) return override;
  const config = await getRuntimeTelecomConfig();
  if (config.liveSendEnabled) return twilioSmsProvider;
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

export async function assertLiveSendAllowedAsync() {
  const env = getEnv();
  const config = await getRuntimeTelecomConfig();
  if (config.liveSendEnabled) return config;
  if (isMockSendAllowed(env)) return config;
  const error = new Error("Live texting is turned off right now.");
  (error as Error & { code: string }).code = "LIVE_SEND_DISABLED";
  throw error;
}
