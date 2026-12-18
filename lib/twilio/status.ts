export type UserFacingDelivery =
  | "sending"
  | "sent"
  | "delivered"
  | "failed"
  | "unknown";

export type SendRequestState =
  | "prepared"
  | "sending"
  | "accepted"
  | "sent"
  | "delivered"
  | "failed"
  | "unknown"
  | "reconciled";

const STATUS_RANK: Record<string, number> = {
  queued: 1,
  accepted: 2,
  scheduled: 2,
  sending: 3,
  sent: 4,
  delivered: 10,
  read: 10,
  undelivered: 10,
  failed: 10,
  canceled: 10,
  unknown: 6,
};

export function mapTwilioStatus(status: string | null | undefined): UserFacingDelivery {
  const value = (status ?? "").toLowerCase();
  if (["queued", "accepted", "scheduled", "sending", "receiving", "received"].includes(value)) {
    return "sending";
  }
  if (value === "sent") return "sent";
  if (value === "delivered" || value === "read") return "delivered";
  if (["failed", "undelivered", "canceled"].includes(value)) return "failed";
  if (value === "unknown") return "unknown";
  return "unknown";
}

export function deliveryLabel(status: UserFacingDelivery): string {
  switch (status) {
    case "sending":
      return "Sending";
    case "sent":
      return "Sent";
    case "delivered":
      return "Delivered";
    case "failed":
      return "Failed";
    case "unknown":
      return "Delivery unknown";
  }
}

export function isTerminalStatus(status: string | null | undefined): boolean {
  const value = (status ?? "").toLowerCase();
  return ["delivered", "read", "failed", "undelivered", "canceled"].includes(value);
}

export function shouldAcceptStatusUpdate(current: string | null | undefined, incoming: string): boolean {
  if (!current) return true;
  // Exact replay: no-op so duplicates never rewrite timestamps.
  if (current.toLowerCase() === incoming.toLowerCase()) return false;
  // Terminal state is final: any terminal -> different-terminal transition
  // (including failed -> delivered) is an out-of-order replay, not progress.
  if (isTerminalStatus(current)) return false;
  const currentRank = STATUS_RANK[current.toLowerCase()] ?? 0;
  const incomingRank = STATUS_RANK[incoming.toLowerCase()] ?? 5;
  return incomingRank >= currentRank;
}

export function twilioErrorCopy(code: string | null | undefined): string {
  switch (String(code ?? "")) {
    case "21610":
      return "This number has opted out of SMS.";
    case "21211":
      return "The destination number is invalid.";
    case "21612":
      return "Twilio cannot route SMS to this number.";
    case "21614":
      return "This number is not a valid mobile number.";
    case "30003":
      return "The destination handset was unreachable.";
    case "30004":
      return "The message was blocked by the destination.";
    case "30005":
      return "The destination number is unknown.";
    case "30006":
      return "The destination appears to be a landline.";
    case "30007":
      return "A carrier filtered this message. Canadian long-code A2P traffic can be filtered.";
    case "30008":
      return "The carrier reported an unknown delivery error.";
    case "30034":
      return "US A2P registration is required for this destination.";
    default:
      return "The message was not delivered.";
  }
}

export function isOptOutError(code: string | null | undefined) {
  return String(code ?? "") === "21610";
}
