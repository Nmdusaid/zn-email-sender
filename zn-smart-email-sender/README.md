# ZN Synergies · Smart Email Sender

A self-hosted web app that sends **one separate email per recipient** through **your Gmail accounts** (connect one or several and choose the sender per campaign), using the official Gmail API and Google OAuth 2.0.

Upload an Excel/CSV list → write your own email in a rich-text editor → attach PDFs (optional) → preview → confirm → watch progress → download an Excel report. Reusable for any number of campaigns, within Gmail's sending limits.

- No CC, no BCC: 100 recipients = 100 individual Gmail messages.
- Your Gmail password is never requested. Only the `gmail.send` permission is used (plus `openid email` to show which account is connected).
- OAuth secrets, access tokens and refresh tokens stay on the server. The refresh token is encrypted at rest (AES-256-GCM).

---

## Contents

1. [Features](#1-features)
2. [Architecture](#2-architecture)
3. [Requirements](#3-requirements)
4. [Google Cloud Console setup](#4-google-cloud-console-setup)
5. [Install and run locally](#5-install-and-run-locally)
6. [Deploy to production](#6-deploy-to-production)
7. [Using the app](#7-using-the-app)
8. [Sending engine, limits and duplicate prevention](#8-sending-engine-limits-and-duplicate-prevention)
9. [Security](#9-security)
10. [Testing](#10-testing)
11. [Troubleshooting](#11-troubleshooting)
12. [Project structure](#12-project-structure)

---

## 1. Features

| Area | What you get |
| --- | --- |
| Dashboard | Total campaigns, emails sent, successful submissions, failed, pending, 24-hour quota meter, Gmail status, recent and active campaigns, quick New Campaign button |
| Gmail | Connect **multiple Gmail / Google Workspace sender accounts**, mark one as default, pick the sender per campaign. OAuth 2.0 with PKCE, account identification, verify, reconnect, disconnect (revokes at Google), automatic token refresh, revoked/expired token detection, separate daily limit per account |
| Recipients | Drag-and-drop or browse `.xlsx/.xls/.csv`, read in the browser with SheetJS, any column order, automatic detection of email/name/PDF columns, manual mapping, multiple sheets, validation, duplicate/blank/invalid detection, counts, select/deselect, remove, replace with a new file, invalid-records Excel report |
| Composer | From (connected Gmail), To (selected recipients), subject, rich-text body: bold, italic, underline, strikethrough, headings, quotes, bullet and numbered lists, alignment, links, clear formatting, undo/redo, paste from Word/Google Docs (cleaned), paste as plain text, HTML source view, “Erase everything”, autosave, optional `{{Column Name}}` variables. No templates, greetings or names are ever inserted for you. |
| Attachments | Optional. Multiple PDFs for everyone; upload, replace, remove, preview, download, sizes and total-size meter. Advanced: a different PDF per recipient via an Excel column. PDF content and Gmail size limits are validated. |
| Preview & Send | Sender, subject, full body, recipient count and list, attachments and total size, per-recipient rendered preview (desktop/phone width), issue checks that block sending, remove recipient/attachment, explicit confirmation (checkbox + type SEND) |
| Sending | Server-side background queue, one message per recipient, controlled pace, daily limit, exponential backoff, safe retries, pause/resume/cancel, per-recipient cancel, idempotency |
| Progress | Live progress bar and counters, current state, per-recipient status (Pending, Sending, Submitted, Failed, Retry scheduled, Cancelled) with Gmail message IDs and errors |
| History & Reports | Search, date and status filters, open any campaign, per-recipient statuses, Excel report download, start a new campaign from a previous one (you choose what to copy) |
| Settings | Gmail connection, sender display name, sending pace, daily limit, attachment retention, database backups, light/dark theme |

“Submitted” means Gmail accepted the message and returned a message ID. The app never labels a message as “delivered”: Gmail's API does not report inbox delivery. Bounces arrive in your Gmail inbox as usual.

## 2. Architecture

```
Browser (React + TypeScript + Vite + Tailwind + Lucide + SheetJS)
   │  same-origin HTTPS, HttpOnly session cookie + CSRF header
   ▼
Express 5 API (Node.js 22, TypeScript)
   ├─ Auth: single admin account, scrypt password hash, DB-backed sessions
   ├─ Google OAuth 2.0 (PKCE) ──► accounts.google.com / oauth2.googleapis.com
   ├─ Send queue ──► Gmail API users.messages.send (media upload, RFC 822)
   ├─ SQLite (built into Node 22: node:sqlite) for campaigns, recipients, settings, sessions
   └─ data/ folder: database, uploaded PDFs, automatic backups
```

In production the Express server also serves the built frontend, so the whole app is one process on one port.

## 3. Requirements

- **Node.js 22.13 or newer** (uses the built-in `node:sqlite` module; no database server needed).
- A Google account (free Gmail or Google Workspace) and access to [Google Cloud Console](https://console.cloud.google.com/).
- For production: a server or platform that can run Node.js with a persistent disk, and an HTTPS domain.

## 4. Google Cloud Console setup

You do this once. It takes about 10 minutes.

### 4.1 Create a project

1. Open <https://console.cloud.google.com/> and sign in.
2. Top bar → project picker → **New project** → name it e.g. `ZN Smart Email Sender` → **Create**, then select it.

### 4.2 Enable the Gmail API

1. **APIs & Services → Library**.
2. Search **Gmail API** → open it → **Enable**.

### 4.3 Configure the OAuth consent screen

In newer consoles this is under **Google Auth Platform** (Branding / Audience / Data access); in older ones it is **APIs & Services → OAuth consent screen**.

1. **User type / Audience**
   - Google Workspace account sending from your own domain: choose **Internal**. No Google verification is needed.
   - Free Gmail (`@gmail.com`): choose **External**.
2. **App information**: app name `ZN Synergies Smart Email Sender`, your support email, developer contact email. Save.
3. **Scopes / Data access** → **Add or remove scopes** and add:
   - `openid`
   - `.../auth/userinfo.email`
   - `https://www.googleapis.com/auth/gmail.send`
4. **Test users** (External only): add every Gmail address that will send campaigns.

> **Important for External apps in “Testing” status:** Google expires refresh tokens after **7 days**, so you would have to reconnect Gmail weekly. To avoid this, click **Publish app** (move to “In production”). Because `gmail.send` is a *sensitive* scope, Google shows an “unverified app” warning until you complete verification; as the owner you can click **Advanced → Go to … (unsafe)** to continue. For a single company account this is normal. If you want to remove the warning, submit the app for verification (privacy policy URL and a short demo video are required). Workspace **Internal** apps have none of these limitations.

### 4.4 Create OAuth credentials

1. **APIs & Services → Credentials → Create credentials → OAuth client ID**.
2. Application type: **Web application**. Name: `ZN Smart Email Sender`.
3. **Authorized JavaScript origins**:
   - Local: `http://localhost:5173`
   - Production: `https://mail.your-domain.com`
4. **Authorized redirect URIs** (must match `GOOGLE_REDIRECT_URI` exactly, including `http`/`https` and no trailing slash):
   - Local: `http://localhost:5173/api/gmail/callback`
   - Production: `https://mail.your-domain.com/api/gmail/callback`
5. **Create**, then copy the **Client ID** and **Client secret** into your `.env`.

The Settings page of the app shows the exact redirect URI it is using, with a copy button.

## 5. Install and run locally

```bash
# 1. Install dependencies (root, server and client workspaces)
npm install

# 2. Create your configuration
cp .env.example .env              # Windows: copy .env.example .env
npm run generate-secrets          # paste both lines into .env
npm run hash-password -- "choose-a-strong-password"   # paste ADMIN_PASSWORD_HASH into .env
# then fill in GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET from step 4.4
# for local development set NODE_ENV=development and keep APP_BASE_URL=http://localhost:5173

# 3. Check the setup (finds typos and mismatched URLs, prints what to paste into Google Cloud)
npm run doctor

# 4. Start API (port 4000) and web app (port 5173) together
npm run dev
```

`npm run doctor` never prints your secrets. Fix every ❌ it shows before starting; most first-time problems (wrong redirect URI, missing secret, wrong port) are caught here.

Open <http://localhost:5173>, sign in with `ADMIN_USERNAME` and your password, then **Settings → Connect Gmail**.

The Vite dev server proxies `/api/*` (including the OAuth callback) to the API on port 4000, so the redirect URI is `http://localhost:5173/api/gmail/callback`.

### Production build on your own machine

```bash
npm run build      # builds client/dist and server/dist
npm start          # serves API + frontend on PORT (default 4000)
```

When serving the built app directly on port 4000, set `APP_BASE_URL=http://localhost:4000` and `GOOGLE_REDIRECT_URI=http://localhost:4000/api/gmail/callback` (and add that URI in Google Cloud Console).

## 6. Deploy to production

Any host that runs Node.js 22 with a **persistent disk** works (a VPS, Render, Railway, Fly.io, a company server). The `data/` directory holds the database, PDFs and backups and must survive restarts and deploys.

### Option A: Docker (recommended)

```bash
docker build -t zn-email-sender .
docker run -d --name zn-email-sender --restart unless-stopped \
  -p 4000:4000 --env-file .env -v zn_data:/data zn-email-sender
```

Put HTTPS in front with a reverse proxy, e.g. **Caddy** (`/etc/caddy/Caddyfile`):

```
mail.your-domain.com {
  reverse_proxy 127.0.0.1:4000
}
```

or **Nginx**:

```nginx
server {
  server_name mail.your-domain.com;
  client_max_body_size 80m;               # PDF uploads
  location / {
    proxy_pass http://127.0.0.1:4000;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
  }
  # listen 443 ssl; ssl_certificate ... (e.g. via certbot --nginx)
}
```

### Option B: plain Node.js with PM2 or systemd

```bash
npm ci && npm run build
NODE_ENV=production pm2 start server/dist/index.js --name zn-email-sender --cwd server
```

### Production `.env` checklist

```
NODE_ENV=production
APP_BASE_URL=https://mail.your-domain.com
GOOGLE_REDIRECT_URI=https://mail.your-domain.com/api/gmail/callback
TRUST_PROXY=true            # behind Caddy/Nginx/a platform load balancer
DATA_DIR=/data              # or another persistent path
```

Also: add the production origin and redirect URI to the Google OAuth client (step 4.4), keep the `.env` file readable only by the app user, and copy `data/backups/` off the server regularly (e.g. nightly rsync to another machine or cloud storage).

Run **one instance only**: the sending queue and rate limiter are in-process.

## 7. Using the app

1. **Open the website** and sign in.
2. **Connect Gmail** (Dashboard or Settings) if it is not connected. Google's consent screen opens; approve “Send email on your behalf”. The app shows the account only after Google confirms the authorization. Add more sender addresses any time with *Add another Gmail account*.
3. **New Campaign** → name it → start from scratch (default) or reuse parts of a previous campaign (subject, body and attachments are each unticked by default).
4. **Upload Excel**: drag and drop or browse. The file is read in your browser.
5. **Review recipients**: check the detected Email / Name / PDF columns and change them if needed. Invalid, duplicate and blank rows are shown and excluded; download them as an Excel report. Untick or remove anyone you don't want. **Save recipients**.
6. **Choose the sender** in the composer's **From** dropdown (or keep the default), then **write or paste your email**. Use variables like `{{Company Name}}` only if you want them; they must match a column header.
7. **Enter the subject.**
8. **Attachments**: add, replace or remove PDFs, or send without any.
9. **Preview**: step through individual recipients exactly as they will receive the email. Fix anything flagged in red.
10. **Select recipients**: remove anyone from the preview list if needed.
11. **Confirm sending**: tick the review box and type `SEND`.
12. **Emails are sent individually** by the server through the Gmail API.
13. **View progress**: pause, resume, cancel pending, retry failed.
14. **Download the Excel report** with columns: Serial Number, Recipient Name, Recipient Email, Email Subject, Sending Status, Gmail Message ID, Error Message, Sending Date, Attachment Names.

### Excel format

Any layout works as long as one column contains email addresses, for example:

| Company Name | Email | Quote File (optional) |
| --- | --- | --- |
| ABC Logistics | abc@gmail.com | abc-quote.pdf |
| XYZ Exports | xyz@gmail.com | |

- The first non-empty row is treated as the header row.
- Cells like `Name <name@x.com>` or `mailto:name@x.com` are cleaned automatically.
- A cell with two addresses is flagged invalid (never sent silently).
- **Per-recipient PDFs:** put the file name in a column (several names can be separated with `;`), choose that column as “Per-recipient PDF column”, then upload those PDFs under *Attachments → Per-recipient PDFs*. Matching is by file name, case-insensitive. Sending is blocked until every referenced file is uploaded or those recipients are deselected.

### Multiple sender accounts

- **Add an account:** Settings → *Add another Gmail account*. Google shows its account chooser; pick (or sign in to) the address you want. Repeat for as many addresses as you need.
- **Default sender:** the first account you connect is the default. Change it with *Make default*. New campaigns use the default sender.
- **Per campaign:** in the Email Composer, the **From** dropdown lets you choose any connected account. Preview & Send shows the chosen sender, and it is locked once sending starts (changing the default later never affects running campaigns).
- **Reconnect** renews an account without creating a duplicate (Google pre-selects that address). **Disconnect** revokes and removes just that account; draft campaigns that used it switch to the default sender.
- **Limits are per account:** each Gmail account has its own daily allowance at Google, so the app counts the daily limit separately for every account. If one account reaches its limit, campaigns on other accounts keep sending.
- For an External OAuth app in *Testing* status, add **every** sender address as a Test user (section 4.3), or publish the app.

## 8. Sending engine, limits and duplicate prevention

- **Individual messages.** Each recipient gets its own RFC 822 message with a single `To:` header, submitted with `users.messages.send`. The MIME builder never writes `Cc` or `Bcc`.
- **Pace.** One message at a time, with the delay from Settings (default 2 s ≈ 1,800/hour).
- **Daily limit.** Counted per Gmail account over a rolling 24 hours (default 450 per account, hard cap 2,000). Google's own limits are about **500/day for free Gmail** and **2,000/day for Google Workspace** (lower for new or trial accounts). When the limit is reached the campaign waits and continues automatically. If Gmail itself reports its limit, sending waits at least an hour (or Gmail's `Retry-After`).
- **Retries.** Temporary errors (HTTP 429 rate limit, 5xx, network failures before the request was sent) are retried with exponential backoff and jitter, up to `SEND_MAX_ATTEMPTS`. Permanent errors (e.g. invalid address) fail immediately with Gmail's error message.
- **Authorization problems** (revoked or expired token) pause the campaign; recipients stay pending. Reconnect Gmail and press **Resume**.
- **Duplicate prevention / idempotency:**
  - Duplicate addresses in a campaign are rejected (unique constraint on the normalized address).
  - “Start sending” only works once per campaign (atomic `draft → sending` change); double clicks and repeated requests are refused. The client must also send the exact selected-recipient count it reviewed.
  - Each recipient is *claimed* with an atomic status change before the Gmail call, so it can never be picked up twice.
  - Recipients already **Submitted** are never retried.
  - If the server stops or the connection drops **while** a message is being submitted, the outcome is unknown. Such messages are marked *Failed · outcome unknown* and are **never retried automatically**; you choose whether to retry them after checking Gmail's Sent folder.
  - Every attempt for a recipient reuses the same `Message-ID` header.
  - Gmail's API has no server-side idempotency key, so these controls are what makes retries safe; that is also why unknown outcomes are left to you.
- **Attachments.** Total attachments per email default to 18 MB before encoding (≈ 24 MB encoded, under Gmail's 25 MB limit). Only real PDFs are accepted (checked by content, not just the extension).

## 9. Security

- Dashboard protected by a single admin login (scrypt hash, constant-time comparison, 10 attempts per 15 min per IP).
- Sessions: random 256-bit token in an HttpOnly, SameSite=Lax cookie (Secure over HTTPS), stored hashed in the database, sliding activity, configurable lifetime.
- CSRF: every state-changing request needs the per-session CSRF token header and a matching `Origin`.
- OAuth: `state` bound to the signed-in session, PKCE (S256), minimal scopes, ID-token issuer/audience/expiry checks, refresh token encrypted with AES-256-GCM, access tokens kept in server memory only and never sent to the browser.
- Input validation on every endpoint; HTML bodies sanitized server-side with an allowlist (scripts, event handlers, `javascript:` links and unsafe CSS removed); previews render in a sandboxed iframe with scripts disabled.
- Uploads: size-limited while streaming, PDF signature check, random server-side file names (no path traversal), `0600` permissions, retention cleanup.
- Security headers (CSP, frame and content-type protections, HSTS in production), API rate limiting, JSON logs with tokens and secrets redacted.
- Daily SQLite backups via `VACUUM INTO` (count configurable) plus a “Back up now” button.

## 10. Testing

```bash
npm run doctor       # configuration check
npm test             # server: unit tests + full end-to-end API test
npm run typecheck    # TypeScript checks for server and client
```

The end-to-end test starts the real API against a **mock Google server** (`server/test/mock-google.ts`) that implements the OAuth and Gmail endpoints, then runs through: sign-in and CSRF, OAuth with PKCE and account identification, forged-state rejection, adding a second sender account and sending from it (token, From header and per-account quota), reconnect without duplicates, default switching, per-account disconnect, database upgrade from the single-account version, recipient import with invalid/blank/duplicate rows, PDF validation/upload/replace/remove, per-recipient PDF mapping, subject/body editing and sanitization, unknown-variable detection, per-recipient preview, explicit confirmation, individual sending (exactly one message per recipient, single `To:`, no CC/BCC, correct attachments and merged variables), temporary-error retry, permanent failure, pause/resume, double-send prevention, manual retry without duplicates, crash recovery with unknown outcomes, history search/date filter, cloning, revoked-token handling, and disconnect.

### Final acceptance checklist with your real Gmail account

Use a small list of addresses you control first.

| # | Test | How |
| --- | --- | --- |
| 1 | Gmail OAuth connection | Settings → Connect Gmail → approve → “Gmail connected” |
| 2 | Account identification | Correct address shown on Dashboard, Settings and Composer “From” |
| 3 | Excel upload | Upload `.xlsx`, `.xls` and `.csv` files |
| 4 | Column mapping | Use a file with columns in an unusual order; change the mapping manually |
| 5 | Invalid email detection | Include `abc@`, `a b@x.com`; they appear under Invalid |
| 6 | Duplicate detection | Repeat an address with different capitalization |
| 7 | Email editing | Format text, lists, links; erase everything; paste from Word |
| 8 | Subject editing | Change the subject; preview reflects it |
| 9 | PDF upload | Upload two PDFs |
| 10 | PDF removal | Remove one |
| 11 | PDF replacement | Replace one with another file |
| 12 | Individual sending | Send to one address; check the Sent folder |
| 13 | Multiple recipients | Send to 3–5 of your addresses; each shows only itself in `To` |
| 14 | Pause and resume | Use a 10 s delay in Settings; pause mid-campaign, then resume |
| 15 | Failed message handling | Include `no-such-user-zn-test@gmail.com` (bounces arrive in the inbox, Gmail still accepts it) or temporarily revoke access at myaccount.google.com/permissions to see the pause + reconnect flow |
| 16 | Duplicate prevention | Double-click Send; retry failed; no one gets two emails |
| 17 | Campaign history | Search and filter by date |
| 18 | Excel report export | Download and open the report |
| 19 | Dark and light themes | Toggle in the sidebar or Settings |
| 20 | Mobile responsiveness | Open on a phone or narrow the browser window |

## 11. Troubleshooting

| Problem | Fix |
| --- | --- |
| `redirect_uri_mismatch` | The URI in Google Cloud must equal `GOOGLE_REDIRECT_URI` exactly (scheme, host, port, path). |
| “Access blocked: app has not completed verification” | External app in Testing: add your address as a Test user, or publish the app (section 4.3). |
| Gmail needs reconnecting every 7 days | External app still in Testing status; publish it. |
| “Google did not issue a refresh token” | Remove the app at <https://myaccount.google.com/permissions> and connect again. |
| “Security check failed” after a deploy | Refresh the page (new CSRF token) and sign in again. |
| Server exits with configuration problems | Run `npm run doctor`; it lists each problem and the fix. |
| Changing `TOKEN_ENCRYPTION_KEY` | Stored Gmail credentials can no longer be decrypted: reconnect Gmail. |
| Sending says “daily limit reached” | Wait for the rolling window, or raise the limit in Settings if your account allows it. |
| `node:sqlite` errors | Use Node.js 22.13 or newer. |

## 12. Project structure

```
.env.example            configuration template (placeholders only)
Dockerfile              production image (API + frontend)
scripts/                dev runner, secret generator
server/
  src/
    index.ts            startup, queue, maintenance
    app.ts              Express routes
    config.ts           environment configuration and validation
    db.ts               SQLite schema and migrations
    security/           sessions, CSRF, password hashing, encryption
    gmail/oauth.ts      OAuth 2.0 + PKCE, token storage and refresh, revoke
    gmail/client.ts     Gmail API send + error classification
    mail/               MIME builder, HTML sanitizer, variables, validation
    campaigns/          campaign service and the background send queue
    maintenance.ts      backups and attachment retention
  test/                 unit + end-to-end tests, mock Google server
client/
  src/
    pages/              Dashboard, New Campaign, Recipients, Composer, Attachments,
                        Preview & Send, Progress, History, Reports, Settings, Login
    components/         layout, rich-text editor, email preview, UI kit
    lib/                API client, router, Excel import/export (SheetJS), types
```


### Campaign CC recipients

The composer supports up to 10 campaign-wide CC email addresses. Enter multiple addresses separated by commas, spaces, semicolons, or new lines. Each selected recipient still receives a separate individual email; all configured CC addresses are copied on each message. CC recipients are visible to the To recipient and to other CC recipients.
