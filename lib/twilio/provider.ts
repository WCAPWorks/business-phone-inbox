export type ProviderSendInput = {
  to: string;
  from: string;
  // When set, the provider sends via this Messaging Service instead of `from`.
  messagingServiceSid?: string;
  body: string;
  mediaUrl?: string[];
  statusCallback: string;
  validityPeriod: number;
  smartEncoded: boolean;
};

export type ProviderSendResult =
  | {
      kind: "accepted";
      sid: string;
      status: string;
      numSegments?: number;
      dateCreated?: Date;
    }
  | {
      kind: "rejected";
      errorCode?: string;
      errorMessage: string;
      httpStatus?: number;
    }
  | {
      kind: "ambiguous";
      errorMessage: string;
    };

export type ProviderListedMessage = {
  sid: string;
  to: string;
  from: string;
  body: string | null;
  status: string;
  dateCreated: Date | null;
  dateSent: Date | null;
  errorCode: string | null;
  numSegments: string | null;
};

export interface SmsProvider {
  readonly id: "mock" | "twilio";
  send(input: ProviderSendInput): Promise<ProviderSendResult>;
  findRecentMessages(input: {
    to: string;
    from: string;
    since: Date;
    until: Date;
  }): Promise<ProviderListedMessage[]>;
  fetchMessage(sid: string): Promise<ProviderListedMessage | null>;
}

let override: SmsProvider | null = null;

export function setSmsProviderForTests(provider: SmsProvider | null) {
  if (process.env.NODE_ENV === "production") {
    throw new Error("Cannot override SMS provider in production.");
  }
  override = provider;
}

export function getSmsProviderOverride() {
  return override;
}
