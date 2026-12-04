import { config } from '../config.js';
import { all, get, now, run, tx, type SqlValue } from '../db.js';
import { badRequest, conflict, HttpError, notFound } from '../http.js';
import { getAccount, gmailStatus, resolveAccount, type GmailAccountRow } from '../gmail/oauth.js';
import { buildMergeFields, findVariables, htmlToText, mergeVariables, sanitizeHtml, unknownVariables, wrapEmailHtml } from '../mail/html.js';
import { isValidEmail, normalizeEmail } from '../mail/validate.js';
import { randomToken, sha256 } from '../security/crypto.js';
import { getSettings } from '../settings.js';
import {
  cleanFileName, copyStoredFile, deleteCampaignFiles, deleteStoredFile, looksLikePdf, readStoredFile, storeFile, storedFileExists,
} from '../storage.js';
import type { AttachmentRow, CampaignRow, CampaignStatus, Counts, RecipientRow } from './types.js';

export const ACTIVE_RECIPIENT_STATUSES = ['pending', 'sending', 'retry_scheduled'] as const;

// ---------------------------------------------------------------- helpers

export function getCampaign(id: number): CampaignRow {
  const c = get<CampaignRow>('SELECT * FROM campaigns WHERE id = ?', id);
  if (!c) throw notFound('Campaign not found.');
  return c;
}

function requireDraft(c: CampaignRow, what = 'This campaign') {
  if (c.status !== 'draft') {
    throw conflict(`${what} can no longer be edited because sending has started. Start a new campaign (you can copy this one's content) instead.`);
  }
}

function touch(id: number) {
  run('UPDATE campaigns SET updated_at = ? WHERE id = ?', now(), id);
}

export function countsFor(campaignId: number): Counts {
  const rows = all<{ status: string; n: number; unknown: number }>(
    `SELECT status, COUNT(*) AS n, SUM(outcome_unknown) AS unknown FROM recipients
     WHERE campaign_id = ? AND selected = 1 AND status != 'excluded' GROUP BY status`,
    campaignId,
  );
  const c: Counts = { total: 0, pending: 0, sending: 0, submitted: 0, failed: 0, retry_scheduled: 0, cancelled: 0, unknown: 0 };
  for (const r of rows) {
    c.total += r.n;
    if (r.status in c) (c as unknown as Record<string, number>)[r.status] = r.n;
    if (r.status === 'failed') c.unknown += r.unknown ?? 0;
  }
  return c;
}

export function attachmentsFor(campaignId: number): AttachmentRow[] {
  return all<AttachmentRow>('SELECT * FROM attachments WHERE campaign_id = ? ORDER BY kind, id', campaignId);
}

function publicAttachment(a: AttachmentRow) {
  return { id: a.id, kind: a.kind, name: a.original_name, size: a.size, mime: a.mime, purged: Boolean(a.file_purged), createdAt: a.created_at };
}

/** For drafts this is the account that would send right now (chosen or default); afterwards it is locked. */
function senderInfo(c: CampaignRow) {
  const acc = c.status === 'draft' ? resolveAccount(c.sender_account_id) : c.sender_account_id ? getAccount(c.sender_account_id) : undefined;
  return {
    senderAccountId: c.sender_account_id,
    sender: acc ? { id: acc.id, email: acc.email, connected: acc.status === 'connected', isDefault: acc.is_default === 1 } : null,
  };
}

function campaignSummary(c: CampaignRow) {
  const counts = countsFor(c.id);
  const atts = attachmentsFor(c.id);
  return {
    ...senderInfo(c),
    id: c.id,
    name: c.name,
    subject: c.subject,
    ccEmails: c.cc_emails_json ? JSON.parse(c.cc_emails_json) : [],
    status: c.status,
    senderEmail: c.sender_email,
    sourceFileName: c.source_file_name,
    pauseReason: c.pause_reason,
    clonedFrom: c.cloned_from,
    createdAt: c.created_at,
    updatedAt: c.updated_at,
    startedAt: c.started_at,
    completedAt: c.completed_at,
    counts,
    attachmentNames: atts.map((a) => a.original_name),
  };
}

export function campaignDetail(id: number) {
  const c = getCampaign(id);
  return {
    ...campaignSummary(c),
    bodyHtml: c.body_html,
    columnMap: c.column_map_json ? JSON.parse(c.column_map_json) : null,
    importIssues: c.import_issues_json ? JSON.parse(c.import_issues_json) : null,
    attachments: attachmentsFor(id).map(publicAttachment),
    recipientCount: get<{ n: number }>('SELECT COUNT(*) AS n FROM recipients WHERE campaign_id = ?', id)?.n ?? 0,
    fieldNames: fieldNamesFor(id),
  };
}

function fieldNamesFor(campaignId: number): string[] {
  const row = get<{ fields_json: string }>('SELECT fields_json FROM recipients WHERE campaign_id = ? LIMIT 1', campaignId);
  return row ? Object.keys(JSON.parse(row.fields_json) as object) : [];
}

// ---------------------------------------------------------------- list & dashboard

export function listCampaigns(q: { search?: string; from?: number; to?: number; status?: string; limit?: number; offset?: number }) {
  const where: string[] = [];
  const params: SqlValue[] = [];
  if (q.search) {
    where.push('(name LIKE ? OR subject LIKE ? OR sender_email LIKE ?)');
    const like = `%${q.search.replace(/[%_]/g, (m) => `\\${m}`)}%`;
    params.push(like, like, like);
  }
  if (q.from) {
    where.push('created_at >= ?');
    params.push(q.from);
  }
  if (q.to) {
    where.push('created_at <= ?');
    params.push(q.to);
  }
  if (q.status === 'started') {
    where.push("status != 'draft'");
  } else if (q.status) {
    where.push('status = ?');
    params.push(q.status);
  }
  const clause = where.length ? `WHERE ${where.join(' AND ').replace(/LIKE \?/g, "LIKE ? ESCAPE '\\'")}` : '';
  const total = get<{ n: number }>(`SELECT COUNT(*) AS n FROM campaigns ${clause}`, ...params)?.n ?? 0;
  const limit = Math.min(200, Math.max(1, q.limit ?? 50));
  const offset = Math.max(0, q.offset ?? 0);
  const rows = all<CampaignRow>(`SELECT * FROM campaigns ${clause} ORDER BY created_at DESC LIMIT ? OFFSET ?`, ...params, limit, offset);
  return { total, items: rows.map(campaignSummary) };
}

/** Emails counted against a Gmail account's daily limit (each account has its own limit at Google). */
export function sentInLast24h(accountId?: number | null): number {
  const sql = `SELECT COALESCE(SUM(1 + COALESCE(json_array_length(c.cc_emails_json), 0)), 0) AS n
    FROM send_events e JOIN campaigns c ON c.id = e.campaign_id
    WHERE ${accountId ? 'e.account_id = ? AND ' : ''}e.at >= ? AND e.outcome IN ('submitted', 'unknown')`;
  const params = accountId ? [accountId, now() - 24 * 3600_000] : [now() - 24 * 3600_000];
  return get<{ n: number }>(sql, ...params)?.n ?? 0;
}

function quotaFor(acc: GmailAccountRow | undefined) {
  const dailyLimit = getSettings().dailyLimit;
  const usedLast24h = acc ? sentInLast24h(acc.id) : 0;
  return { usedLast24h, dailyLimit, remaining: Math.max(0, dailyLimit - usedLast24h) };
}

export function dashboard() {
  const totals = get<{ campaigns: number }>('SELECT COUNT(*) AS campaigns FROM campaigns') ?? { campaigns: 0 };
  const r = get<{ submitted: number; failed: number; pending: number }>(
    `SELECT
       SUM(CASE WHEN r.status = 'submitted' THEN 1 ELSE 0 END) AS submitted,
       SUM(CASE WHEN r.status = 'failed' THEN 1 ELSE 0 END) AS failed,
       SUM(CASE WHEN r.status IN ('pending', 'sending', 'retry_scheduled') AND c.status IN ('sending', 'paused') THEN 1 ELSE 0 END) AS pending
     FROM recipients r JOIN campaigns c ON c.id = r.campaign_id
     WHERE r.selected = 1 AND r.status != 'excluded'`,
  ) ?? { submitted: 0, failed: 0, pending: 0 };
  const gmail = gmailStatus();
  return {
    totalCampaigns: totals.campaigns,
    totalEmailsSent: (r.submitted ?? 0) + (r.failed ?? 0),
    successfulSubmissions: r.submitted ?? 0,
    failedEmails: r.failed ?? 0,
    pendingEmails: r.pending ?? 0,
    quota: quotaFor(resolveAccount(null)),
    accountQuotas: gmail.accounts.map((a) => ({ accountId: a.id, email: a.email, ...quotaFor(getAccount(a.id)) })),
    gmail,
    recentCampaigns: listCampaigns({ limit: 6 }).items,
    activeCampaigns: all<CampaignRow>("SELECT * FROM campaigns WHERE status IN ('sending', 'paused') ORDER BY started_at").map(campaignSummary),
  };
}

// ---------------------------------------------------------------- create / update / delete

export function createCampaign(input: { name?: unknown; cloneFrom?: unknown; copySubject?: unknown; copyBody?: unknown; copyAttachments?: unknown }) {
  const name = typeof input.name === 'string' ? input.name.trim().slice(0, 150) : '';
  if (!name) throw badRequest('Please enter a campaign name.');
  const t = now();
  let subject = '';
  let body = '';
  let source: CampaignRow | undefined;
  if (input.cloneFrom !== undefined && input.cloneFrom !== null && input.cloneFrom !== '') {
    source = getCampaign(Number(input.cloneFrom));
    if (input.copySubject === true) subject = source.subject;
    if (input.copyBody === true) body = source.body_html;
  }
  const res = run(
    'INSERT INTO campaigns (name, subject, body_html, status, cloned_from, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    name, subject, body, 'draft', source?.id ?? null, t, t,
  );
  const id = Number(res.lastInsertRowid);
  if (source && input.copyAttachments === true) {
    for (const a of attachmentsFor(source.id)) {
      if (a.file_purged || !storedFileExists(source.id, a.stored_name)) continue;
      const stored = copyStoredFile(source.id, a.stored_name, id);
      run(
        'INSERT INTO attachments (campaign_id, kind, original_name, stored_name, size, mime, sha256, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        id, a.kind, a.original_name, stored, a.size, a.mime, a.sha256, t,
      );
    }
  }
  return campaignDetail(id);
}

export function updateCampaign(id: number, input: { name?: unknown; subject?: unknown; bodyHtml?: unknown; ccEmails?: unknown; senderAccountId?: unknown }) {
  const c = getCampaign(id);
  const sets: string[] = [];
  const params: SqlValue[] = [];
  if (input.name !== undefined) {
    if (typeof input.name !== 'string' || !input.name.trim()) throw badRequest('Campaign name cannot be empty.');
    sets.push('name = ?');
    params.push(input.name.trim().slice(0, 150));
  }
  if (input.subject !== undefined || input.bodyHtml !== undefined || input.ccEmails !== undefined || input.senderAccountId !== undefined) requireDraft(c);
  if (input.senderAccountId !== undefined) {
    if (input.senderAccountId === null) {
      sets.push('sender_account_id = NULL');
    } else {
      const acc = getAccount(Number(input.senderAccountId));
      if (!acc) throw badRequest('That Gmail sender account is not connected.');
      sets.push('sender_account_id = ?');
      params.push(acc.id);
    }
  }
  if (input.ccEmails !== undefined) {
    if (!Array.isArray(input.ccEmails)) throw badRequest('CC must be a list of email addresses.');
    const cc = [...new Set(input.ccEmails.map((v) => typeof v === 'string' ? normalizeEmail(v) : '').filter(Boolean))];
    if (cc.length > 10) throw badRequest('You can add a maximum of 10 CC email addresses.');
    const invalid = cc.filter((email) => !isValidEmail(email));
    if (invalid.length) throw badRequest(`Invalid CC email address: ${invalid.join(', ')}`);
    sets.push('cc_emails_json = ?');
    params.push(JSON.stringify(cc));
  }
  if (input.subject !== undefined) {
    if (typeof input.subject !== 'string') throw badRequest('Subject must be text.');
    const subject = input.subject.replace(/[\r\n]+/g, ' ');
    if (subject.length > 900) throw badRequest('Subject is too long (900 characters max).');
    sets.push('subject = ?');
    params.push(subject);
  }
  if (input.bodyHtml !== undefined) {
    if (typeof input.bodyHtml !== 'string') throw badRequest('Email body must be HTML text.');
    if (Buffer.byteLength(input.bodyHtml) > config.limits.maxBodyBytes) throw badRequest('Email body is too large (2 MB max).');
    sets.push('body_html = ?');
    params.push(sanitizeHtml(input.bodyHtml));
  }
  if (sets.length) {
    sets.push('updated_at = ?');
    params.push(now());
    run(`UPDATE campaigns SET ${sets.join(', ')} WHERE id = ?`, ...params, id);
  }
  return campaignDetail(id);
}

export function deleteCampaign(id: number) {
  const c = getCampaign(id);
  if (c.status === 'sending' || c.status === 'paused') throw conflict('Cancel the campaign before deleting it.');
  run('DELETE FROM campaigns WHERE id = ?', id);
  deleteCampaignFiles(id);
}

// ---------------------------------------------------------------- recipients

interface IncomingRecipient {
  rowNumber?: unknown;
  name?: unknown;
  email?: unknown;
  fields?: unknown;
  attachmentRef?: unknown;
  selected?: unknown;
}

export function replaceRecipients(id: number, input: { sourceFileName?: unknown; columnMap?: unknown; importIssues?: unknown; recipients?: unknown }) {
  const c = getCampaign(id);
  requireDraft(c);
  if (!Array.isArray(input.recipients)) throw badRequest('recipients must be a list.');
  if (input.recipients.length > config.limits.maxRecipients) {
    throw badRequest(`This file has more than ${config.limits.maxRecipients} recipients. Split it into smaller campaigns.`);
  }
  const rejected: { rowNumber: number | null; email: string; reason: string }[] = [];
  const seen = new Set<string>();
  const accepted: { rowNumber: number | null; name: string; email: string; norm: string; fields: string; attachmentRef: string | null; selected: number }[] = [];
  for (const raw of input.recipients as IncomingRecipient[]) {
    const rowNumber = Number.isInteger(raw?.rowNumber) ? (raw.rowNumber as number) : null;
    const emailRaw = typeof raw?.email === 'string' ? raw.email : '';
    const norm = normalizeEmail(emailRaw);
    if (!norm) {
      rejected.push({ rowNumber, email: '', reason: 'Blank email' });
      continue;
    }
    if (!isValidEmail(norm)) {
      rejected.push({ rowNumber, email: emailRaw, reason: 'Invalid email format' });
      continue;
    }
    if (seen.has(norm)) {
      rejected.push({ rowNumber, email: emailRaw, reason: 'Duplicate email' });
      continue;
    }
    seen.add(norm);
    const fields: Record<string, string> = {};
    if (raw.fields && typeof raw.fields === 'object') {
      for (const [k, v] of Object.entries(raw.fields as Record<string, unknown>).slice(0, 60)) {
        fields[String(k).slice(0, 100)] = v === null || v === undefined ? '' : String(v).slice(0, 2000);
      }
    }
    accepted.push({
      rowNumber,
      name: typeof raw.name === 'string' ? raw.name.trim().slice(0, 300) : '',
      email: emailRaw.trim().replace(/^mailto:/i, ''),
      norm,
      fields: JSON.stringify(fields),
      attachmentRef: typeof raw.attachmentRef === 'string' && raw.attachmentRef.trim() ? raw.attachmentRef.trim().slice(0, 1000) : null,
      selected: raw.selected === false ? 0 : 1,
    });
  }
  const t = now();
  tx(() => {
    run('DELETE FROM recipients WHERE campaign_id = ?', id);
    const stmtSql = `INSERT INTO recipients (campaign_id, row_number, name, email, email_normalized, fields_json, attachment_ref, selected, status, idempotency_key, updated_at)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`;
    for (const r of accepted) {
      run(stmtSql, id, r.rowNumber, r.name, r.email, r.norm, r.fields, r.attachmentRef, r.selected, randomToken(16), t);
    }
    run(
      'UPDATE campaigns SET source_file_name = ?, column_map_json = ?, import_issues_json = ?, updated_at = ? WHERE id = ?',
      typeof input.sourceFileName === 'string' ? cleanFileName(input.sourceFileName) : null,
      input.columnMap ? JSON.stringify(input.columnMap).slice(0, 10_000) : null,
      input.importIssues ? JSON.stringify(input.importIssues).slice(0, 2_000_000) : null,
      t, id,
    );
  });
  return { accepted: accepted.length, rejected };
}

export function listRecipients(id: number, q: { status?: string; search?: string; limit?: number; offset?: number; selectedOnly?: boolean }) {
  getCampaign(id);
  const where = ['campaign_id = ?'];
  const params: SqlValue[] = [id];
  if (q.status === 'unknown') {
    where.push("status = 'failed' AND outcome_unknown = 1");
  } else if (q.status === 'active') {
    where.push("status IN ('pending', 'sending', 'retry_scheduled')");
  } else if (q.status) {
    where.push('status = ?');
    params.push(q.status);
  }
  if (q.selectedOnly) where.push("selected = 1 AND status != 'excluded'");
  if (q.search) {
    where.push("(name LIKE ? ESCAPE '\\' OR email LIKE ? ESCAPE '\\')");
    const like = `%${q.search.replace(/[%_\\]/g, (m) => `\\${m}`)}%`;
    params.push(like, like);
  }
  const clause = where.join(' AND ');
  const total = get<{ n: number }>(`SELECT COUNT(*) AS n FROM recipients WHERE ${clause}`, ...params)?.n ?? 0;
  const selectedTotal = get<{ n: number }>(`SELECT COUNT(*) AS n FROM recipients WHERE campaign_id = ? AND selected = 1`, id)?.n ?? 0;
  const limit = Math.min(1000, Math.max(1, q.limit ?? 100));
  const offset = Math.max(0, q.offset ?? 0);
  const rows = all<RecipientRow>(`SELECT * FROM recipients WHERE ${clause} ORDER BY id LIMIT ? OFFSET ?`, ...params, limit, offset);
  return {
    total,
    selectedTotal,
    items: rows.map((r) => ({
      id: r.id,
      rowNumber: r.row_number,
      name: r.name,
      email: r.email,
      fields: JSON.parse(r.fields_json) as Record<string, string>,
      attachmentRef: r.attachment_ref,
      selected: r.selected === 1,
      status: r.status,
      attempts: r.attempts,
      nextAttemptAt: r.next_attempt_at,
      gmailMessageId: r.gmail_message_id,
      error: r.error,
      outcomeUnknown: r.outcome_unknown === 1,
      sentAt: r.sent_at,
    })),
  };
}

export function setSelection(id: number, input: { ids?: unknown; all?: unknown; selected?: unknown }) {
  const c = getCampaign(id);
  requireDraft(c, 'Recipient selection');
  const selected = input.selected === false ? 0 : 1;
  if (input.all === true) {
    run('UPDATE recipients SET selected = ?, updated_at = ? WHERE campaign_id = ?', selected, now(), id);
  } else if (Array.isArray(input.ids)) {
    const ids = input.ids.map(Number).filter((n) => Number.isInteger(n));
    tx(() => {
      for (const rid of ids) run('UPDATE recipients SET selected = ?, updated_at = ? WHERE campaign_id = ? AND id = ?', selected, now(), id, rid);
    });
  } else {
    throw badRequest('Provide ids or all.');
  }
  touch(id);
  return { selectedTotal: get<{ n: number }>('SELECT COUNT(*) AS n FROM recipients WHERE campaign_id = ? AND selected = 1', id)?.n ?? 0 };
}

export function deleteRecipient(id: number, rid: number) {
  const c = getCampaign(id);
  requireDraft(c, 'The recipient list');
  const res = run('DELETE FROM recipients WHERE campaign_id = ? AND id = ?', id, rid);
  if (res.changes === 0) throw notFound('Recipient not found.');
  touch(id);
}

export function cancelRecipient(id: number, rid: number) {
  const res = run(
    "UPDATE recipients SET status = 'cancelled', next_attempt_at = NULL, updated_at = ? WHERE campaign_id = ? AND id = ? AND status IN ('pending', 'retry_scheduled')",
    now(), id, rid,
  );
  if (res.changes === 0) throw conflict('Only pending or retry-scheduled recipients can be cancelled.');
  maybeFinalize(id);
}

// ---------------------------------------------------------------- attachments

export function addAttachments(id: number, kind: string, files: { name: string; data: Buffer; type: string }[], replaceId?: number) {
  const c = getCampaign(id);
  requireDraft(c, 'Attachments');
  if (kind !== 'common' && kind !== 'mapped') throw badRequest('Attachment kind must be "common" or "mapped".');
  if (!files.length) throw badRequest('No file received.');
  const existing = attachmentsFor(id);
  if (existing.length + files.length - (replaceId ? 1 : 0) > config.limits.maxAttachmentFiles) {
    throw badRequest(`A campaign can hold at most ${config.limits.maxAttachmentFiles} files.`);
  }
  const problems: string[] = [];
  for (const f of files) {
    const name = cleanFileName(f.name);
    if (!/\.pdf$/i.test(name)) problems.push(`${name}: only PDF files are allowed.`);
    else if (f.data.length === 0) problems.push(`${name}: the file is empty.`);
    else if (!looksLikePdf(f.data)) problems.push(`${name}: the file is not a valid PDF.`);
    else if (f.data.length > config.limits.maxTotalAttachmentBytes) {
      problems.push(`${name}: ${(f.data.length / 1048576).toFixed(1)} MB is larger than the ${(config.limits.maxTotalAttachmentBytes / 1048576).toFixed(0)} MB per-email attachment limit.`);
    }
    const clash = existing.find((a) => a.kind === kind && a.id !== replaceId && a.original_name.toLowerCase() === name.toLowerCase());
    if (clash) problems.push(`${name}: a file with this name is already attached. Use Replace instead.`);
  }
  if (problems.length) throw new HttpError(400, problems.join(' '), 'invalid_files', problems);

  if (kind === 'common') {
    const currentCommon = existing.filter((a) => a.kind === 'common' && a.id !== replaceId).reduce((s, a) => s + a.size, 0);
    const adding = files.reduce((s, f) => s + f.data.length, 0);
    if (currentCommon + adding > config.limits.maxTotalAttachmentBytes) {
      throw badRequest(
        `Total attachments would be ${((currentCommon + adding) / 1048576).toFixed(1)} MB. Each email can carry at most ${(config.limits.maxTotalAttachmentBytes / 1048576).toFixed(0)} MB of attachments (Gmail's 25 MB limit after encoding).`,
      );
    }
  }

  const t = now();
  const created: number[] = [];
  tx(() => {
    if (replaceId) {
      const old = existing.find((a) => a.id === replaceId);
      if (!old) throw notFound('Attachment to replace was not found.');
      run('DELETE FROM attachments WHERE id = ?', old.id);
      deleteStoredFile(id, old.stored_name);
    }
    for (const f of files) {
      const stored = storeFile(id, f.data);
      const res = run(
        'INSERT INTO attachments (campaign_id, kind, original_name, stored_name, size, mime, sha256, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        id, kind, cleanFileName(f.name), stored, f.data.length, 'application/pdf', sha256(f.data), t,
      );
      created.push(Number(res.lastInsertRowid));
    }
  });
  touch(id);
  return attachmentsFor(id).map(publicAttachment);
}

export function removeAttachment(id: number, aid: number) {
  const c = getCampaign(id);
  requireDraft(c, 'Attachments');
  const a = get<AttachmentRow>('SELECT * FROM attachments WHERE id = ? AND campaign_id = ?', aid, id);
  if (!a) throw notFound('Attachment not found.');
  run('DELETE FROM attachments WHERE id = ?', aid);
  deleteStoredFile(id, a.stored_name);
  touch(id);
  return attachmentsFor(id).map(publicAttachment);
}

export function attachmentFile(id: number, aid: number) {
  const a = get<AttachmentRow>('SELECT * FROM attachments WHERE id = ? AND campaign_id = ?', aid, id);
  if (!a) throw notFound('Attachment not found.');
  if (a.file_purged || !storedFileExists(id, a.stored_name)) throw new HttpError(410, 'This file was removed by the retention cleanup; only its name is kept in history.');
  return { meta: a, data: readStoredFile(id, a.stored_name) };
}

// ---------------------------------------------------------------- rendering & preview

/** Splits an Excel attachment cell such as "quote-abc.pdf; terms.pdf" into file names. */
export function parseAttachmentRef(ref: string | null): string[] {
  if (!ref) return [];
  return ref.split(/[;,\n|]+/).map((s) => cleanFileName(s.trim())).filter(Boolean).map((s) => (/\.pdf$/i.test(s) ? s : `${s}.pdf`));
}

export function attachmentsForRecipient(r: RecipientRow, atts: AttachmentRow[]) {
  const common = atts.filter((a) => a.kind === 'common');
  const mappedByName = new Map(atts.filter((a) => a.kind === 'mapped').map((a) => [a.original_name.toLowerCase(), a]));
  const wanted = parseAttachmentRef(r.attachment_ref);
  const mapped: AttachmentRow[] = [];
  const missing: string[] = [];
  for (const w of wanted) {
    const hit = mappedByName.get(w.toLowerCase());
    if (hit) {
      if (!mapped.includes(hit)) mapped.push(hit);
    } else missing.push(w);
  }
  const list = [...common, ...mapped];
  return { list, missing, totalBytes: list.reduce((s, a) => s + a.size, 0) };
}

export function renderForRecipient(c: CampaignRow, r: RecipientRow) {
  const fields = buildMergeFields(r.name, r.email, JSON.parse(r.fields_json) as Record<string, unknown>);
  const bodyHtml = mergeVariables(c.body_html, fields, 'html');
  return {
    subject: mergeVariables(c.subject, fields, 'text').replace(/[\r\n]+/g, ' '),
    bodyHtml,
    html: wrapEmailHtml(bodyHtml),
    text: htmlToText(bodyHtml),
  };
}

export interface PreviewIssue {
  level: 'error' | 'warning';
  code: string;
  message: string;
  recipientIds?: number[];
}

export function previewCampaign(id: number) {
  const c = getCampaign(id);
  const account = resolveAccount(c.sender_account_id);
  const atts = attachmentsFor(id);
  const selected = all<RecipientRow>("SELECT * FROM recipients WHERE campaign_id = ? AND selected = 1 AND status != 'excluded' ORDER BY id", id);
  const fieldNames = fieldNamesFor(id);
  const issues: PreviewIssue[] = [];

  if (!account) issues.push({ level: 'error', code: 'gmail', message: 'Connect a Gmail account before sending.' });
  else if (account.status !== 'connected') issues.push({ level: 'error', code: 'gmail', message: `The sender ${account.email} needs to be reconnected in Settings, or choose another sender in the composer.` });
  if (!c.subject.trim()) issues.push({ level: 'error', code: 'subject', message: 'The email subject is empty.' });
  if (!htmlToText(c.body_html).trim()) issues.push({ level: 'error', code: 'body', message: 'The email body is empty.' });
  if (selected.length === 0) issues.push({ level: 'error', code: 'recipients', message: 'No recipients are selected.' });

  const unknown = [...new Set([...unknownVariables(c.subject, fieldNames), ...unknownVariables(c.body_html, fieldNames)])];
  if (unknown.length) {
    issues.push({
      level: 'error',
      code: 'variables',
      message: `These variables do not match any Excel column: ${unknown.map((v) => `{{${v}}}`).join(', ')}. Fix or remove them so recipients never see raw placeholders.`,
    });
  }

  const missingMap: number[] = [];
  const oversize: number[] = [];
  let maxBytes = 0;
  for (const r of selected) {
    const a = attachmentsForRecipient(r, atts);
    if (a.missing.length) missingMap.push(r.id);
    if (a.totalBytes > config.limits.maxTotalAttachmentBytes) oversize.push(r.id);
    maxBytes = Math.max(maxBytes, a.totalBytes);
  }
  if (missingMap.length) {
    issues.push({
      level: 'error',
      code: 'mapped_missing',
      message: `${missingMap.length} selected recipient(s) reference PDF files in the attachment column that have not been uploaded. Upload them under "Per-recipient files" or deselect those recipients.`,
      recipientIds: missingMap.slice(0, 500),
    });
  }
  if (oversize.length) {
    issues.push({
      level: 'error',
      code: 'oversize',
      message: `${oversize.length} recipient(s) would receive more than ${(config.limits.maxTotalAttachmentBytes / 1048576).toFixed(0)} MB of attachments.`,
      recipientIds: oversize.slice(0, 500),
    });
  }
  const purged = atts.filter((a) => a.file_purged);
  if (purged.length) issues.push({ level: 'error', code: 'purged', message: 'Some attachment files were removed by retention cleanup. Re-upload them.' });

  const settings = getSettings();
  const quota = quotaFor(account);
  const remaining = quota.remaining;
  const recipientDeliveries = selected.length * (1 + (c.cc_emails_json ? (JSON.parse(c.cc_emails_json) as string[]).length : 0));
  if (account && recipientDeliveries > remaining) {
    issues.push({
      level: 'warning',
      code: 'quota',
      message: `${recipientDeliveries} total recipient deliveries (including CC copies) are selected but ${account.email} has only ${remaining} left in its ${settings.dailyLimit}-per-24-hours limit. Sending will continue automatically as the limit frees up.`,
    });
  }
  const vars = [...new Set([...findVariables(c.subject), ...findVariables(c.body_html)])];
  const commonAtts = atts.filter((a) => a.kind === 'common');
  const estimateSec = Math.round((selected.length * settings.sendIntervalMs) / 1000);

  return {
    campaign: campaignDetail(id),
    sender: account ? { id: account.id, email: account.email, name: settings.senderName, status: account.status } : null,
    selectedCount: selected.length,
    variablesUsed: vars,
    attachments: atts.map(publicAttachment),
    commonAttachmentBytes: commonAtts.reduce((s, a) => s + a.size, 0),
    maxAttachmentBytesPerEmail: maxBytes,
    attachmentLimitBytes: config.limits.maxTotalAttachmentBytes,
    estimatedDurationSec: estimateSec,
    quota,
    issues,
    canSend: c.status === 'draft' && !issues.some((i) => i.level === 'error'),
  };
}

export function previewRecipient(id: number, rid: number) {
  const c = getCampaign(id);
  const r = get<RecipientRow>('SELECT * FROM recipients WHERE id = ? AND campaign_id = ?', rid, id);
  if (!r) throw notFound('Recipient not found.');
  const rendered = renderForRecipient(c, r);
  const a = attachmentsForRecipient(r, attachmentsFor(id));
  const account = c.status === 'draft' ? resolveAccount(c.sender_account_id) : c.sender_account_id ? getAccount(c.sender_account_id) : undefined;
  return {
    recipient: { id: r.id, name: r.name, email: r.email, status: r.status },
    from: account ? `${getSettings().senderName} <${account.email}>` : c.sender_email ? `${getSettings().senderName} <${c.sender_email}>` : null,
    to: r.name ? `${r.name} <${r.email}>` : r.email,
    subject: rendered.subject,
    html: rendered.html,
    text: rendered.text,
    attachments: a.list.map(publicAttachment),
    missingAttachments: a.missing,
  };
}

// ---------------------------------------------------------------- sending lifecycle

export function startSending(id: number, input: { confirm?: unknown; expectedCount?: unknown }) {
  if (input.confirm !== true) throw badRequest('Explicit confirmation is required to start sending.');
  const preview = previewCampaign(id);
  const c = getCampaign(id);
  if (c.status !== 'draft') throw conflict('This campaign has already been started.');
  if (!preview.canSend) throw new HttpError(400, 'Fix the problems shown on the preview page before sending.', 'preview_errors', preview.issues);
  if (Number(input.expectedCount) !== preview.selectedCount) {
    throw conflict(`The recipient list changed (now ${preview.selectedCount} selected). Review the preview again before sending.`);
  }
  const account = resolveAccount(c.sender_account_id)!;
  const t = now();
  tx(() => {
    // The status check inside the UPDATE makes double-clicks and concurrent requests harmless.
    // The sender account is locked here, so changing the default later never affects a running campaign.
    const res = run(
      "UPDATE campaigns SET status = 'sending', sender_email = ?, sender_account_id = ?, started_at = ?, updated_at = ?, pause_reason = NULL WHERE id = ? AND status = 'draft'",
      account.email, account.id, t, t, id,
    );
    if (res.changes !== 1) throw conflict('This campaign has already been started.');
    run("UPDATE recipients SET status = 'excluded', updated_at = ? WHERE campaign_id = ? AND selected = 0", t, id);
  });
  return campaignDetail(id);
}

export function pauseCampaign(id: number) {
  const res = run("UPDATE campaigns SET status = 'paused', pause_reason = 'Paused by you.', updated_at = ? WHERE id = ? AND status = 'sending'", now(), id);
  if (res.changes !== 1) throw conflict('Only a campaign that is sending can be paused.');
  return campaignDetail(id);
}

export function resumeCampaign(id: number) {
  const c = getCampaign(id);
  const account = c.sender_account_id ? getAccount(c.sender_account_id) : undefined;
  if (!account) throw conflict(`The sender account ${c.sender_email ?? ''} is no longer connected. Connect it again in Settings (same Gmail address), then resume.`);
  if (account.status !== 'connected') throw conflict(`Reconnect ${account.email} in Settings before resuming.`);
  const res = run("UPDATE campaigns SET status = 'sending', pause_reason = NULL, updated_at = ? WHERE id = ? AND status = 'paused'", now(), id);
  if (res.changes !== 1) throw conflict('Only a paused campaign can be resumed.');
  maybeFinalize(id);
  return campaignDetail(id);
}

export function cancelCampaign(id: number) {
  const c = getCampaign(id);
  if (!['sending', 'paused', 'draft'].includes(c.status)) throw conflict('This campaign is already finished.');
  const t = now();
  tx(() => {
    run("UPDATE campaigns SET status = 'cancelled', pause_reason = NULL, completed_at = ?, updated_at = ? WHERE id = ?", t, t, id);
    run("UPDATE recipients SET status = 'cancelled', next_attempt_at = NULL, updated_at = ? WHERE campaign_id = ? AND status IN ('pending', 'retry_scheduled')", t, id);
  });
  return campaignDetail(id);
}

export function retryFailed(id: number, input: { includeUnknown?: unknown; ids?: unknown }) {
  const c = getCampaign(id);
  if (c.status === 'draft' || c.status === 'cancelled') throw conflict('Only started, uncancelled campaigns can retry failed emails.');
  const includeUnknown = input.includeUnknown === true;
  const t = now();
  let changed = 0;
  tx(() => {
    const ids = Array.isArray(input.ids) ? input.ids.map(Number).filter(Number.isInteger) : null;
    const base = `UPDATE recipients SET status = 'pending', next_attempt_at = NULL, outcome_unknown = 0, error = NULL, updated_at = ?
                  WHERE campaign_id = ? AND status = 'failed' ${includeUnknown ? '' : 'AND outcome_unknown = 0'}`;
    if (ids) {
      for (const rid of ids) changed += Number(run(`${base} AND id = ?`, t, id, rid).changes);
    } else {
      changed = Number(run(base, t, id).changes);
    }
    if (changed > 0) {
      run("UPDATE campaigns SET status = CASE WHEN status = 'paused' THEN 'paused' ELSE 'sending' END, completed_at = NULL, updated_at = ? WHERE id = ?", t, id);
    }
  });
  return { requeued: changed, campaign: campaignDetail(id) };
}

/** Marks a sending campaign complete once nothing is left to send. */
export function maybeFinalize(id: number) {
  const c = get<CampaignRow>('SELECT * FROM campaigns WHERE id = ?', id);
  if (!c || c.status !== 'sending') return;
  const active = get<{ n: number }>(
    "SELECT COUNT(*) AS n FROM recipients WHERE campaign_id = ? AND selected = 1 AND status IN ('pending', 'sending', 'retry_scheduled')",
    id,
  )?.n ?? 0;
  if (active > 0) return;
  const failed = get<{ n: number }>("SELECT COUNT(*) AS n FROM recipients WHERE campaign_id = ? AND status = 'failed'", id)?.n ?? 0;
  const status: CampaignStatus = failed > 0 ? 'completed_with_errors' : 'completed';
  run('UPDATE campaigns SET status = ?, pause_reason = NULL, completed_at = ?, updated_at = ? WHERE id = ? AND status = ?', status, now(), now(), id, 'sending');
}

export function progress(id: number) {
  const c = getCampaign(id);
  const counts = countsFor(id);
  const done = counts.submitted + counts.failed + counts.cancelled;
  const current = get<{ id: number; email: string }>("SELECT id, email FROM recipients WHERE campaign_id = ? AND status = 'sending' LIMIT 1", id);
  const nextRetry = get<{ t: number | null }>("SELECT MIN(next_attempt_at) AS t FROM recipients WHERE campaign_id = ? AND status = 'retry_scheduled'", id)?.t ?? null;
  return {
    id: c.id,
    name: c.name,
    subject: c.subject,
    ccEmails: c.cc_emails_json ? JSON.parse(c.cc_emails_json) : [],
    status: c.status,
    pauseReason: c.pause_reason,
    senderEmail: c.sender_email,
    startedAt: c.started_at,
    completedAt: c.completed_at,
    counts,
    percent: counts.total ? Math.round((done / counts.total) * 1000) / 10 : 0,
    currentRecipient: current ?? null,
    nextRetryAt: nextRetry,
    quota: quotaFor(c.sender_account_id ? getAccount(c.sender_account_id) : undefined),
  };
}

// ---------------------------------------------------------------- report

const STATUS_LABEL: Record<string, string> = {
  pending: 'Pending',
  sending: 'Sending',
  submitted: 'Submitted to Gmail',
  failed: 'Failed',
  retry_scheduled: 'Retry scheduled',
  cancelled: 'Cancelled',
  excluded: 'Not selected',
};

export function reportRows(id: number) {
  const c = getCampaign(id);
  const atts = attachmentsFor(id);
  const rows = all<RecipientRow>("SELECT * FROM recipients WHERE campaign_id = ? AND selected = 1 AND status != 'excluded' ORDER BY id", id);
  return {
    campaign: campaignSummary(c),
    rows: rows.map((r, i) => ({
      serial: i + 1,
      name: r.name,
      email: r.email,
      subject: renderForRecipient(c, r).subject,
      status: STATUS_LABEL[r.status] ?? r.status,
      statusCode: r.status,
      gmailMessageId: r.gmail_message_id ?? '',
      error: r.error ?? '',
      sentAt: r.sent_at,
      attachments: attachmentsForRecipient(r, atts).list.map((a) => a.original_name).join('; '),
    })),
  };
}
