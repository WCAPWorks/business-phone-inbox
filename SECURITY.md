# Security

Business Phone Inbox v1.2.0 • Effective 20 December 2026

## Report a security problem privately

Send a [private security report on GitHub](https://github.com/WCAPWorks/business-phone-inbox/security/advisories/new) to the Business Phone Inbox maintainers. Tell us which version you use, what happened, who could be affected and how to reproduce the problem with fictional data.

Do not post the details publicly or send customer messages, recordings, passwords or access keys. Test only systems you have permission to test. If the problem affects a modified version, also contact its maintainer.

WCAP Works Inc. cannot promise a response or fix by a particular date. We remain responsible for any action required by law.

## If you suspect someone has access

Contact the person who manages your installation immediately. If you manage it, restrict access, replace exposed passwords and keys, check call and message charges and contact your providers. Preserve relevant records securely and follow any breach notification requirements that apply.

## Protect your installation

Limit first-time setup to a trusted administrator. Keep the setup code private and replace it if exposed. Use secure connections, separate keys for each installation and a second sign-in step. Check who has access regularly and remove former staff promptly.

If you connect Twilio inside the app, credentials are encrypted in your own PostgreSQL database with AES-256-GCM using the external `OBP_CREDENTIALS_KEY` secret. Keep that key outside the database, share the exact same key between the app and worker, and back it up separately from database dumps—without it, stored credentials cannot be recovered. See [docs/CONFIGURATION.md](docs/CONFIGURATION.md) for key rotation and precedence rules.

Keep backups secure and test that you can restore them. Review provider settings and charges before allowing live calls, texts or campaigns. See the [security guide](docs/SECURITY-GUIDE.md) for server settings.
