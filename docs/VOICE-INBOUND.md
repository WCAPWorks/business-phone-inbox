# Voice: outbound, inbound, forwarding, voicemail

## Modes (per workspace, Settings → Incoming calls)

| Mode | Behavior |
| --- | --- |
| `disabled` (default for new installs) | This app never rings. The number keeps behaving however Twilio is configured today. |
| `external_receptionist` | An external system (for example an answering service or AI receptionist configured in Twilio Console) keeps answering. This app's inbound webhook, even if called, returns empty TwiML and dials nothing, records no call row, and plays no greeting. |
| `in_app` | The first ten active members by membership creation time are targeted simultaneously (first answer wins, Twilio `<Dial>` semantics), then the optional operator-configured forwarding number, then voicemail. After-hours behavior is configurable (voicemail / forwarding / external). |

**Provider configuration:** Enabling `in_app` in Settings enables browser tokens and this app's TwiML; it does not by itself change the number's Voice webhook. The guided setup can propose and apply that change only after administrator review and confirmation, subject to conflict checks. Alternatively, the operator can configure `https://YOUR-DOMAIN/api/twilio/voice-inbound` manually in Twilio Console. Existing external routing must be reviewed before any change.

## Outbound (preserved from the original app)

- Browser VoIP (Voice JS SDK, outbound-only token, never registered for inbound in the outbound hook).
- Cellular callback (rings the operator's verified callback number, then the customer; caller ID is the workspace primary number).
- Preflight diagnostics with a dedicated TwiML app; rate limits; conversation-bound destinations only.

## Inbound browser ringing

- Server mints an inbound-capable token **only** when mode is `in_app` (`lib/voice/inbound-token.ts`, the single audited grant site) for the caller's own identity.
- `hooks/use-inbound-call.ts` is the only place that calls `device.register()`. Answer/decline happen in the incoming-call overlay. A second tab that is already on a call rejects extra rings.
- Simultaneous ringing can alert several operators; Twilio connects exactly one answered leg. Acknowledged limitation: there is no custom "claim" protocol beyond Twilio's first-answer-wins.
- Token refresh via `tokenWillExpire`; workspace revocation stops new tokens immediately, and membership checks gate every call API.

## Forwarding & voicemail

- Forwarding target is a single operator-verified number stored in workspace settings (never caller-supplied, never arbitrary). Verify it yourself. It may ring when no browser can be targeted, after a busy, failed or unanswered browser attempt, or after hours when configured. Offline members can occupy the ten available targets. Avoid forwarding chains and test fallback before relying on it.
- Voicemail: optional HTTPS greeting URL (`<Play>`) or a spoken prompt, then `<Record>` (max 180s, transcription off). Recording callbacks are signature-verified and deduplicated by RecordingSid. Playback streams through your server after membership checks; recording URLs/credentials never reach clients. Regular call recording stays off.
- Business hours: `mon`…`sun` windows (`["09:00","17:00"]`) evaluated in the workspace time zone; no schedule = always open.

## Mobile/PWA limits (read this)

A home-screen PWA web app **cannot** reliably receive background VoIP on iOS/Android the way a native phone app can. Inbound browser ringing works while the app/tab is alive and registered. When it is backgrounded, suspended, or closed, calls follow the configured forwarding/voicemail path. Push notifications may announce voicemails/missed activity but are not a telephony transport. Physical-device behavior must be validated on your own devices (checklist in the release report).

## Emergency calling

Business Phone Inbox is not an emergency telephone service and must not be marketed as one. Ensure your Twilio configuration and local obligations around emergency calling are handled outside this app; if required emergency configuration is absent, fail safe (no misleading calling claims in UI).
