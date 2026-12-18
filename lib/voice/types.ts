export type VoiceCallDirection = "inbound" | "outbound";

export type VoiceCallKind = "human" | "ai";

export type VoiceCallStatus =
  | "initiated"
  | "dialing"
  | "ringing"
  | "in-progress"
  | "completed"
  | "busy"
  | "failed"
  | "no-answer"
  | "canceled";

/** Monotonic rank: status updates must never move backwards. Terminals share a rank. */
export const VOICE_STATUS_RANK: Record<VoiceCallStatus, number> = {
  initiated: 0,
  dialing: 1,
  ringing: 2,
  "in-progress": 3,
  completed: 4,
  busy: 4,
  failed: 4,
  "no-answer": 4,
  canceled: 4,
};

export const TERMINAL_VOICE_STATUSES: ReadonlySet<string> = new Set([
  "completed",
  "busy",
  "failed",
  "no-answer",
  "canceled",
]);

export function isVoiceCallStatus(value: unknown): value is VoiceCallStatus {
  return typeof value === "string" && value in VOICE_STATUS_RANK;
}

export type MintVoiceTokenCommand = {
  user: { id: string; email: string; name: string };
  businessId: string;
  conversationId: string;
  clientCallId: string;
  mode?: "browser" | "native";
};

export type MintVoiceTokenResult =
  | { ok: true; token: string; expiresAt: string; callId: string; replayed: boolean }
  | { ok: false; error: string; code: string; status: number };

export type CallMode = "browser" | "cellular" | "native";

export function isCallMode(value: unknown): value is CallMode {
  return value === "browser" || value === "cellular" || value === "native";
}

export type StartCellularCallCommand = {
  user: { id: string; email: string; name: string };
  businessId: string;
  conversationId: string;
  clientCallId: string;
};

export type StartCellularCallResult =
  | { ok: true; callId: string; status: string; replayed: boolean }
  | { ok: false; error: string; code: string; status: number };

export type CancelCellularCallResult =
  | { ok: true; alreadyEnded: boolean }
  | { ok: false; error: string; code: string; status: number };

export type CallDto = {
  id: string;
  conversationId: string;
  displayName: string | null;
  phone: string;
  phoneDisplay: string;
  direction: string;
  kind: string;
  mode: string;
  status: string;
  startedAt: string | null;
  answeredAt: string | null;
  endedAt: string | null;
  durationSeconds: number | null;
  initiatedByName: string | null;
  createdAt: string;
};

export type CallDetailDto = CallDto & {
  /** Twilio leg SIDs, for correlating with Twilio Console logs. Internal only. */
  twilioParentSid: string | null;
  twilioChildSid: string | null;
  cellularBridgeMode: string | null;
  conferenceSid: string | null;
  cellularQuality: import("@/lib/voice/cellular-quality").CellularQuality | null;
  errorCode: string | null;
  errorMessage: string | null;
  qualitySummary: import("@/lib/voice/quality").CallQualitySummary | null;
};
