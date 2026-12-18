# Physical-device acceptance checklist

Physical devices have not been verified for this version. Use a test installation on a device you control. Record results per item: PASS / FAIL / N-A, device + OS version, build/commit, date,
and notes. Do not mark items pass from simulators or desktop Chrome device
emulation.

## Test setup

- Staging URL: ______________________ (must be the release-candidate commit: ______________________)
- Test Twilio number (yours, with a small balance): ______________________
- Test recipient phone numbers (your own / team volunteers only): ______________________
- Devices: iPhone ____________ (iOS ______), Android ____________ (Android ______), iPad ____________ (iPadOS ______), desktop ____________

## Installation

1. **iPhone Safari**, open the staging URL in Safari. Confirm the install banner appears. Tap Share → Add to Home Screen → Add. Open the Home Screen icon.
   - Opens full-screen (no Safari address bar), correct icon/name, no white flash of the wrong theme.
2. **Android Chrome**, open the staging URL. Confirm the install banner's **Install** button appears. Tap Install → Install app. Open from the app drawer.
   - Opens standalone, maskable icon not clipped by the launcher mask.
3. **Desktop Chrome/Edge**, confirm the install affordance (address-bar icon or banner) appears; install and reopen.
4. **Already-installed state**, reopening the installed app must not show install guidance again.

## Notifications and badges

5. In the installed app: Settings → Enable Notifications. Grant permission.
   - Settings shows "Operational". No customer message text appears in notification bodies (privacy: generic text only).
6. From a second browser/session, send yourself a text (business number → your test number → reply in the app).
   - With the app open: the conversation updates immediately (push wake). With the app closed/backgrounded: a notification arrives within ~1 minute; tapping it opens the correct conversation in the correct workspace.
   - Home-screen badge count (iOS/Android launchers that support it) matches the in-app unread total; reading all messages clears it.
7. With notifications denied at OS level: Settings shows the recovery hint; re-enabling in OS settings + tapping Reconnect restores "Operational".
8. Sign out on the device, sign in as a different user: no notifications for the previous user's businesses arrive; unread badge resets appropriately.

## Keyboard, viewport, and media

9. Open any conversation from the installed app. Focus the composer.
   - Composer stays visible above the keyboard; scrolling the thread still works; safe-area padding keeps controls off the home indicator/notch. Rotate the device: layout adapts without losing the draft.
10. Type a draft, switch to another conversation and back.
    - Draft is still there (drafts are stored per conversation on-device).
11. Attach a photo from the camera and from the photo library; send it.
    - Upload succeeds on Wi-Fi and on cellular; the image renders in the thread; tapping it opens a preview; the recipient receives it.
12. Lock the phone mid-thread and unlock; background the app for several minutes (iOS may suspend it) and reopen.
    - Session persists (no surprise sign-out), scroll position/conversation restored, no duplicate messages.

## Calling (foreground PWA limits apply)

13. Make an outbound browser call from the installed app (desktop Chrome first, then Android installed PWA; iOS Safari PWA VoIP is best-effort, see docs/VOICE-INBOUND.md limitations).
    - Audio connects both ways, mute works, DTMF tones reach IVR, ending hangs up cleanly; the call appears once in Call history.
14. Make an outbound **cellular callback** call from the phone.
    - Your phone rings first, then the customer; caller ID shows the business number; hangup ends both legs.
15. Incoming browser call (only if the test workspace mode is `in_app`): call the number from another phone with the app open.
    - Ringing UI appears within a few seconds; Answer connects once (single claim even if two tabs answer, test with two open tabs/devices); Decline/miss routes per the configured fallback (voicemail/forwarding).
    - Record honestly if backgrounded/locked iOS does not ring: that is the documented PWA limitation; cellular forwarding/voicemail fallback is the supported path there.
16. Voicemail (test workspace routed to voicemail): leave a message; open Voicemails in the app.
    - Recording plays in-app, marked heard/unheard correctly, new-voicemail notification arrives, other-workspace users cannot open it (verify with a second account).

## Updates and recovery

17. Deploy a new build to staging (or bump the service worker) while the installed app is open with a draft typed / a call active.
    - An "Update" banner appears without reloading; during a call or with composer text present, tapping Update explains the wait instead of interrupting; after ending the call and tapping Update, the app reloads to the new version with the session intact.
18. Kill connectivity (airplane mode): open the installed app.
    - Shows a clear offline/blocked state; sending attempts fail visibly with an explanation, nothing silently queues for later delivery. Reconnect: app recovers without a manual reinstall; no duplicate sends.
19. Rotate/revoke: sign out from another device session (Settings → Security → sessions, Better Auth installs), then use the old device.
    - The old session is rejected on next action and the app returns to sign-in.

## Sign-off

| Item | Result | Device/OS | Notes |
| --- | --- | --- | --- |
| 1–4 Installation | | | |
| 5–8 Notifications/badges | | | |
| 9–12 Keyboard/viewport/media | | | |
| 13–16 Calling/voicemail | | | |
| 17–19 Updates/recovery | | | |

Any FAIL on items 5–8 (notifications), 11 (media), or 13–15 (calling) blocks
calling the release "device-verified". Document workarounds in docs/TROUBLESHOOTING.md
before release.
