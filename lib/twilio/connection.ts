import { ne } from "drizzle-orm";
import twilio from "twilio";
import { businessPhoneNumbers } from "@/db/schema";
import { getDb } from "@/lib/db";
import { getEnv } from "@/lib/env";
import { isLiveSendEnabled, isVoiceEnabled } from "@/lib/env";
import { listBusinessPhones, getWorkspaceSettings } from "@/lib/business/settings";
import { normalizeToE164 } from "@/lib/phone";
import { webhookUrl } from "@/lib/twilio/validate";

/**
 * Read-only Twilio connection inspection for onboarding.
 *
 * This module only READS account state (numbers list, webhook URLs). It
 * never updates a phone number, never changes any webhook, and never
 * returns credentials. The structural guard in tests/voice-guard enforces
 * that no code path in this app writes telephony routing.
 */
function getReadClient() {
  const env = getEnv();
  if (env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN) {
    return twilio(env.TWILIO_ACCOUNT_SID, env.TWILIO_AUTH_TOKEN);
  }
  if (env.TWILIO_ACCOUNT_SID && env.TWILIO_API_KEY_SID && env.TWILIO_API_KEY_SECRET) {
    return twilio(env.TWILIO_API_KEY_SID, env.TWILIO_API_KEY_SECRET, { accountSid: env.TWILIO_ACCOUNT_SID });
  }
  return null;
}

export type AccountNumber = {
  sid: string;
  phoneNumber: string;
  friendlyName: string | null;
  sms: boolean;
  voice: boolean;
  mms: boolean;
};

export async function listAccountNumbers(businessId?: string): Promise<AccountNumber[]> {
  const client = getReadClient();
  if (!client) return [];
  const numbers = await client.incomingPhoneNumbers.list({ limit: 20 });
  let otherPhones = new Set<string>();
  let otherSids = new Set<string>();
  if (businessId) {
    const db = await getDb();
    const rows = await db
      .select({
        phoneE164: businessPhoneNumbers.phoneE164,
        twilioPhoneNumberSid: businessPhoneNumbers.twilioPhoneNumberSid,
      })
      .from(businessPhoneNumbers)
      .where(ne(businessPhoneNumbers.businessId, businessId));
    otherPhones = new Set(rows.map((r) => normalizeToE164(r.phoneE164) ?? r.phoneE164));
    otherSids = new Set(rows.map((r) => r.twilioPhoneNumberSid).filter((s): s is string => Boolean(s)));
  }
  return numbers
    .filter((n) => {
      if (!businessId) return true;
      const normalized = normalizeToE164(n.phoneNumber) ?? n.phoneNumber;
      return !otherPhones.has(normalized) && !otherSids.has(n.sid);
    })
    .map((n) => ({
      sid: n.sid,
      phoneNumber: n.phoneNumber,
      friendlyName: n.friendlyName ?? null,
      sms: Boolean(n.capabilities?.sms),
      voice: Boolean(n.capabilities?.voice),
      mms: Boolean(n.capabilities?.mms),
    }));
}

function pathSuffix(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).pathname;
  } catch {
    return null;
  }
}

export type ChecklistStep = {
  key: string;
  label: string;
  state: "done" | "todo" | "info";
  detail: string;
};

export type TwilioStatus = {
  credentialsConfigured: boolean;
  liveSendEnabled: boolean;
  voiceEnabled: boolean;
  voiceMode: string;
  numbers: Array<{
    phoneE164: string;
    isPrimary: boolean;
    smsEnabled: boolean;
    voiceEnabled: boolean;
    messagingWebhook: "connected" | "elsewhere" | "unknown";
    messagingWebhookPath: string | null;
    voiceWebhookPath: string | null;
  }>;
  steps: ChecklistStep[];
  accountError: string | null;
};

export async function getTwilioStatus(businessId: string): Promise<TwilioStatus> {
  const env = getEnv();
  const settings = await getWorkspaceSettings(businessId);
  const phones = await listBusinessPhones(businessId);
  const credentialsConfigured = Boolean(env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && env.TWILIO_API_KEY_SID && env.TWILIO_API_KEY_SECRET);
  const expectedMessaging = webhookUrl("/api/twilio/inbound");
  const client = getReadClient();

  let accountError: string | null = null;
  const numbers: TwilioStatus["numbers"] = [];
  for (const phone of phones) {
    let messagingWebhook: TwilioStatus["numbers"][number]["messagingWebhook"] = "unknown";
    let messagingWebhookPath: string | null = null;
    let voiceWebhookPath: string | null = null;
    if (client && phone.twilioPhoneNumberSid) {
      try {
        const fetched = await client.incomingPhoneNumbers(phone.twilioPhoneNumberSid).fetch();
        const messagingUrl = fetched.smsUrl ?? null;
        messagingWebhookPath = pathSuffix(messagingUrl);
        messagingWebhook = messagingUrl === expectedMessaging ? "connected" : "elsewhere";
        voiceWebhookPath = pathSuffix(fetched.voiceUrl ?? null);
      } catch {
        accountError = "Some number details could not be read from Twilio. Check the credentials and try again.";
      }
    }
    numbers.push({
      phoneE164: phone.phoneE164,
      isPrimary: phone.isPrimary,
      smsEnabled: phone.smsEnabled,
      voiceEnabled: phone.voiceEnabled,
      messagingWebhook,
      messagingWebhookPath,
      voiceWebhookPath,
    });
  }

  const primary = numbers.find((n) => n.isPrimary) ?? numbers[0];
  const steps: ChecklistStep[] = [
    {
      key: "credentials",
      label: "Messaging credentials configured",
      state: credentialsConfigured ? "done" : "todo",
      detail: credentialsConfigured
        ? "The required settings are present. Verify delivery separately."
        : "Add your Twilio keys in your hosting settings (TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_API_KEY_SID and TWILIO_API_KEY_SECRET), save them there, then restart the app from your host's dashboard.",
    },
    {
      key: "number",
      label: "Business number added",
      state: phones.length > 0 ? "done" : "todo",
      detail: phones.length > 0
        ? `${phones.length} number${phones.length === 1 ? "" : "s"} in this business.`
        : "Add the number customers will text and call (Settings → Business numbers, or pick from your Twilio account below).",
    },
    {
      key: "messaging-webhook",
      label: "Incoming texts routed to this app",
      state: primary?.messagingWebhook === "connected" ? "done" : primary ? "todo" : "info",
      detail: primary?.messagingWebhook === "connected"
        ? "Your primary number's messaging webhook already points here."
        : primary
          ? `In Twilio, open this number's settings and paste this app's address as the messaging address: ${expectedMessaging} (choose the HTTPS option if asked). Only do this for numbers you want this app to answer.`
          : `After adding a number, paste this app's address as its messaging address in Twilio: ${expectedMessaging}`,
    },
    {
      key: "live-send",
      label: "Live texting turned on",
      state: isLiveSendEnabled(env) ? "done" : "info",
      detail: isLiveSendEnabled(env)
        ? "Outbound texts can be sent for real (your Twilio account is charged per message)."
        : "Still off (safe default). When you are ready, turn on live texting in your hosting settings (name: TWILIO_LIVE_SEND_ENABLED, value: true), restart the app, then send one test text to your own phone.",
    },
    {
      key: "voice",
      label: "Calling configured",
      state: isVoiceEnabled(env) ? "done" : "info",
      detail: isVoiceEnabled(env)
        ? `Outbound calling is on. Incoming browser ringing: ${settings.voiceMode === "in_app" ? "enabled for this business" : "off (mode: " + settings.voiceMode.replace("_", " ") + ")"}.`
        : "Calling is off. When ready, turn it on in your hosting settings (TWILIO_VOICE_ENABLED=true, plus your voice API key and TwiML App SID from Twilio). Answering calls in this app stays off unless you also choose it under Business & calls above.",
    },
    {
      key: "compliance",
      label: "Carrier registration & consent",
      state: "info",
      detail: "Some countries/carriers require registration (in the US this registration is called A2P 10DLC) and lawful consent before texts deliver. Complete Twilio's steps for your jurisdiction, the app cannot do this for you.",
    },
  ];

  return {
    credentialsConfigured,
    liveSendEnabled: isLiveSendEnabled(env),
    voiceEnabled: isVoiceEnabled(env),
    voiceMode: settings.voiceMode,
    numbers,
    steps,
    accountError,
  };
}
