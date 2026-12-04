/**
 * End-to-end API test: sign-in, Gmail OAuth (against a mock Google), recipients, attachments,
 * composing, preview, individual sending, retries, pause/resume, duplicate prevention and reports.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { startMockGoogle, type MockGoogle } from './mock-google.js';

const CLIENT_ID = 'test-client.apps.googleusercontent.com';
const SENDER = 'sales@znsynergies.example';
let base = '';
let mock: MockGoogle;
let dataDir = '';
let closeServer: () => Promise<void>;
let cookie = '';
let csrf = '';
let mod: {
  queue: typeof import('../src/campaigns/queue.js');
  db: typeof import('../src/db.js');
};

const PDF = (label: string) => Buffer.from(`%PDF-1.4\n% ${label}\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n`);

async function api(method: string, url: string, body?: unknown, extra: RequestInit = {}) {
  const headers: Record<string, string> = { cookie, 'x-csrf-token': csrf, origin: base };
  let payload: BodyInit | undefined;
  if (body instanceof FormData) payload = body;
  else if (body !== undefined) {
    headers['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(`${base}${url}`, { method, headers, body: payload, redirect: 'manual', ...extra });
  const setCookie = res.headers.get('set-cookie');
  if (setCookie) cookie = setCookie.split(';')[0];
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, json, headers: res.headers };
}

async function waitFor(fn: () => Promise<boolean>, timeoutMs = 20_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('Timed out waiting for condition');
}

before(async () => {
  mock = await startMockGoogle({ clientId: CLIENT_ID, email: SENDER });
  dataDir = mkdtempSync(path.join(os.tmpdir(), 'zn-e2e-'));
  Object.assign(process.env, {
    ENV_FILE: '/nonexistent/.env',
    NODE_ENV: 'test',
    DATA_DIR: dataDir,
    SESSION_SECRET: 'x'.repeat(48),
    TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
    ADMIN_USERNAME: 'admin',
    GOOGLE_CLIENT_ID: CLIENT_ID,
    GOOGLE_CLIENT_SECRET: 'GOCSPX-test-secret',
    GOOGLE_AUTH_ENDPOINT: `${mock.url}/auth`,
    GOOGLE_TOKEN_ENDPOINT: `${mock.url}/token`,
    GOOGLE_REVOKE_ENDPOINT: `${mock.url}/revoke`,
    GMAIL_API_BASE: mock.url,
    SEND_BACKOFF_BASE_MS: '100',
    SEND_MAX_ATTEMPTS: '3',
    BACKUP_INTERVAL_HOURS: '0',
  });
  process.env.ADMIN_PASSWORD_HASH = 'placeholder';
  const { hashPassword } = await import('../src/security/crypto.js');
  const { config: cfg } = await import('../src/config.js');
  (cfg.admin as { passwordHash: string }).passwordHash = hashPassword('correct horse battery');
  const { createApp } = await import('../src/app.js');
  const db = await import('../src/db.js');
  const queue = await import('../src/campaigns/queue.js');
  mod = { db, queue };
  db.openDb();
  const app = createApp();
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.APP_BASE_URL = base;
  const { config } = await import('../src/config.js');
  (config as { appBaseUrl: string }).appBaseUrl = base;
  (config.google as { redirectUri: string }).redirectUri = `${base}/api/gmail/callback`;
  queue.sendQueue.start();
  closeServer = () => new Promise((r) => server.close(() => r()));
});

after(async () => {
  mod?.queue.sendQueue.stop();
  await closeServer?.();
  mod?.db.closeDb();
  await mock?.close();
  rmSync(dataDir, { recursive: true, force: true });
});

describe('ZN Smart Email Sender API', () => {
  let campaignId = 0;

  it('rejects unauthenticated access and bad passwords', async () => {
    assert.equal((await api('GET', '/api/dashboard')).status, 401);
    assert.equal((await api('POST', '/api/auth/login', { username: 'admin', password: 'wrong' })).status, 401);
  });

  it('signs in and enforces CSRF on state-changing requests', async () => {
    const r = await api('POST', '/api/auth/login', { username: 'admin', password: 'correct horse battery' });
    assert.equal(r.status, 200);
    csrf = r.json.csrfToken;
    const saved = csrf;
    csrf = 'bogus';
    assert.equal((await api('POST', '/api/campaigns', { name: 'x' })).status, 403);
    csrf = saved;
    assert.equal((await api('GET', '/api/auth/me')).json.username, 'admin');
  });

  it('does not report Gmail as connected before OAuth', async () => {
    const s = await api('GET', '/api/gmail/status');
    assert.equal(s.json.connected, false);
    assert.equal(s.json.email, null);
  });

  it('connects Gmail through OAuth with PKCE and identifies the account', async () => {
    const start = await api('POST', '/api/gmail/connect');
    assert.equal(start.status, 200);
    const authUrl = new URL(start.json.url);
    assert.equal(authUrl.searchParams.get('scope'), `openid email https://www.googleapis.com/auth/gmail.send`);
    assert.equal(authUrl.searchParams.get('access_type'), 'offline');
    assert.ok(authUrl.searchParams.get('code_challenge'));
    const consent = await fetch(authUrl, { redirect: 'manual' });
    const callback = consent.headers.get('location')!;
    assert.ok(callback.startsWith(`${base}/api/gmail/callback`));
    const done = await api('GET', callback.replace(base, ''));
    assert.equal(done.status, 302);
    assert.match(done.headers.get('location')!, /gmail=connected/);
    const s = await api('GET', '/api/gmail/status');
    assert.equal(s.json.connected, true);
    assert.equal(s.json.email, SENDER);
    assert.deepEqual(s.json.scopes.includes('https://www.googleapis.com/auth/gmail.send'), true);
    const v = await api('POST', '/api/gmail/verify');
    assert.equal(v.json.ok, true);
  });

  it('rejects a forged OAuth callback state', async () => {
    const r = await api('GET', '/api/gmail/callback?code=abc&state=forged');
    assert.match(r.headers.get('location')!, /gmail=error/);
    assert.equal((await api('GET', '/api/gmail/status')).json.connected, true);
  });

  it('creates a campaign and stores recipients, rejecting invalid, blank and duplicate emails', async () => {
    const c = await api('POST', '/api/campaigns', { name: 'Price Quotation' });
    assert.equal(c.status, 201);
    campaignId = c.json.id;
    const recipients = [
      { rowNumber: 2, name: 'ABC Logistics', email: 'abc@gmail.com', fields: { 'Company Name': 'ABC Logistics', Email: 'abc@gmail.com', File: 'abc.pdf' }, attachmentRef: 'abc.pdf' },
      { rowNumber: 3, name: 'XYZ Exports', email: 'XYZ@gmail.com', fields: { 'Company Name': 'XYZ Exports', Email: 'XYZ@gmail.com', File: '' } },
      { rowNumber: 4, name: 'PQR Traders', email: 'pqr@gmail.com', fields: { 'Company Name': 'PQR Traders', Email: 'pqr@gmail.com', File: '' } },
      { rowNumber: 5, name: 'Bounce Co', email: 'reject@bad.example', fields: { 'Company Name': 'Bounce Co', Email: 'reject@bad.example', File: '' } },
      { rowNumber: 6, name: 'Flaky Ltd', email: 'flaky@gmail.com', fields: { 'Company Name': 'Flaky Ltd', Email: 'flaky@gmail.com', File: '' } },
      { rowNumber: 7, name: 'Dup', email: 'xyz@GMAIL.com', fields: {} },
      { rowNumber: 8, name: 'Bad', email: 'not-an-email', fields: {} },
      { rowNumber: 9, name: 'Blank', email: '', fields: {} },
      { rowNumber: 10, name: 'Unselected', email: 'skip@gmail.com', fields: { 'Company Name': 'Skip', Email: 'skip@gmail.com', File: '' } },
    ];
    const r = await api('PUT', `/api/campaigns/${campaignId}/recipients`, { sourceFileName: 'list.xlsx', recipients });
    assert.equal(r.status, 200);
    assert.equal(r.json.accepted, 6);
    assert.deepEqual(r.json.rejected.map((x: { reason: string }) => x.reason).sort(), ['Blank email', 'Duplicate email', 'Invalid email format']);
    const list = await api('GET', `/api/campaigns/${campaignId}/recipients?limit=100`);
    const skip = list.json.items.find((x: { email: string }) => x.email === 'skip@gmail.com');
    await api('POST', `/api/campaigns/${campaignId}/recipients/selection`, { ids: [skip.id], selected: false });
    const after = await api('GET', `/api/campaigns/${campaignId}/recipients?limit=100`);
    assert.equal(after.json.selectedTotal, 5);
  });

  it('validates, uploads, replaces and removes PDF attachments', async () => {
    const bad = new FormData();
    bad.append('kind', 'common');
    bad.append('files', new Blob([Buffer.from('hello')]), 'notes.txt');
    assert.equal((await api('POST', `/api/campaigns/${campaignId}/attachments`, bad)).status, 400);

    const fake = new FormData();
    fake.append('kind', 'common');
    fake.append('files', new Blob([Buffer.from('not really a pdf')]), 'fake.pdf');
    assert.equal((await api('POST', `/api/campaigns/${campaignId}/attachments`, fake)).status, 400);

    const fd = new FormData();
    fd.append('kind', 'common');
    fd.append('files', new Blob([PDF('brochure v1')]), 'Brochure.pdf');
    fd.append('files', new Blob([PDF('old terms')]), 'Old Terms.pdf');
    const up = await api('POST', `/api/campaigns/${campaignId}/attachments`, fd);
    assert.equal(up.status, 200);
    assert.equal(up.json.attachments.length, 2);

    const brochure = up.json.attachments.find((a: { name: string }) => a.name === 'Brochure.pdf');
    const rep = new FormData();
    rep.append('files', new Blob([PDF('brochure v2 updated')]), 'Brochure.pdf');
    const replaced = await api('POST', `/api/campaigns/${campaignId}/attachments/${brochure.id}/replace`, rep);
    assert.equal(replaced.status, 200);
    const newBrochure = replaced.json.attachments.find((a: { name: string }) => a.name === 'Brochure.pdf');
    assert.notEqual(newBrochure.id, brochure.id);
    const file = await fetch(`${base}/api/campaigns/${campaignId}/attachments/${newBrochure.id}/file`, { headers: { cookie } });
    assert.match(Buffer.from(await file.arrayBuffer()).toString(), /brochure v2 updated/);

    const old = replaced.json.attachments.find((a: { name: string }) => a.name === 'Old Terms.pdf');
    const removed = await api('DELETE', `/api/campaigns/${campaignId}/attachments/${old.id}`);
    assert.deepEqual(removed.json.attachments.map((a: { name: string }) => a.name), ['Brochure.pdf']);
  });

  it('blocks sending when a mapped per-recipient PDF is missing, then accepts it once uploaded', async () => {
    await api('PATCH', `/api/campaigns/${campaignId}`, { subject: 'Quotation for {{Company Name}}', bodyHtml: '<p>Dear team,</p><p>Please find our <b>quotation</b>.</p>' });
    let p = await api('GET', `/api/campaigns/${campaignId}/preview`);
    assert.ok(p.json.issues.some((i: { code: string }) => i.code === 'mapped_missing'));
    assert.equal(p.json.canSend, false);
    const fd = new FormData();
    fd.append('kind', 'mapped');
    fd.append('files', new Blob([PDF('abc specific')]), 'abc.pdf');
    assert.equal((await api('POST', `/api/campaigns/${campaignId}/attachments`, fd)).status, 200);
    p = await api('GET', `/api/campaigns/${campaignId}/preview`);
    assert.equal(p.json.issues.filter((i: { level: string }) => i.level === 'error').length, 0);
  });

  it('edits subject and body freely, sanitizes HTML and flags unknown variables', async () => {
    const r = await api('PATCH', `/api/campaigns/${campaignId}`, {
      subject: 'Quote {{Unknown Column}}',
      bodyHtml: '<p onclick="x()">Hi<script>alert(1)</script> <a href="javascript:alert(1)">bad</a> <a href="https://znsynergies.com">site</a></p>',
    });
    assert.equal(r.status, 200);
    assert.doesNotMatch(r.json.bodyHtml, /script|onclick|javascript/);
    assert.match(r.json.bodyHtml, /href="https:\/\/znsynergies.com"/);
    let p = await api('GET', `/api/campaigns/${campaignId}/preview`);
    assert.ok(p.json.issues.some((i: { code: string }) => i.code === 'variables'));
    await api('PATCH', `/api/campaigns/${campaignId}`, { subject: '' , bodyHtml: '' });
    p = await api('GET', `/api/campaigns/${campaignId}/preview`);
    assert.ok(p.json.issues.some((i: { code: string }) => i.code === 'subject'));
    assert.ok(p.json.issues.some((i: { code: string }) => i.code === 'body'));
    const final = await api('PATCH', `/api/campaigns/${campaignId}`, {
      subject: 'Price Quotation – {{Company Name}}',
      bodyHtml: '<p>Dear {{Company Name}},</p><ul><li>Item <b>one</b></li></ul><p><a href="https://znsynergies.com">Our site</a></p>',
    });
    assert.equal(final.status, 200);
  });

  it('previews an individual recipient with variables merged', async () => {
    const list = await api('GET', `/api/campaigns/${campaignId}/recipients?limit=100`);
    const abc = list.json.items.find((x: { email: string }) => x.email === 'abc@gmail.com');
    const p = await api('GET', `/api/campaigns/${campaignId}/preview/${abc.id}`);
    assert.equal(p.json.subject, 'Price Quotation – ABC Logistics');
    assert.match(p.json.html, /Dear ABC Logistics/);
    assert.deepEqual(p.json.attachments.map((a: { name: string }) => a.name).sort(), ['Brochure.pdf', 'abc.pdf']);
  });

  it('requires explicit confirmation and the exact recipient count', async () => {
    assert.equal((await api('POST', `/api/campaigns/${campaignId}/send`, {})).status, 400);
    assert.equal((await api('POST', `/api/campaigns/${campaignId}/send`, { confirm: true, expectedCount: 99 })).status, 409);
  });

  it('sends one individual Gmail message per recipient, retries temporary errors and records failures', async () => {
    await api('PUT', '/api/settings', { sendIntervalMs: 500 });
    mock.rejectEmails.add('reject@bad.example');
    mock.failNext.push({ status: 503, message: 'Backend Error' }); // first send attempt fails temporarily
    const s = await api('POST', `/api/campaigns/${campaignId}/send`, { confirm: true, expectedCount: 5 });
    assert.equal(s.status, 200);
    assert.equal(s.json.status, 'sending');
    // Double-click / repeated request must not start a second run.
    assert.equal((await api('POST', `/api/campaigns/${campaignId}/send`, { confirm: true, expectedCount: 5 })).status, 409);
    // Content is locked once sending starts.
    assert.equal((await api('PATCH', `/api/campaigns/${campaignId}`, { subject: 'changed' })).status, 409);

    // Pause after the first submission, confirm nothing more goes out, then resume.
    await waitFor(async () => (await api('GET', `/api/campaigns/${campaignId}/progress`)).json.counts.submitted >= 1);
    assert.equal((await api('POST', `/api/campaigns/${campaignId}/pause`)).json.status, 'paused');
    await new Promise((r) => setTimeout(r, 1200));
    const pausedCount = mock.sent.length;
    await new Promise((r) => setTimeout(r, 1200));
    assert.equal(mock.sent.length, pausedCount, 'no messages sent while paused');
    assert.equal((await api('POST', `/api/campaigns/${campaignId}/resume`)).json.status, 'sending');

    await waitFor(async () => {
      const p = await api('GET', `/api/campaigns/${campaignId}/progress`);
      return ['completed', 'completed_with_errors'].includes(p.json.status);
    }, 30_000);
    const p = await api('GET', `/api/campaigns/${campaignId}/progress`);
    assert.equal(p.json.status, 'completed_with_errors');
    assert.equal(p.json.counts.submitted, 4);
    assert.equal(p.json.counts.failed, 1);
    assert.equal(p.json.percent, 100);

    // Exactly one message per recipient, each addressed only to that recipient.
    const tos = mock.sent.map((m) => /^To: (.*)$/m.exec(m.raw)![1]);
    assert.equal(mock.sent.length, 4);
    assert.equal(new Set(tos).size, 4);
    for (const m of mock.sent) {
      assert.doesNotMatch(m.raw, /^(Cc|Bcc):/im);
      assert.equal((m.raw.match(/^To: /gm) ?? []).length, 1);
      assert.match(m.raw, /^From: "ZN Synergies" <sales@znsynergies.example>$/m);
    }
    assert.ok(!tos.some((t) => t.includes('skip@gmail.com')), 'unselected recipient not sent');
    const abcMsg = mock.sent.find((m) => m.raw.includes('abc@gmail.com'))!;
    assert.match(abcMsg.raw, /filename="abc.pdf"/);
    assert.match(abcMsg.raw, /filename="Brochure.pdf"/);
    const pqrMsg = mock.sent.find((m) => m.raw.includes('pqr@gmail.com'))!;
    assert.doesNotMatch(pqrMsg.raw, /abc.pdf/);
    const htmlPart = /Content-Type: text\/html; charset="UTF-8"\r\nContent-Transfer-Encoding: base64\r\n\r\n([A-Za-z0-9+/=\r\n]+)/.exec(pqrMsg.raw)![1];
    assert.match(Buffer.from(htmlPart.replace(/\r\n/g, ''), 'base64').toString('utf8'), /Dear PQR Traders/);
  });

  it('records Gmail message IDs, errors and produces the report rows', async () => {
    const r = await api('GET', `/api/campaigns/${campaignId}/report`);
    assert.equal(r.json.rows.length, 5);
    const failed = r.json.rows.find((x: { email: string }) => x.email === 'reject@bad.example');
    assert.equal(failed.statusCode, 'failed');
    assert.match(failed.error, /Invalid To header/);
    for (const row of r.json.rows.filter((x: { statusCode: string }) => x.statusCode === 'submitted')) {
      assert.ok(mock.sent.some((m) => m.id === row.gmailMessageId));
      assert.ok(row.sentAt);
    }
    assert.equal(r.json.rows[0].serial, 1);
    assert.match(r.json.rows[0].subject, /Price Quotation – /);
  });

  it('retries failed messages on request without duplicating successful ones', async () => {
    mock.rejectEmails.clear();
    const before = mock.sent.length;
    const r = await api('POST', `/api/campaigns/${campaignId}/retry-failed`, {});
    assert.equal(r.json.requeued, 1);
    await waitFor(async () => (await api('GET', `/api/campaigns/${campaignId}/progress`)).json.status === 'completed');
    assert.equal(mock.sent.length, before + 1);
    const tos = mock.sent.map((m) => /^To: (.*)$/m.exec(m.raw)![1]);
    assert.equal(new Set(tos).size, tos.length, 'no recipient received two messages');
  });

  it('never auto-retries a send whose outcome is unknown after a crash', async () => {
    const c = await api('POST', '/api/campaigns', { name: 'Crash test' });
    await api('PUT', `/api/campaigns/${c.json.id}/recipients`, { recipients: [{ name: 'A', email: 'a1@gmail.com', fields: {} }] });
    mod.db.run("UPDATE campaigns SET status = 'sending', started_at = ?, sender_email = ?, sender_account_id = (SELECT id FROM gmail_accounts WHERE is_default = 1) WHERE id = ?", Date.now(), SENDER, c.json.id);
    mod.db.run("UPDATE recipients SET status = 'sending' WHERE campaign_id = ?", c.json.id);
    mod.queue.sendQueue.recoverInterrupted();
    const list = await api('GET', `/api/campaigns/${c.json.id}/recipients`);
    assert.equal(list.json.items[0].status, 'failed');
    assert.equal(list.json.items[0].outcomeUnknown, true);
    assert.equal((await api('POST', `/api/campaigns/${c.json.id}/retry-failed`, {})).json.requeued, 0);
    assert.equal((await api('POST', `/api/campaigns/${c.json.id}/retry-failed`, { includeUnknown: true })).json.requeued, 1);
    await waitFor(async () => (await api('GET', `/api/campaigns/${c.json.id}/progress`)).json.status === 'completed');
  });

  it('lists history with search and date filters and clones content only when asked', async () => {
    const all = await api('GET', '/api/campaigns');
    assert.equal(all.json.total, 2);
    const s = await api('GET', '/api/campaigns?search=Price');
    assert.equal(s.json.total, 1);
    const future = await api('GET', `/api/campaigns?from=${Date.now() + 86_400_000}`);
    assert.equal(future.json.total, 0);
    const blank = await api('POST', '/api/campaigns', { name: 'Fresh', cloneFrom: campaignId });
    assert.equal(blank.json.subject, '');
    assert.equal(blank.json.bodyHtml, '');
    assert.equal(blank.json.attachments.length, 0);
    const copy = await api('POST', '/api/campaigns', { name: 'Copy', cloneFrom: campaignId, copySubject: true, copyBody: true, copyAttachments: true });
    assert.match(copy.json.subject, /Price Quotation/);
    assert.equal(copy.json.attachments.length, 2);
    assert.equal(copy.json.recipientCount, 0);
  });

  it('connects a second Gmail sender account and sends a campaign from it', async () => {
    const SECOND = 'accounts@zn-second.example';
    mock.email = SECOND;
    const start = await api('POST', '/api/gmail/connect');
    const consent = await fetch(start.json.url, { redirect: 'manual' });
    const done = await api('GET', consent.headers.get('location')!.replace(base, ''));
    assert.match(done.headers.get('location')!, /gmail=connected.*added=1/);
    mock.email = SENDER;
    let st = await api('GET', '/api/gmail/status');
    assert.equal(st.json.accounts.length, 2);
    assert.equal(st.json.email, SENDER, 'first account stays the default');
    const second = st.json.accounts.find((a: { email: string }) => a.email === SECOND);
    assert.equal(second.isDefault, false);

    // Reconnecting the same address renews it instead of adding a duplicate.
    mock.email = SECOND;
    const again = await api('POST', '/api/gmail/connect', { loginHint: SECOND });
    assert.equal(new URL(again.json.url).searchParams.get('login_hint'), SECOND);
    const c2 = await fetch(again.json.url, { redirect: 'manual' });
    const d2 = await api('GET', c2.headers.get('location')!.replace(base, ''));
    assert.match(d2.headers.get('location')!, /added=0/);
    mock.email = SENDER;
    assert.equal((await api('GET', '/api/gmail/status')).json.accounts.length, 2);

    const c = await api('POST', '/api/campaigns', { name: 'From second account' });
    assert.equal(c.json.sender.email, SENDER, 'new campaigns use the default sender');
    const upd = await api('PATCH', `/api/campaigns/${c.json.id}`, { senderAccountId: second.id, subject: 'Hello {{Name}}', bodyHtml: '<p>Hi</p>' });
    assert.equal(upd.json.sender.email, SECOND);
    await api('PUT', `/api/campaigns/${c.json.id}/recipients`, { recipients: [{ name: 'Second Test', email: 'second-test@gmail.com', fields: {} }] });
    const p = await api('GET', `/api/campaigns/${c.json.id}/preview`);
    assert.equal(p.json.sender.email, SECOND);
    assert.equal(p.json.canSend, true);
    const before = mock.sent.length;
    await api('POST', `/api/campaigns/${c.json.id}/send`, { confirm: true, expectedCount: 1 });
    // Changing the default after starting must not change this campaign's sender.
    await api('POST', `/api/gmail/accounts/${second.id}/default`);
    await waitFor(async () => (await api('GET', `/api/campaigns/${c.json.id}/progress`)).json.status === 'completed');
    const msg = mock.sent[before];
    assert.equal(msg.account, SECOND, 'submitted with the second account token');
    assert.match(msg.raw, /^From: "ZN Synergies" <accounts@zn-second.example>$/m);
    assert.equal((await api('GET', `/api/campaigns/${c.json.id}/progress`)).json.senderEmail, SECOND);
    assert.equal((await api('GET', `/api/campaigns/${c.json.id}/progress`)).json.quota.usedLast24h, 1, 'quota counted per account');

    st = await api('GET', '/api/gmail/status');
    assert.equal(st.json.email, SECOND);
    const v = await api('POST', `/api/gmail/accounts/${second.id}/verify`);
    assert.equal(v.json.ok, true);
    const first = st.json.accounts.find((a: { email: string }) => a.email === SENDER);
    await api('POST', `/api/gmail/accounts/${first.id}/default`);
    assert.equal((await api('GET', '/api/gmail/status')).json.email, SENDER);
  });

  it('shows dashboard totals and handles revoked authorization by pausing', async () => {
    const d = await api('GET', '/api/dashboard');
    assert.equal(d.json.successfulSubmissions, 7);
    assert.equal(d.json.gmail.connected, true);

    const c = await api('POST', '/api/campaigns', { name: 'Revoked test' });
    await api('PATCH', `/api/campaigns/${c.json.id}`, { subject: 'Hi', bodyHtml: '<p>Hello</p>' });
    await api('PUT', `/api/campaigns/${c.json.id}/recipients`, { recipients: [{ name: 'B', email: 'b1@gmail.com', fields: {} }] });
    mock.revoked = true; // user removed access in their Google account
    const { clearAccessTokenCache } = await import('../src/gmail/oauth.js');
    clearAccessTokenCache();
    await api('POST', `/api/campaigns/${c.json.id}/send`, { confirm: true, expectedCount: 1 });
    await waitFor(async () => (await api('GET', `/api/campaigns/${c.json.id}/progress`)).json.status === 'paused');
    const st = await api('GET', '/api/gmail/status');
    assert.equal(st.json.connected, false);
    assert.equal(st.json.status, 'needs_reconnect');
    const list = await api('GET', `/api/campaigns/${c.json.id}/recipients`);
    assert.equal(list.json.items[0].status, 'pending');
  });

  it('disconnects Gmail accounts one at a time', async () => {
    let st = (await api('GET', '/api/gmail/status')).json;
    const second = st.accounts.find((a: { email: string }) => a.email !== SENDER);
    let r = await api('POST', `/api/gmail/accounts/${second.id}/disconnect`);
    assert.equal(r.json.accounts.length, 1);
    const first = r.json.accounts[0];
    r = await api('POST', `/api/gmail/accounts/${first.id}/disconnect`);
    assert.equal(r.json.connected, false);
    assert.equal(r.json.status, 'not_connected');
    assert.equal(r.json.accounts.length, 0);
  });
});
