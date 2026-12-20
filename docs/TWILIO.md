# Twilio guide (generic)

Twilio is the supported telephony provider. You need your own Twilio account and number; this software ships with no Twilio credentials and no default number.

For most business owners, use the guided in-app **Setup Wizard** (**Settings → Phone connection → Open setup wizard** or `/w/<slug>/onboarding`) to connect Twilio, pick an existing number, review the proposed webhook plan, and run diagnostics. The manual environment-variable steps below remain fully supported for advanced operators and take precedence over in-app settings. See [docs/CONFIGURATION.md](CONFIGURATION.md) for precedence and encryption details.

## Messaging setup

1. In Twilio Console, buy or bring a number with SMS capability (and MMS if you want photo messages). Note its E.164 number (`+1…`) and Phone Number SID.
2. Create API keys as needed and set them **server-side only**: `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, the outbound messaging pair `TWILIO_API_KEY_SID` and `TWILIO_API_KEY_SECRET`, and a Standard (or Main) API key pair for voice (`TWILIO_VOICE_API_KEY_SID/SECRET`). Restricted keys cannot mint Voice Access Tokens.
3. In Business Phone Inbox: **Settings → Business numbers → Add** your number (mark primary). Message bodies are sent *from* the workspace's primary number; clients can never choose an arbitrary sender.
4. Point the number's **Messaging webhook** (POST) at `https://YOUR-DOMAIN/api/twilio/inbound` and its status callback expectations are handled by the app (`/api/twilio/status`). Set `TWILIO_WEBHOOK_BASE_URL=https://YOUR-DOMAIN` exactly, signature validation uses this canonical URL.
5. Keep `TWILIO_LIVE_SEND_ENABLED=false` until you are ready. When ready, set it `true`, restart, and send **one controlled test** to a phone you own. Verify exactly one sent record and one received reply.

Compliance prerequisites (A2P 10DLC in the US, carrier rules, consent/opt-out handling, local laws) are yours to complete in Twilio/your jurisdiction. The app enforces its own gates (kill switches, suppression lists, segment limits, frozen campaign approvals) but does not certify regulatory compliance.

## Voice setup (outbound)

1. Create a TwiML App whose Voice URL (POST) is `https://YOUR-DOMAIN/api/twilio/voice-outbound` and Status Callback is `https://YOUR-DOMAIN/api/twilio/voice-status`. Set `TWILIO_VOICE_TWIML_APP_SID`.
2. Optionally create a separate preflight TwiML App (`TWILIO_VOICE_PREFLIGHT_TWIML_APP_SID`) for the in-app diagnostics self-test, never reuse the production app for preflight.
3. Set `TWILIO_VOICE_ENABLED=true`, restart, and place a test call from a conversation. The browser can never dial arbitrary numbers: outbound TwiML only connects to the conversation's own number (see `lib/voice/twiml.ts`).

## Voice setup (inbound), explicit opt-in only

Inbound browser calling additionally requires changing the number's **Voice** webhook. With the in-app setup wizard, this happens only if you explicitly pick inbound browser calling, review the conflict-checked plan, and confirm it—existing external voice routing and receptionist integrations are never silently overwritten. For manual setup, only when a workspace's Settings → Incoming calls mode is set to "Ring my team in the browser" should an operator manually point the Voice URL at `https://YOUR-DOMAIN/api/twilio/voice-inbound`. In `external_receptionist` or `disabled` mode that webhook returns empty TwiML and dials nothing. Full details: docs/VOICE-INBOUND.md.

## Costs

Twilio bills per message segment, MMS, call minute/leg, and number rental, per its current pricing. The app's Usage screen reports counts from your database (not invoices). Application rate limits reduce abuse but are **not** a provider spending cap, set limits in your Twilio account/billing controls as well.

## Operator responsibilities

Use your own Twilio account and numbers. Twilio bills your usage directly,
and you control number registration and routing. Confirm consent and sender
identification requirements before sending commercial messages. Canada's
[CASL guidance](https://crtc.gc.ca/eng/internet/anti.htm) and the U.S.
[FCC rules and guidance](https://www.fcc.gov/rules-political-campaign-calls-and-texts)
cover different categories of calls and texts. Respect opt-outs, keep
suppression records, use authorized caller IDs, and follow provider and
carrier registration rules. Confirm consent obligations for recording and
voicemail, and restrict provider keys and destinations to manage fraud.
Keep an emergency-capable phone service available. Set provider geographic permissions and appropriate usage alerts. Review every billed call leg. Limits do not cap your invoice.
