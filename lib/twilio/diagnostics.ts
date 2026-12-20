import twilio from "twilio";
import { and, desc, eq, isNotNull } from "drizzle-orm";
import {
  calls,
  installationTelecomConfig,
  messages,
  workerHeartbeats,
} from "@/db/schema";
import { getDb } from "@/lib/db";
import { getEnv } from "@/lib/env";
import { getWorkspaceSettings, listBusinessPhones } from "@/lib/business/settings";
import { APP_VERSION } from "@/lib/constants";
import { normalizeToE164, destinationRejection } from "@/lib/phone";
import { createTwilioClient } from "@/lib/twilio/provisioning";
import { classifyTwilioError } from "@/lib/twilio/error-classifier";
import {
  getCanonicalWebhookBaseUrl,
  getMaskedTelecomSummary,
  getRuntimeTelecomConfig,
  isRuntimeVoiceConfigured,
} from "@/lib/twilio/runtime-config";
import { validateTwilioSignatureAsync, webhookUrl } from "@/lib/twilio/validate";
import { sendOutboundSms } from "@/lib/messages/send";
import { startOutboundConversation } from "@/lib/messages/new-outbound";
import { newId } from "@/lib/crypto";
import type { AppUser } from "@/lib/auth/session";

export type DiagnosticState =
  | "connected"
  | "action_required"
  | "not_configured"
  | "restricted"
  | "unavailable"
  | "not_verified";

export type DiagnosticCheck = {
  id: string;
  label: string;
  state: DiagnosticState;
  summary: string;
  action: string | null;
  lastCheckedAt: string;
  live: boolean;
};

export type DiagnosticsReport = {
  mode: "live" | "cached";
  lastVerifiedAt: string | null;
  source: "env" | "app" | "unconfigured";
  configurationValid: boolean;
  endToEndDeliveryVerified: boolean;
  checks: DiagnosticCheck[];
  recentEvents: {
    lastInboundSmsAt: string | null;
    lastDeliveredSmsAt: string | null;
    lastFailedSmsAt: string | null;
    lastCallAt: string | null;
  };
  worker: {
    lastSeenAt: string | null;
    workerName: string | null;
    lastError: string | null;
    status: DiagnosticState;
  };
};

export async function runConnectionDiagnostics(
  businessId: string,
  options?: { live?: boolean },
): Promise<DiagnosticsReport> {
  const live = Boolean(options?.live);
  const nowIso = new Date().toISOString();
  const env = getEnv();
  const config = await getRuntimeTelecomConfig({ bypassCache: live });
  const settings = await getWorkspaceSettings(businessId);
  const phones = await listBusinessPhones(businessId);
  const primaryPhone = phones.find((p) => p.isPrimary) ?? phones[0] ?? null;
  const webhookBase = getCanonicalWebhookBaseUrl();
  const expectedSmsUrl = webhookUrl("/api/twilio/inbound");
  const expectedVoiceUrl = webhookUrl("/api/twilio/voice-inbound");

  const db = await getDb();
  let dbHealthy = false;
  let lastInboundSmsAt: string | null = null;
  let lastDeliveredSmsAt: string | null = null;
  let lastFailedSmsAt: string | null = null;
  let lastCallAt: string | null = null;
  let workerRow: typeof workerHeartbeats.$inferSelect | undefined;

  try {
    const [inbound] = await db.select({ createdAt: messages.createdAt }).from(messages)
      .where(and(eq(messages.businessId, businessId), eq(messages.direction, "inbound"), isNotNull(messages.twilioSid)))
      .orderBy(desc(messages.createdAt)).limit(1);
    const [delivered] = await db.select({ deliveredAt: messages.deliveredAt }).from(messages)
      .where(and(eq(messages.businessId, businessId), isNotNull(messages.deliveredAt), isNotNull(messages.twilioSid)))
      .orderBy(desc(messages.deliveredAt)).limit(1);
    const [failed] = await db.select({ createdAt: messages.createdAt, status: messages.providerStatus }).from(messages)
      .where(eq(messages.businessId, businessId)).orderBy(desc(messages.createdAt)).limit(1);
    const [lastCall] = await db.select({ createdAt: calls.createdAt }).from(calls)
      .where(eq(calls.businessId, businessId)).orderBy(desc(calls.createdAt)).limit(1);
    [workerRow] = await db.select().from(workerHeartbeats).orderBy(desc(workerHeartbeats.lastSeenAt)).limit(1);

    dbHealthy = true;
    lastInboundSmsAt = inbound?.createdAt?.toISOString() ?? null;
    lastDeliveredSmsAt = delivered?.deliveredAt?.toISOString() ?? null;
    lastFailedSmsAt = failed?.status === "failed" || failed?.status === "undelivered"
      ? failed.createdAt.toISOString()
      : null;
    lastCallAt = lastCall?.createdAt?.toISOString() ?? null;
  } catch {
    dbHealthy = false;
  }

  let accountLiveState: DiagnosticState = config.accountSid
    ? (config.vaultError ? "unavailable" : "not_verified")
    : "not_configured";
  let accountLiveSummary = config.vaultError
    ? "Saved Twilio credentials could not be unlocked with the server's encryption key."
    : config.accountSid
      ? "Credentials are saved. Run a live check to confirm Twilio accepts them right now."
      : "No Twilio account is connected yet.";
  let accountLiveAction: string | null = config.vaultError
    ? "Check OBP_CREDENTIALS_KEY in your hosting settings."
    : config.accountSid
      ? "Click Run live check."
      : "Open Setup or Phone connection to connect your Twilio account.";

  let webhookLiveState: DiagnosticState = primaryPhone ? "not_verified" : "not_configured";
  let webhookLiveSummary = primaryPhone
    ? "Run a live check to verify where Twilio sends incoming texts and calls."
    : "Select a business phone number first.";
  let webhookLiveAction: string | null = primaryPhone ? "Click Run live check." : "Choose a phone number in Setup.";

  let twimlLiveState: DiagnosticState = isRuntimeVoiceConfigured(config) ? "not_verified" : "not_configured";
  let twimlLiveSummary = isRuntimeVoiceConfigured(config)
    ? "Outbound calling app is configured. Run a live check to verify it exists in Twilio."
    : "Calling isn't configured yet (safe if you only use texting).";
  let twimlLiveAction: string | null = null;

  let detectedCapabilities = primaryPhone
    ? [primaryPhone.smsEnabled ? "Texting" : null, primaryPhone.voiceEnabled ? "Calling" : null].filter(Boolean).join(", ") || "None enabled"
    : "No number selected";

  if (live && config.accountSid && !config.vaultError && (config.authToken || (config.apiKeySid && config.apiKeySecret))) {
    const client = createTwilioClient({
      accountSid: config.accountSid,
      authToken: config.authToken,
      apiKeySid: config.apiKeySid,
      apiKeySecret: config.apiKeySecret,
    });
    try {
      const account = await client.api.v2010.accounts(config.accountSid).fetch();
      const status = (account.status ?? "active").toLowerCase();
      const isTrial = (account.type ?? "").toLowerCase() === "trial";
      if (status !== "active") {
        accountLiveState = "restricted";
        accountLiveSummary = `Your Twilio account is ${status}.`;
        accountLiveAction = "Sign in to Twilio Console to check billing or account notices.";
      } else if (isTrial) {
        accountLiveState = "restricted";
        accountLiveSummary = "Connected to a Twilio free trial account (only verified numbers work).";
        accountLiveAction = "Upgrade inside Twilio Console when you're ready to message customers.";
      } else {
        accountLiveState = "connected";
        accountLiveSummary = "Twilio accepted your credentials and your account is active.";
        accountLiveAction = null;
      }
    } catch (error) {
      const classified = classifyTwilioError(error);
      accountLiveState = classified.category === "network_error" || classified.category === "provider_outage"
        ? "unavailable"
        : "action_required";
      accountLiveSummary = classified.plain.title;
      accountLiveAction = classified.plain.action;
    }

    if (primaryPhone?.twilioPhoneNumberSid) {
      try {
        const fetched = await client.incomingPhoneNumbers(primaryPhone.twilioPhoneNumberSid).fetch();
        detectedCapabilities = [
          fetched.capabilities?.sms ? "Texting" : null,
          fetched.capabilities?.mms ? "Pictures" : null,
          fetched.capabilities?.voice ? "Calling" : null,
        ].filter(Boolean).join(", ") || "None reported";

        const smsOk = !primaryPhone.smsEnabled || fetched.smsUrl === expectedSmsUrl;
        const voiceOk = settings.voiceMode !== "in_app" || fetched.voiceUrl === expectedVoiceUrl;
        if (smsOk && voiceOk) {
          webhookLiveState = "connected";
          webhookLiveSummary = settings.voiceMode === "in_app"
            ? "Incoming texts and browser calls both point to this app."
            : "Incoming texts point to this app. Incoming calls stay outside this app as configured.";
          webhookLiveAction = null;
        } else {
          webhookLiveState = "action_required";
          webhookLiveSummary = !smsOk
            ? "Your phone number's incoming text address in Twilio does not match this app."
            : "Your phone number's incoming call address does not match browser ringing.";
          webhookLiveAction = "Run the Setup wizard to review and update the webhook address safely.";
        }
      } catch (error) {
        const classified = classifyTwilioError(error);
        webhookLiveState = "unavailable";
        webhookLiveSummary = classified.plain.title;
        webhookLiveAction = classified.plain.action;
      }
    }

    if (config.voiceTwimlAppSid) {
      try {
        const apps = await client.applications.list({ limit: 50 });
        const found = apps.find((a) => a.sid === config.voiceTwimlAppSid);
        if (found) {
          twimlLiveState = "connected";
          twimlLiveSummary = "Your outbound calling app exists in Twilio.";
          twimlLiveAction = null;
        } else {
          twimlLiveState = "action_required";
          twimlLiveSummary = "The saved calling app wasn't found in Twilio.";
          twimlLiveAction = "Re-run Setup to create or reconnect a calling app.";
        }
      } catch {
        twimlLiveState = "not_verified";
        twimlLiveSummary = "Could not inspect TwiML Apps with the current permissions.";
      }
    }

    if (config.source === "app") {
      try {
        await db.update(installationTelecomConfig).set({
          lastVerifiedAt: new Date(nowIso),
          lastVerificationResult: {
            accountState: accountLiveState,
            webhookState: webhookLiveState,
            checkedAt: nowIso,
          },
        }).where(eq(installationTelecomConfig.id, 1));
      } catch {
        // Non-fatal diagnostic cache write.
      }
    }
  }

  const originHttpsOk = env.NODE_ENV !== "production" || webhookBase.startsWith("https://");
  const workerAgeMs = workerRow ? Date.now() - workerRow.lastSeenAt.getTime() : Infinity;
  const workerState: DiagnosticState = !workerRow
    ? "not_verified"
    : workerAgeMs <= 5 * 60_000 && !workerRow.lastError
      ? "connected"
      : workerRow.lastError
        ? "action_required"
        : "unavailable";

  const endToEndDeliveryVerified =
    config.source !== "unconfigured" && Boolean(lastDeliveredSmsAt || lastInboundSmsAt);

  const checks: DiagnosticCheck[] = [
    {
      id: "auth",
      label: "Twilio authentication",
      state: accountLiveState,
      summary: accountLiveSummary,
      action: accountLiveAction,
      lastCheckedAt: live ? nowIso : (config.lastVerifiedAt ?? nowIso),
      live,
    },
    {
      id: "number",
      label: "Selected phone number",
      state: primaryPhone ? "connected" : "not_configured",
      summary: primaryPhone ? `${primaryPhone.phoneE164} (${detectedCapabilities})` : "No business phone number selected yet.",
      action: primaryPhone ? null : "Open Setup to pick an existing number from your Twilio account.",
      lastCheckedAt: nowIso,
      live,
    },
    {
      id: "origin",
      label: "Public web address",
      state: originHttpsOk ? "connected" : "action_required",
      summary: originHttpsOk ? webhookBase : `${webhookBase} is not HTTPS (required in production).`,
      action: originHttpsOk ? null : "Use an https:// public domain so Twilio webhooks and passkeys work reliably.",
      lastCheckedAt: nowIso,
      live: false,
    },
    {
      id: "webhooks",
      label: "Incoming message & call routing",
      state: webhookLiveState,
      summary: webhookLiveSummary,
      action: webhookLiveAction,
      lastCheckedAt: live ? nowIso : (config.lastVerifiedAt ?? nowIso),
      live,
    },
    {
      id: "signature",
      label: "Webhook security check",
      state: config.authToken ? "connected" : "not_configured",
      summary: config.authToken
        ? "Incoming Twilio requests are verified with your Auth Token signature."
        : "Auth Token is missing — incoming webhooks are rejected for safety.",
      action: config.authToken ? null : "Connect your Twilio Auth Token to accept incoming messages.",
      lastCheckedAt: nowIso,
      live: false,
    },
    {
      id: "messaging",
      label: "Live texting switch",
      state: config.liveSendEnabled ? "connected" : "action_required",
      summary: config.liveSendEnabled
        ? "Live texting is turned on (Twilio charges apply per text)."
        : "Live texting is turned off (safe default). Texts stay inside this app only.",
      action: config.liveSendEnabled ? null : "Turn on Live texting when you are ready to send real messages.",
      lastCheckedAt: nowIso,
      live: false,
    },
    {
      id: "voice",
      label: "Phone calling & TwiML App",
      state: config.voiceEnabled ? twimlLiveState : "not_configured",
      summary: config.voiceEnabled
        ? twimlLiveSummary
        : "Calling is off (messaging-only mode works without voice setup).",
      action: config.voiceEnabled ? twimlLiveAction : null,
      lastCheckedAt: live ? nowIso : (config.lastVerifiedAt ?? nowIso),
      live,
    },
    {
      id: "worker",
      label: "Background worker (scheduled texts)",
      state: workerState,
      summary: workerRow
        ? workerState === "connected"
          ? "Background worker is checking scheduled messages normally."
          : workerRow.lastError
            ? "Background worker reported an error on its last check."
            : "Background worker has not checked in recently."
        : "No worker check-in recorded yet. Scheduled messages need either the worker service or /api/cron/tick.",
      action: workerState === "connected" ? null : "Confirm your worker service is running (or schedule /api/cron/tick every minute).",
      lastCheckedAt: workerRow?.lastSeenAt.toISOString() ?? nowIso,
      live: false,
    },
    {
      id: "database",
      label: "Database connection",
      state: dbHealthy ? "connected" : "unavailable",
      summary: dbHealthy ? "Database is reachable and responding." : "Database could not be queried.",
      action: dbHealthy ? null : "Check DATABASE_URL and verify PostgreSQL is running.",
      lastCheckedAt: nowIso,
      live: true,
    },
    {
      id: "delivery",
      label: "Real carrier delivery check",
      state: endToEndDeliveryVerified ? "connected" : "not_verified",
      summary: endToEndDeliveryVerified
        ? "At least one real text has been received or confirmed delivered."
        : "Configuration checks do not prove carrier delivery. Send one approved test text to your own phone to confirm.",
      action: endToEndDeliveryVerified ? null : "Use Test connection below (Twilio charges apply) when ready.",
      lastCheckedAt: nowIso,
      live: false,
    },
  ];

  const configurationValid =
    dbHealthy &&
    originHttpsOk &&
    Boolean(config.authToken) &&
    Boolean(primaryPhone) &&
    accountLiveState !== "action_required" &&
    accountLiveState !== "unavailable" &&
    webhookLiveState !== "action_required";

  return {
    mode: live ? "live" : "cached",
    lastVerifiedAt: live ? nowIso : config.lastVerifiedAt,
    source: config.source,
    configurationValid,
    endToEndDeliveryVerified,
    checks,
    recentEvents: {
      lastInboundSmsAt,
      lastDeliveredSmsAt,
      lastFailedSmsAt,
      lastCallAt,
    },
    worker: {
      lastSeenAt: workerRow?.lastSeenAt.toISOString() ?? null,
      workerName: workerRow?.workerName ?? null,
      lastError: workerRow?.lastError ? "Worker reported an error (see server logs)." : null,
      status: workerState,
    },
  };
}

export async function buildSanitizedDiagnosticReport(businessId: string): Promise<Record<string, unknown>> {
  const [diag, summary] = await Promise.all([
    runConnectionDiagnostics(businessId, { live: false }),
    getMaskedTelecomSummary(),
  ]);
  return {
    app: "Business Phone Inbox",
    version: APP_VERSION,
    generatedAt: new Date().toISOString(),
    configSource: summary.source,
    vaultConfigured: summary.vault.configured,
    vaultKeyVersion: summary.vault.keyVersion,
    accountType: summary.accountType,
    accountStatus: summary.accountStatus,
    configurationValid: diag.configurationValid,
    endToEndDeliveryVerified: diag.endToEndDeliveryVerified,
    webhookBaseScheme: summary.webhookBaseUrl.startsWith("https://") ? "https" : "http",
    checks: diag.checks.map((c) => ({
      id: c.id,
      label: c.label,
      state: c.state,
      summary: c.summary,
      live: c.live,
    })),
    workerStatus: diag.worker.status,
  };
}

export async function runConnectionTest(input: {
  businessId: string;
  businessSlug: string;
  user: AppUser;
  test: "credentials" | "webhooks" | "synthetic_webhook" | "test_sms" | "test_voice_check";
  destination?: string;
  confirmCharges?: boolean;
}) {
  if (input.test === "credentials" || input.test === "webhooks") {
    const report = await runConnectionDiagnostics(input.businessId, { live: true });
    const target = report.checks.find((c) => c.id === (input.test === "credentials" ? "auth" : "webhooks"));
    return { ok: target?.state === "connected", result: target, report };
  }

  if (input.test === "synthetic_webhook") {
    const config = await getRuntimeTelecomConfig();
    if (!config.authToken) {
      return {
        ok: false,
        message: "Connect your Twilio Auth Token first so webhook signatures can be tested.",
      };
    }
    const url = webhookUrl("/api/twilio/inbound");
    const params = {
      MessageSid: "SM00000000000000000000000000000000",
      AccountSid: config.accountSid ?? "",
      From: "+15550109999",
      To: "+15550100000",
      Body: "Synthetic self-test",
    };
    const sig = twilio.getExpectedTwilioSignature(config.authToken, url, params);
    const valid = await validateTwilioSignatureAsync({ signature: sig, url, params });
    const rejected = !(await validateTwilioSignatureAsync({ signature: "invalid", url, params }));
    return {
      ok: valid && rejected,
      message: valid && rejected
        ? "Passed ($0): valid signatures are accepted and tampered signatures are blocked."
        : "Signature self-test failed. Check your Auth Token and public web address.",
      cost: "$0.00 (local check, nothing sent to Twilio)",
    };
  }

  if (input.test === "test_voice_check") {
    const config = await getRuntimeTelecomConfig();
    const ok = config.voiceEnabled && isRuntimeVoiceConfigured(config);
    return {
      ok,
      message: ok
        ? "Voice settings are present ($0 check). Place an operator-approved call from a conversation to verify audio."
        : "Voice calling is off or missing a Standard Voice API key / calling app.",
      cost: "$0.00 (no call placed)",
    };
  }

  // Operator-approved real test SMS (charges apply, ALL safeguards enforced).
  if (!input.confirmCharges) {
    return {
      ok: false,
      code: "CONFIRMATION_REQUIRED",
      message: "Confirm that Twilio charges may apply before sending a real test text.",
    };
  }
  const normalized = normalizeToE164(input.destination ?? "");
  if (!normalized) {
    return {
      ok: false,
      code: "BAD_PHONE",
      message: "Enter a valid mobile number with country code, like +1 555 010 0000.",
    };
  }
  const destError = destinationRejection(normalized);
  if (destError) {
    return { ok: false, code: "DESTINATION_NOT_ALLOWED", message: destError };
  }
  let conv: { id: string };
  try {
    conv = await startOutboundConversation(input.businessId, normalized);
  } catch (err) {
    return {
      ok: false,
      code: (err as { code?: string }).code ?? "CANNOT_START",
      message: err instanceof Error ? err.message : "Could not start the test conversation.",
    };
  }
  const outcome = await sendOutboundSms({
    user: input.user,
    businessId: input.businessId,
    businessSlug: input.businessSlug,
    conversationId: conv.id,
    body: "Test message from Business Phone Inbox. Your texting connection is working.",
    clientRequestId: newId(),
  });
  if (!outcome.ok) {
    return { ok: false, code: outcome.code, message: outcome.error };
  }
  return {
    ok: true,
    message: outcome.live
      ? "Test text handed to Twilio. Check your phone and the conversation thread to confirm delivery."
      : "Test text saved locally (live texting is turned off, so nothing was sent through Twilio).",
    messageId: outcome.messageId,
    live: outcome.live,
  };
}
