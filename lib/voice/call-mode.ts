/**
 * Operator's preferred outbound call mode. Client-only (localStorage):
 * Cellular is the reliable default; Browser calls directly through WebRTC.
 */
export type CallModePreference = "cellular" | "browser";

export const DEFAULT_CALL_MODE: CallModePreference = "cellular";

const STORAGE_KEY = "obp.callMode";

export function getPreferredCallMode(): CallModePreference | null {
  if (typeof window === "undefined") return null;
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    return stored === "cellular" || stored === "browser" ? stored : null;
  } catch {
    return null;
  }
}

export function setPreferredCallMode(mode: CallModePreference) {
  try {
    window.localStorage.setItem(STORAGE_KEY, mode);
  } catch {
    /* private mode: preference simply won't persist */
  }
}
