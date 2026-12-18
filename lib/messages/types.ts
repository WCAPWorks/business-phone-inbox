export type MessageDirection = "inbound" | "outbound";

export type ConversationRecord = {
  id: string;
  remotePhoneE164: string;
  displayName: string | null;
  lastMessagePreview: string | null;
  lastMessageDirection: string | null;
  lastMessageAt: Date | null;
  optedOutAt: Date | null;
  optOutType: string | null;
};

export type MessageRecord = {
  id: string;
  conversationId: string;
  direction: MessageDirection;
  body: string;
  twilioSid: string | null;
  clientRequestId: string | null;
  providerStatus: string;
  numSegments: number | null;
  errorCode: string | null;
  errorMessage: string | null;
  sentByUserId: string | null;
  sentByName: string | null;
  numMedia: number;
  createdAt: Date;
};

export type InboxItem = {
  id: string;
  displayName: string | null;
  phone: string;
  phoneDisplay: string;
  preview: string | null;
  lastDirection: string | null;
  lastMessageAt: string | null;
  unreadCount: number;
  optedOut: boolean;
  assignedToUserId: string | null;
  assignedToName: string | null;
  status: string;
  pinnedAt: string | null;
  priority: string;
};

export type MessageDto = {
  media?: Array<{ url: string; contentType: string }>;
  id: string;
  direction: MessageDirection;
  body: string;
  createdAt: string;
  providerStatus: string;
  delivery: "sending" | "sent" | "delivered" | "failed" | "unknown";
  errorCode: string | null;
  errorMessage: string | null;
  sentByName: string | null;
  numMedia: number;
  numSegments: number | null;
};
