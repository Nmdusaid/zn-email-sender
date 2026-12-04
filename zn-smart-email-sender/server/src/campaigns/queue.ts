import { config } from '../config.js';
import { all, get, now, run } from '../db.js';
import { sendRawMessage, type SendResult } from '../gmail/client.js';
import { getAccount, type GmailAccountRow } from '../gmail/oauth.js';
import { log } from '../logger.js';
import { buildMime } from '../mail/mime.js';
import { getSettings } from '../settings.js';
import { readStoredFile } from '../storage.js';
import { attachmentsFor, attachmentsForRecipient, maybeFinalize, renderForRecipient } from './service.js';
import type { AttachmentRow, CampaignRow, RecipientRow } from './types.js';

/**
 * Single background worker that sends one message at a time, oldest campaign first.
 * Each recipient is "claimed" with an atomic status change before the Gmail call, so a
 * recipient can never be picked up twice, and a crash mid-call is never retried blindly.
 */
export class SendQueue {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private stopped = true;
  /** Per Gmail account: when Gmail itself reported its sending limit, wait until this time. */
  private quotaBlockedUntil = new Map<number, number>();
  private fileCache = new Map<number, Buffer>();
  private fileCacheBytes = 0;
  /** Lets tests replace the Gmail call. */
  constructor(private send: (raw: Buffer, accountId: number) => Promise<SendResult> = sendRawMessage) {}

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this.recoverInterrupted();
    this.schedule(500);
    log.info('Send queue started');
  }

  stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Wake the worker early (e.g. right after a campaign starts or resumes). */
  poke() {
    if (this.stopped || this.running) return;
    this.schedule(50);
  }

  private schedule(ms: number) {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.tick(), ms);
    this.timer.unref?.();
  }

  /** Recipients left in "sending" after a crash or restart: Gmail may or may not have accepted them. */
  recoverInterrupted() {
    const t = now();
    const res = run(
      `UPDATE recipients SET status = 'failed', outcome_unknown = 1, updated_at = ?,
         error = 'The server stopped while this email was being submitted, so the result is unknown. Check the Gmail Sent folder before retrying.'
       WHERE status = 'sending'`,
      t,
    );
    if (res.changes) log.warn('Marked interrupted sends as outcome-unknown', { count: Number(res.changes) });
    for (const c of all<{ id: number }>("SELECT id FROM campaigns WHERE status = 'sending'")) maybeFinalize(c.id);
  }

  private nextRecipientIn(campaignId: number): RecipientRow | undefined {
    return get<RecipientRow>(
      `SELECT * FROM recipients
       WHERE campaign_id = ? AND selected = 1 AND status IN ('pending', 'retry_scheduled')
         AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
       ORDER BY status = 'retry_scheduled', id LIMIT 1`,
      campaignId, now(),
    );
  }

  private nextWakeup(): number {
    const t = get<{ t: number | null }>(
      `SELECT MIN(r.next_attempt_at) AS t FROM recipients r JOIN campaigns c ON c.id = r.campaign_id
       WHERE c.status = 'sending' AND r.status = 'retry_scheduled'`,
    )?.t;
    return t ? Math.max(200, t - now()) : 3000;
  }

  private setWaitingReason(campaignId: number, reason: string | null) {
    run("UPDATE campaigns SET pause_reason = ? WHERE id = ? AND status = 'sending'", reason, campaignId);
  }

  async tick() {
    if (this.running || this.stopped) return;
    this.running = true;
    let delay = 3000;
    try {
      delay = await this.processOne();
    } catch (err) {
      log.error('Send queue error', { err: err as Error });
      delay = 5000;
    } finally {
      this.running = false;
      this.schedule(delay);
    }
  }

  /** Processes at most one recipient. Returns the delay before the next tick. */
  async processOne(): Promise<number> {
    for (const c of all<{ id: number }>("SELECT id FROM campaigns WHERE status = 'sending'")) maybeFinalize(c.id);

    const settings = getSettings();
    const t = now();
    let wait = Number.POSITIVE_INFINITY;
    let picked: { c: CampaignRow; r: RecipientRow; account: GmailAccountRow } | null = null;

    // Oldest campaign first. Each campaign sends from its own Gmail account with that account's own daily limit,
    // so one account reaching its limit never holds up campaigns on another account.
    for (const c of all<CampaignRow>("SELECT * FROM campaigns WHERE status = 'sending' ORDER BY started_at, id")) {
      const account = c.sender_account_id ? getAccount(c.sender_account_id) : undefined;
      if (!account || account.status !== 'connected') {
        run("UPDATE campaigns SET status = 'paused', pause_reason = ?, updated_at = ? WHERE id = ? AND status = 'sending'",
          `The sender ${c.sender_email ?? 'account'} is not connected. Reconnect it in Settings, then press Resume.`, t, c.id);
        continue;
      }
      const blockedUntil = this.quotaBlockedUntil.get(account.id) ?? 0;
      if (blockedUntil > t) {
        wait = Math.min(wait, blockedUntil - t);
        continue;
      }
      const used = get<{ n: number; oldest: number | null }>(
        "SELECT COUNT(*) AS n, MIN(at) AS oldest FROM send_events WHERE account_id = ? AND at >= ? AND outcome IN ('submitted', 'unknown')",
        account.id, t - 24 * 3600_000,
      ) ?? { n: 0, oldest: null };
      const r = this.nextRecipientIn(c.id);
      if (!r) continue;
      if (used.n >= settings.dailyLimit) {
        const freeAt = (used.oldest ?? t) + 24 * 3600_000 + 1000;
        this.setWaitingReason(c.id, `${account.email} reached its daily limit of ${settings.dailyLimit} emails. Sending resumes automatically at ${new Date(freeAt).toISOString()}.`);
        wait = Math.min(wait, freeAt - t);
        continue;
      }
      picked = { c, r, account };
      break;
    }
    if (!picked) return Math.max(200, Math.min(60_000, wait, this.nextWakeup()));

    const { c, r, account } = picked;
    // Atomic claim: only one worker iteration can move this recipient into "sending".
    const claim = run(
      "UPDATE recipients SET status = 'sending', attempts = attempts + 1, updated_at = ? WHERE id = ? AND status IN ('pending', 'retry_scheduled')",
      t, r.id,
    );
    if (claim.changes !== 1) return 50;
    if (c.pause_reason) run('UPDATE campaigns SET pause_reason = NULL WHERE id = ? AND status = ?', c.id, 'sending');

    const attempt = r.attempts + 1;
    let result: SendResult;
    try {
      const raw = this.buildMessage(c, r, account.email, settings.senderName);
      result = await this.send(raw, account.id);
    } catch (err) {
      result = { ok: false, kind: 'permanent', message: `Could not build the email: ${(err as Error).message}` };
    }
    this.record(c, r, account, attempt, result);
    maybeFinalize(c.id);
    return settings.sendIntervalMs;
  }

  private loadAttachment(a: AttachmentRow): Buffer {
    const cached = this.fileCache.get(a.id);
    if (cached) return cached;
    const data = readStoredFile(a.campaign_id, a.stored_name);
    if (this.fileCacheBytes + data.length > 64 * 1024 * 1024) {
      this.fileCache.clear();
      this.fileCacheBytes = 0;
    }
    this.fileCache.set(a.id, data);
    this.fileCacheBytes += data.length;
    return data;
  }

  buildMessage(c: CampaignRow, r: RecipientRow, senderEmail: string, senderName: string): Buffer {
    const rendered = renderForRecipient(c, r);
    const atts = attachmentsForRecipient(r, attachmentsFor(c.id));
    if (atts.missing.length) throw new Error(`Attachment file(s) not uploaded: ${atts.missing.join(', ')}`);
    const domain = senderEmail.split('@')[1] ?? 'zn-synergies.local';
    return buildMime({
      from: { email: senderEmail, name: senderName },
      to: { email: r.email, name: r.name || undefined },
      cc: c.cc_emails_json ? JSON.parse(c.cc_emails_json) as string[] : [],
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      // Same Message-ID on every attempt for this recipient, so even an unexpected duplicate is recognisable.
      messageId: `zn.${c.id}.${r.idempotency_key}@${domain}`,
      headers: { 'X-ZN-Campaign': String(c.id) },
      attachments: atts.list.map((a) => ({ filename: a.original_name, contentType: a.mime, content: this.loadAttachment(a) })),
    });
  }

  private record(c: CampaignRow, r: RecipientRow, account: GmailAccountRow, attempt: number, result: SendResult) {
    const t = now();
    if (result.ok) {
      run(
        "UPDATE recipients SET status = 'submitted', gmail_message_id = ?, gmail_thread_id = ?, error = NULL, outcome_unknown = 0, sent_at = ?, next_attempt_at = NULL, updated_at = ? WHERE id = ?",
        result.id, result.threadId, t, t, r.id,
      );
      run("INSERT INTO send_events (campaign_id, recipient_id, account_id, at, outcome, http_status, detail) VALUES (?, ?, ?, ?, 'submitted', 200, ?)", c.id, r.id, account.id, t, result.id);
      return;
    }
    run('INSERT INTO send_events (campaign_id, recipient_id, account_id, at, outcome, http_status, detail) VALUES (?, ?, ?, ?, ?, ?, ?)',
      c.id, r.id, account.id, t, result.kind, result.status ?? null, result.message.slice(0, 500));
    log.warn('Gmail send failed', { campaignId: c.id, recipientId: r.id, kind: result.kind, status: result.status, message: result.message });

    switch (result.kind) {
      case 'transient': {
        if (attempt >= config.sending.maxAttempts) {
          run("UPDATE recipients SET status = 'failed', error = ?, next_attempt_at = NULL, updated_at = ? WHERE id = ?",
            `Failed after ${attempt} attempts: ${result.message}`, t, r.id);
        } else {
          const backoff = config.sending.backoffBaseMs * 2 ** (attempt - 1);
          const jitter = Math.floor(Math.random() * Math.min(5000, backoff / 2));
          const wait = Math.max(backoff + jitter, result.retryAfterMs ?? 0);
          run("UPDATE recipients SET status = 'retry_scheduled', error = ?, next_attempt_at = ?, updated_at = ? WHERE id = ?",
            `Attempt ${attempt} failed (${result.message}). Retrying automatically.`, t + wait, t, r.id);
        }
        return;
      }
      case 'quota': {
        // Not the recipient's fault: give the attempt back and hold all sending until Gmail allows more.
        const wait = Math.max(result.retryAfterMs ?? 0, 60 * 60_000);
        this.quotaBlockedUntil.set(account.id, t + wait);
        run("UPDATE recipients SET status = 'retry_scheduled', attempts = MAX(0, attempts - 1), error = ?, next_attempt_at = ?, updated_at = ? WHERE id = ?",
          `Gmail sending limit reached: ${result.message}`, t + wait, t, r.id);
        run("UPDATE campaigns SET pause_reason = ? WHERE sender_account_id = ? AND status = 'sending'",
          `Gmail reported that ${account.email} reached its sending limit. Sending resumes automatically after ${new Date(t + wait).toISOString()}.`, account.id);
        return;
      }
      case 'auth': {
        run("UPDATE recipients SET status = 'pending', attempts = MAX(0, attempts - 1), error = NULL, updated_at = ? WHERE id = ?", t, r.id);
        run("UPDATE campaigns SET status = 'paused', pause_reason = ?, updated_at = ? WHERE sender_account_id = ? AND status = 'sending'",
          `Gmail authorization problem: ${result.message} Reconnect ${account.email} in Settings, then press Resume.`, t, account.id);
        return;
      }
      case 'unknown': {
        run("UPDATE recipients SET status = 'failed', outcome_unknown = 1, error = ?, next_attempt_at = NULL, updated_at = ? WHERE id = ?", result.message, t, r.id);
        return;
      }
      default: {
        run("UPDATE recipients SET status = 'failed', error = ?, next_attempt_at = NULL, updated_at = ? WHERE id = ?", result.message, t, r.id);
      }
    }
  }
}

export const sendQueue = new SendQueue();
