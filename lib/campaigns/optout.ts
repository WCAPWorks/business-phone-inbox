// Twilio long-code opt-out semantics, mirrored locally. Twilio enforces these
// at the provider level; this module keeps our suppression list in sync.
// Matching is intentionally strict: the whole message must be exactly one
// keyword (case-insensitive, surrounding whitespace trimmed). A sentence that
// merely contains "stop" is ordinary conversation.

const STOP_KEYWORDS = new Set([
  "stop",
  "stopall",
  "unsubscribe",
  "cancel",
  "end",
  "quit",
  "revoke",
  "optout",
]);

// Twilio also treats YES as opt-in, but a lone "yes" is ordinary conversation
// in a support inbox. Never infer re-consent from it.
const START_KEYWORDS = new Set(["start", "unstop"]);

export type OptOutSignal = "stop" | "start" | null;

export function classifyOptOutBody(body: string): OptOutSignal {
  const normalized = body.trim().toLowerCase();
  if (STOP_KEYWORDS.has(normalized)) return "stop";
  if (START_KEYWORDS.has(normalized)) return "start";
  return null;
}

export function classifyOptOutType(optOutType: string | null | undefined): OptOutSignal {
  if (!optOutType) return null;
  const normalized = optOutType.trim().toLowerCase();
  if (normalized === "stop") return "stop";
  if (normalized === "start") return "start";
  return null;
}
