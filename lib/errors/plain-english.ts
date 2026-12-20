/**
 * Plain-English error, warning and status translator for non-technical
 * business owners, with optional technical details kept separate for
 * developers and support troubleshooting.
 *
 * Never include credentials, secrets, tokens, or personal customer data in
 * returned messages or technicalDetail strings.
 */

export type ErrorContext =
  | "auth"
  | "setup"
  | "twilio"
  | "messaging"
  | "voice"
  | "contacts"
  | "settings"
  | "billing"
  | "general";

export type PlainEnglishError = {
  title: string;
  explanation: string;
  action: string;
  technicalDetail: string | null;
};

export type ErrorInput = {
  code?: string | null;
  providerCode?: string | number | null;
  status?: number | null;
  message?: string | null;
  context?: ErrorContext;
};

const PROVIDER_MESSAGES: Record<string, Omit<PlainEnglishError, "technicalDetail">> = {
  "20003": {
    title: "Twilio did not accept those credentials",
    explanation: "The Account ID or secret token you entered does not match an active Twilio account.",
    action: "Double-check both values on your Twilio Console home page and paste them again with no extra spaces.",
  },
  "20008": {
    title: "This Twilio key does not have enough permission",
    explanation: "Twilio blocked this action because the key you used is limited to fewer features than this step needs.",
    action: "Use your Account SID and Auth Token for initial setup, or create a Standard API Key in Twilio Console.",
  },
  "20404": {
    title: "Twilio could not find that item",
    explanation: "The phone number, account, or resource you selected may have been removed or belongs to a different Twilio account.",
    action: "Refresh your phone number list and make sure you are connected to the right Twilio account.",
  },
  "20429": {
    title: "Too many requests to Twilio right now",
    explanation: "Twilio temporarily slowed down requests from this app to protect your account.",
    action: "Wait about a minute, then try again.",
  },
  "20500": {
    title: "Twilio is having a temporary problem",
    explanation: "This is an issue on Twilio's side, not something you broke in your settings.",
    action: "Wait a few minutes and try again. If it keeps happening, check status.twilio.com.",
  },
  "21211": {
    title: "That phone number doesn't look right",
    explanation: "Twilio could not recognize the destination number.",
    action: "Check the digits and include the country code (for example, +1 555 010 0000).",
  },
  "21264": {
    title: "That country isn't enabled for your Twilio account",
    explanation: "Your Twilio account is currently set to block messages or calls to this country or region to prevent unexpected charges.",
    action: "Only enable that country in Twilio Console → Messaging or Voice → Geo Permissions if you actually need to reach customers there.",
  },
  "21408": {
    title: "Permission for this region is turned off",
    explanation: "Your Twilio account is not allowed to text or call this country or area yet.",
    action: "Review your allowed regions in Twilio Console → Geo Permissions before trying again.",
  },
  "21608": {
    title: "Your Twilio trial account can only message verified numbers",
    explanation: "While your Twilio account is in free trial mode, it blocks texts and calls to numbers you haven't verified first.",
    action: "Verify your own test phone number in Twilio Console, or upgrade your Twilio account to message customers.",
  },
  "21610": {
    title: "This person opted out of text messages",
    explanation: "They replied STOP (or asked not to be texted), so Twilio blocks further texts to protect their choice.",
    action: "Do not try to resend a text. Call them only if appropriate, or wait for them to text START to opt back in.",
  },
  "21612": {
    title: "This number can't receive texts from your line",
    explanation: "Twilio cannot route a text message between your business number and this destination.",
    action: "Double-check the number and confirm it supports text messages.",
  },
  "21614": {
    title: "This phone number can't receive text messages",
    explanation: "It may be a landline, toll-free line that can't accept texts, or an incomplete mobile number.",
    action: "Try calling the number instead, or ask the customer for a mobile number.",
  },
  "21617": {
    title: "That text message is too long",
    explanation: "The message exceeded the carrier limit for a single text.",
    action: "Shorten the message slightly and try sending again.",
  },
  "30003": {
    title: "The customer's phone couldn't be reached",
    explanation: "Their phone may be turned off, out of signal range, or unable to receive texts right now.",
    action: "Wait and try again later, or call them if it's urgent.",
  },
  "30004": {
    title: "This message was blocked",
    explanation: "The recipient's carrier or phone settings blocked the message.",
    action: "Double-check that the customer expects messages from you and try calling if needed.",
  },
  "30005": {
    title: "That phone number may not exist",
    explanation: "The carrier could not find an active phone line for this number.",
    action: "Confirm the phone number with the customer before trying again.",
  },
  "30006": {
    title: "That looks like a landline number",
    explanation: "Landlines usually cannot receive standard text messages.",
    action: "Call this number instead, or ask the customer for a mobile number.",
  },
  "30007": {
    title: "The mobile carrier filtered this text",
    explanation: "Mobile carriers sometimes block business texts that aren't registered yet or look like automated blasts.",
    action: "Check your business texting registration in Twilio Console (such as A2P 10DLC in the US or toll-free verification) and avoid shortened links.",
  },
  "30008": {
    title: "The carrier couldn't deliver this text",
    explanation: "The customer's phone carrier returned an unexpected delivery error.",
    action: "Check your Twilio account logs for more detail, or try contacting the customer by phone.",
  },
  "30034": {
    title: "US business texting registration is required",
    explanation: "US mobile carriers require your business phone number to be registered before delivering texts to US phones.",
    action: "Complete A2P 10DLC registration (or toll-free verification) inside Twilio Console, then test sending again.",
  },
  "31005": {
    title: "Couldn't reach the phone calling service",
    explanation: "Your browser had trouble connecting to Twilio's calling servers.",
    action: "Check your internet connection, refresh the page, and try the call again.",
  },
  "31205": {
    title: "Your calling session expired",
    explanation: "For security, browser calling sessions only stay active for a short time.",
    action: "Tap to place the call again to start a fresh session.",
  },
  "31401": {
    title: "Microphone access is blocked",
    explanation: "Your browser needs permission to use your microphone before you can make or answer calls.",
    action: "Click the lock or tune icon in your browser's address bar, allow Microphone access, then try again.",
  },
};

const APP_CODE_MESSAGES: Record<string, Omit<PlainEnglishError, "technicalDetail">> = {
  LIVE_SEND_DISABLED: {
    title: "Live texting is turned off right now",
    explanation: "This app starts with live texting turned off so nothing sends by accident or adds surprise charges.",
    action: "When you're ready to send real texts, an administrator can turn on live texting in Settings → Phone connection.",
  },
  VOICE_DISABLED: {
    title: "Phone calling is turned off",
    explanation: "Calling is currently disabled for this app or workspace.",
    action: "An administrator can turn on calling in Settings → Phone connection and Business & calls.",
  },
  VOICE_NOT_CONFIGURED: {
    title: "Calling isn't finished setting up yet",
    explanation: "You can still use text messages, but calling needs a few more settings connected in Twilio.",
    action: "Open Settings → Phone connection to finish setting up calling.",
  },
  VOICE_INBOUND_DISABLED: {
    title: "Browser ringing is turned off for this business",
    explanation: "Incoming calls are set to stay outside this app (for example, answered by your phone or an external receptionist).",
    action: "If you want your team's open tabs to ring, an administrator can change Incoming calls in Settings → Business & calls.",
  },
  BAD_INSTALL_TOKEN: {
    title: "That setup token didn't match",
    explanation: "The one-time setup token you pasted doesn't match the token stored on your server.",
    action: "Copy the exact value of OBP_INSTALL_TOKEN from your hosting dashboard (with no extra spaces) and try again.",
  },
  INSTALL_TOKEN_NOT_CONFIGURED: {
    title: "First-time setup token is missing on the server",
    explanation: "Your hosting environment doesn't have a setup token configured yet, so claiming is locked for safety.",
    action: "Ask your installer or add OBP_INSTALL_TOKEN in your hosting settings, then restart the app.",
  },
  ALREADY_INITIALIZED: {
    title: "This inbox is already set up",
    explanation: "An administrator has already completed first-time setup for this installation.",
    action: "Sign in with your administrator account to open your inbox.",
  },
  ENCRYPTION_KEY_MISSING: {
    title: "Encryption key is missing on the server",
    explanation: "To protect your Twilio credentials safely inside the database, this app refuses to save or read them without a dedicated encryption key.",
    action: "Add OBP_CREDENTIALS_KEY (64 random hex characters) in your hosting settings, then restart both the app and background worker.",
  },
  ENCRYPTION_KEY_INVALID: {
    title: "The server's encryption key isn't valid",
    explanation: "The encryption key configured on your server is either too short, malformed, or accidentally matches another setting.",
    action: "Check OBP_CREDENTIALS_KEY in your hosting settings. Do not replace an existing key unless you plan to reconnect Twilio and follow the key rotation guide.",
  },
  DECRYPTION_FAILED: {
    title: "Saved Twilio credentials couldn't be unlocked",
    explanation: "The encryption key on your server doesn't match the key used when your Twilio credentials were saved.",
    action: "Restore the original OBP_CREDENTIALS_KEY from your backup, or reconnect your Twilio account after updating the key.",
  },
  ENV_MANAGED: {
    title: "These settings are managed by your host",
    explanation: "Your Twilio credentials were entered directly in your server or hosting settings, so this page locks them to prevent conflicting setups.",
    action: "Update them in your hosting dashboard (for example, Railway Variables or your .env file), then restart the app.",
  },
  STALE_PLAN: {
    title: "Your Twilio settings changed since this preview",
    explanation: "Someone edited this phone number in Twilio after this plan was generated, so we paused before overwriting anything.",
    action: "Review a fresh plan to see the latest Twilio settings before approving changes.",
  },
  CONFLICT_REQUIRES_CONFIRMATION: {
    title: "This number is already connected to another service",
    explanation: "Changing this setting could disconnect your existing receptionist, voicemail, or texting integration.",
    action: "Review the conflict warning carefully and only confirm if you intentionally want this app to take over that setting.",
  },
  PROVISIONING_IN_PROGRESS: {
    title: "Setup is already running",
    explanation: "Another setup update for this phone number is still finishing right now.",
    action: "Wait a few seconds and refresh instead of submitting twice.",
  },
  REAUTH_REQUIRED: {
    title: "Confirm your password to continue",
    explanation: "Because this changes sensitive phone or billing settings, we ask you to verify it's still you.",
    action: "Enter your account password in the prompt to unlock this change for the next 15 minutes.",
  },
  OPTED_OUT: {
    title: "This customer opted out of texting",
    explanation: "They asked not to receive text messages from this number.",
    action: "Sending is paused to respect their request. They can text START if they ever want texts again.",
  },
  RATE_LIMIT: {
    title: "Slow down for a moment",
    explanation: "To protect your phone number and control costs, this app limits how fast messages, calls, or sign-in attempts can be sent.",
    action: "Wait a minute and try again.",
  },
  DESTINATION_NOT_ALLOWED: {
    title: "That destination isn't allowed",
    explanation: "To prevent accidental international or premium-rate charges, this number is outside your allowed calling and texting rules.",
    action: "Double-check the number. If you genuinely need to reach that country, an administrator can update allowed countries on the server.",
  },
  NO_PRIMARY_PHONE: {
    title: "No business phone number is selected yet",
    explanation: "You need a connected phone number before sending texts or making calls.",
    action: "Open Settings → Phone connection (or run Setup) to select a number from your Twilio account.",
  },
  PHONE_TAKEN: {
    title: "That phone number is already used here",
    explanation: "Each phone number can only belong to one business workspace at a time.",
    action: "Choose a different phone number, or switch to the workspace that already owns it.",
  },
  LAST_NUMBER: {
    title: "A business needs at least one phone number",
    explanation: "Removing your last number would disconnect this workspace completely.",
    action: "Add a replacement phone number first, then remove the old one.",
  },
  ACCOUNT_CHANGED: {
    title: "Scheduled message was paused because your Twilio account changed",
    explanation: "The connected Twilio account is different from the one active when this message was scheduled, so we stopped it from going out under the wrong number.",
    action: "Review the message and send it manually if you still want it delivered.",
  },
  FORBIDDEN_ROLE: {
    title: "Only administrators can do this",
    explanation: "Your team role doesn't include permission to change these settings.",
    action: "Ask a workspace owner or administrator if you need this changed.",
  },
  BAD_ACCENT_COLOR: {
    title: "Choose a slightly darker colour",
    explanation: "Very light colours make white button text hard to read.",
    action: "Pick one of the built-in colour swatches or enter a deeper hex colour like #2563eb.",
  },
  TOO_MANY_SEGMENTS: {
    title: "Your text is longer than the allowed limit",
    explanation: "Long texts split into multiple carrier parts and cost more to send.",
    action: "Shorten the message slightly or split it into two shorter texts.",
  },
  SELF_CALL: {
    title: "You can't call your own business number",
    explanation: "Calling the same line would loop the call right back to itself.",
    action: "Enter a customer's number or your own cell number instead.",
  },
  BAD_ORIGIN: {
    title: "This request was blocked for safety",
    explanation: "The web address in your browser didn't match the address configured for this app.",
    action: "Refresh the page and make sure you're visiting the main web address of your inbox.",
  },
  ACCOUNT_SUSPENDED: {
    title: "Your Twilio account is suspended or closed",
    explanation: "Twilio won't allow texting, calling, or setup changes while the account isn't active.",
    action: "Sign in to Twilio Console to check billing or account notices, then try again.",
  },
  INVALID_TWILIO_SID: {
    title: "That doesn't look like a Twilio Account SID",
    explanation: "A Twilio Account SID always starts with AC followed by 32 letters and numbers.",
    action: "Copy the Account SID directly from your Twilio Console dashboard.",
  },
};

function sanitizeDetail(raw: string | null | undefined): string | null {
  if (!raw) return null;
  // Strip anything that could resemble a secret/token/SID secret before displaying.
  return raw
    .replace(/\b[0-9a-f]{32,}\b/gi, "[hidden]")
    .replace(/(token|secret|password|key)\s*[:=]\s*\S+/gi, "$1=[hidden]")
    .slice(0, 180);
}

function buildDetail(input: ErrorInput): string | null {
  const parts: string[] = [];
  if (input.providerCode != null && String(input.providerCode).trim()) {
    parts.push(`Provider code: ${String(input.providerCode).trim()}`);
  }
  if (input.code && input.code.trim()) {
    parts.push(`Code: ${input.code.trim()}`);
  }
  if (input.status && Number.isFinite(input.status)) {
    parts.push(`Status: ${input.status}`);
  }
  return parts.length > 0 ? parts.join(" · ") : sanitizeDetail(null);
}

export function toPlainEnglishError(input: ErrorInput): PlainEnglishError {
  const providerKey = input.providerCode != null ? String(input.providerCode).trim() : "";
  if (providerKey && PROVIDER_MESSAGES[providerKey]) {
    return { ...PROVIDER_MESSAGES[providerKey], technicalDetail: buildDetail(input) };
  }

  const codeKey = (input.code ?? "").trim().toUpperCase();
  if (codeKey && APP_CODE_MESSAGES[codeKey]) {
    const base = APP_CODE_MESSAGES[codeKey];
    // Preserve custom server explanation for rate limits when informative.
    const explanation = codeKey === "RATE_LIMIT" && input.message && input.message.length < 160
      ? input.message
      : base.explanation;
    return { ...base, explanation, technicalDetail: buildDetail(input) };
  }

  const rawMsg = (input.message ?? "").trim();
  if (/Failed to fetch|NetworkError|ECONNRESET|ETIMEDOUT|network|offline|timed out/i.test(rawMsg)) {
    return {
      title: "Couldn't reach the server",
      explanation: "Your device appears to be offline, or the connection took too long to respond.",
      action: "Check your internet connection and try again in a moment.",
      technicalDetail: buildDetail(input),
    };
  }

  if (input.status === 401) {
    return {
      title: "Please sign in again",
      explanation: "Your session expired or your login details weren't accepted.",
      action: "Sign back in, then repeat what you were doing.",
      technicalDetail: buildDetail(input),
    };
  }
  if (input.status === 403) {
    return {
      title: "You don't have access to do that",
      explanation: "This action is restricted to administrators or blocked by a safety rule.",
      action: "If you think you should have access, ask your workspace owner.",
      technicalDetail: buildDetail(input),
    };
  }
  if (input.status === 404) {
    return {
      title: "We couldn't find that item",
      explanation: "It may have been removed or updated on another device.",
      action: "Refresh the page to see the latest list.",
      technicalDetail: buildDetail(input),
    };
  }
  if (input.status === 428) {
    return { ...APP_CODE_MESSAGES.REAUTH_REQUIRED, technicalDetail: buildDetail(input) };
  }
  if (input.status === 429) {
    return { ...APP_CODE_MESSAGES.RATE_LIMIT, technicalDetail: buildDetail(input) };
  }
  if (input.status && input.status >= 500) {
    return {
      title: "Something went wrong on our side",
      explanation: "The server couldn't finish this request right now.",
      action: "Wait a moment and try again. Your existing messages and settings weren't erased.",
      technicalDetail: buildDetail(input),
    };
  }

  // Fallback: keep readable message if it doesn't look like a stack trace or raw JSON.
  const cleanMsg =
    rawMsg && rawMsg.length <= 200 && !/[{}<>]|stack|TypeError|SyntaxError/i.test(rawMsg)
      ? rawMsg
      : "Something unexpected interrupted this step.";

  return {
    title:
      input.context === "twilio"
        ? "Couldn't complete the Twilio step"
        : input.context === "messaging"
          ? "That message couldn't be sent"
          : input.context === "voice"
            ? "That call couldn't be started"
            : input.context === "settings"
              ? "Those settings couldn't be saved"
              : "Something didn't work",
    explanation: cleanMsg,
    action: "Check your details and try again. If this keeps happening, share the technical details below with whoever manages your installation.",
    technicalDetail: buildDetail(input),
  };
}

/** Short one-line plain-English summary for compact banners and message bubbles. */
export function plainEnglishSummary(input: ErrorInput): string {
  const err = toPlainEnglishError(input);
  return `${err.title}. ${err.action}`;
}
