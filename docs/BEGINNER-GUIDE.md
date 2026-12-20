# Beginner Setup Guide

Set up your own shared business phone inbox in about 15–20 minutes — no command line or coding experience required for Railway.

> **Before you start:** The software is free (Apache-2.0). You pay **Railway** directly for hosting (small hobby plans typically start around a few dollars per month) and **Twilio** directly for your phone number, texts, and calls. **Emergency calling (911/112/999) is not supported** — always keep a separate regular phone.

## Step 1: Deploy on Railway

1. Click **Deploy on Railway** from the repository or website.
2. Railway automatically creates three parts inside your own project:
   - The **app** (your web inbox)
   - A private **postgres** database (holds your messages and settings)
   - A background **worker** (sends scheduled messages)
3. Railway also creates all required internal security keys automatically, including `OBP_CREDENTIALS_KEY` (which protects your Twilio credentials inside the database).
4. Once Railway shows **Healthy**, open the public `https://…` link it created for your `app`.

## Step 2: Create your administrator account

1. Visit `https://YOUR-RAILWAY-ADDRESS/setup`.
2. Sign in and create your first administrator account using your email and a strong password (12+ characters). You can add passkeys and two-factor authentication later in **Settings → Security**.
3. Open your Railway `app` service → **Variables** and copy **`OBP_INSTALL_TOKEN`** (only needed this one time).
4. Paste it into `/setup`, enter your business name, pick a colour, read the operator & safety notice, and click **Create my business phone**.

## Step 3: Connect your Twilio account

The app automatically opens the guided **Setup Wizard**.

1. If you don't have a Twilio account yet, create one at [console.twilio.com](https://console.twilio.com) and complete their verification/billing steps.
2. On the Twilio Console dashboard under **Account Info**, copy your **Account SID** (starts with `AC`) and **Auth Token**.
3. Paste them into Step 1 of the Setup Wizard and click **Verify & continue**.
   - Your credentials are encrypted immediately using your server's `OBP_CREDENTIALS_KEY` and are never shown again in the browser.
   - Trial accounts work for testing with verified personal numbers only; upgrade in Twilio Console when you are ready to message customers.

## Step 4: Pick an existing phone number

1. Step 2 lists the phone numbers already on your Twilio account, showing whether each supports **Texts**, **Pictures**, and **Calls**.
2. If you don't have a number yet, follow the link to **Twilio Phone Numbers** to get one, then click **Refresh number list**. This app never buys, transfers, or deletes phone numbers for you.

## Step 5: Choose your features

- **Text messaging (SMS & MMS):** Shared team texting inbox.
- **Outbound business calling:** Call customers using your business number.
- **Incoming calls:** Choose whether to leave your current setup untouched, keep an existing outside receptionist, or ring your team's open browser tabs.
- Messaging-only setups do not create any voice keys or calling apps.

## Step 6: Review & approve changes

1. Step 4 shows the exact webhook updates and any new Twilio API keys/apps that will be created.
2. If your phone number already points to another service (like a receptionist, SIP trunk, or Studio Flow), we stop and ask you to confirm explicitly.
3. Click **Approve & apply**. Your previous routing is saved first so you can undo app-applied changes later in **Settings → Phone connection**.

## Step 7: Complete any provider requirements & verify

1. Some countries require business registration before carriers deliver texts reliably (for example, **A2P 10DLC** or **toll-free verification** in the United States). Complete those steps directly inside Twilio Console.
2. Step 5 opens **Connection diagnostics**: click **Run live check** to check Twilio authentication and configuration, run **Check webhook security ($0)**, and optionally send one approved test text to your own phone (standard Twilio charges apply). A configuration check does not confirm carrier delivery.

## Step 8: Enter your inbox & invite your team

1. Click **Enter my inbox** to start reading and replying to messages.
2. Open **Settings → Team** to create expiring, single-use invitation links for your staff and share them privately.

## Pause & resume anytime

Click **Finish later** at any step in the wizard. Your inbox remains safe and usable with live texting turned off until you finish connecting Twilio from the banner at the top of **Messages** or under **Settings → Phone connection**.

## Important: back up your encryption key

Keep a copy of your server's **`OBP_CREDENTIALS_KEY`** somewhere safe (for example, a password manager) **separately from your database backups**. Without it, saved Twilio credentials cannot be unlocked after a restore.

For Docker Compose, plain Node.js, or environment-managed deployments, see [Advanced Installation](INSTALLATION.md) and [Configuration & Security](CONFIGURATION.md).
