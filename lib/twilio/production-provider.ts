import twilio from "twilio";
import { destinationRejection } from "@/lib/phone";
import { VALIDITY_PERIOD_SECONDS } from "@/lib/constants";
import { logError } from "@/lib/logging";
import { getRuntimeTelecomConfig } from "@/lib/twilio/runtime-config";
import type {
  ProviderListedMessage,
  ProviderSendInput,
  ProviderSendResult,
  SmsProvider,
} from "@/lib/twilio/provider";

async function getClient() {
  const config = await getRuntimeTelecomConfig();
  if (config.accountSid && config.apiKeySid && config.apiKeySecret) {
    return twilio(config.apiKeySid, config.apiKeySecret, {
      accountSid: config.accountSid,
    });
  }
  if (config.accountSid && config.authToken) {
    return twilio(config.accountSid, config.authToken);
  }
  throw new Error("Twilio credentials are not configured.");
}

function isAmbiguousError(error: unknown): boolean {
  if (!error || typeof error !== "object") return true;
  const err = error as { status?: number; code?: number | string; message?: string; name?: string };
  if (err.status && err.status >= 400 && err.status < 500) return false;
  const message = String(err.message ?? "");
  if (/ECONNRESET|ETIMEDOUT|timeout|network|socket|aborted|UND_ERR/i.test(message)) return true;
  if (err.status && err.status >= 500) return true;
  if (!err.status) return true;
  return true;
}

function errorCodeOf(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const err = error as { code?: number | string };
  return err.code != null ? String(err.code) : undefined;
}

function errorMessageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  return "Twilio request failed.";
}

export class TwilioSmsProvider implements SmsProvider {
  readonly id = "twilio" as const;

  async send(input: ProviderSendInput): Promise<ProviderSendResult> {
    const reason = destinationRejection(input.to);
    if (reason) return { kind: "rejected", errorCode: "DESTINATION_NOT_ALLOWED", errorMessage: reason };
    try {
      const client = await getClient();
      const message = await client.messages.create({
        to: input.to,
        ...(input.messagingServiceSid ? { messagingServiceSid: input.messagingServiceSid } : { from: input.from }),
        body: input.body || undefined,
        mediaUrl: input.mediaUrl,
        statusCallback: input.statusCallback,
        smartEncoded: input.smartEncoded,
        validityPeriod: input.validityPeriod ?? VALIDITY_PERIOD_SECONDS,
      });
      return {
        kind: "accepted",
        sid: message.sid,
        status: message.status,
        numSegments: message.numSegments ? Number(message.numSegments) : undefined,
        dateCreated: message.dateCreated ?? undefined,
      };
    } catch (error) {
      logError("twilio.send.failed", { errorCode: errorCodeOf(error) });
      if (isAmbiguousError(error)) {
        return { kind: "ambiguous", errorMessage: errorMessageOf(error) };
      }
      return {
        kind: "rejected",
        errorCode: errorCodeOf(error),
        errorMessage: errorMessageOf(error),
        httpStatus: (error as { status?: number }).status,
      };
    }
  }

  async findRecentMessages(input: { to: string; from: string; since: Date; until: Date }) {
    const client = await getClient();
    const page = await client.messages.list({
      to: input.to,
      from: input.from,
      dateSentAfter: input.since,
      dateSentBefore: input.until,
      limit: 50,
    });
    return page.map(toListed);
  }

  async fetchMessage(sid: string): Promise<ProviderListedMessage | null> {
    try {
      const client = await getClient();
      const message = await client.messages(sid).fetch();
      return toListed(message);
    } catch {
      return null;
    }
  }
}

function toListed(message: {
  sid: string;
  to: string;
  from: string;
  body: string | null;
  status: string;
  dateCreated: Date | null;
  dateSent: Date | null;
  errorCode: number | null;
  numSegments: string | null;
}): ProviderListedMessage {
  return {
    sid: message.sid,
    to: message.to,
    from: message.from,
    body: message.body,
    status: message.status,
    dateCreated: message.dateCreated,
    dateSent: message.dateSent,
    errorCode: message.errorCode != null ? String(message.errorCode) : null,
    numSegments: message.numSegments,
  };
}

export const twilioSmsProvider = new TwilioSmsProvider();
