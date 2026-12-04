import { config } from '../config.js';
import { GmailAuthError, getAccessToken } from './oauth.js';

export type SendResult =
  | { ok: true; id: string; threadId: string; labelIds: string[] }
  | {
      ok: false;
      /**
       * transient: Gmail definitely did not accept the message; safe to retry automatically.
       * permanent: Gmail rejected the message (bad address etc.); do not retry.
       * quota: sending limit reached; pause the campaign.
       * auth: authorization problem; pause and reconnect.
       * unknown: connection dropped after the message may have been sent; never retried automatically.
       */
      kind: 'transient' | 'permanent' | 'quota' | 'auth' | 'unknown';
      status?: number;
      message: string;
      retryAfterMs?: number;
    };

const CONNECT_ERRORS = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT', 'ECONNRESET_BEFORE_SEND', 'ENETUNREACH', 'EHOSTUNREACH', 'CERT_HAS_EXPIRED', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE']);

function errorCode(err: unknown): string | undefined {
  const e = err as { code?: string; cause?: { code?: string } };
  return e?.cause?.code ?? e?.code;
}

function parseRetryAfter(header: string | null, message: string): number | undefined {
  if (header) {
    const secs = Number(header);
    if (Number.isFinite(secs)) return secs * 1000;
    const date = Date.parse(header);
    if (Number.isFinite(date)) return Math.max(0, date - Date.now());
  }
  const m = /Retry after ([0-9T:.\-+Z]+)/i.exec(message);
  if (m) {
    const date = Date.parse(m[1]);
    if (Number.isFinite(date)) return Math.max(0, date - Date.now());
  }
  return undefined;
}

async function post(raw: Buffer, token: string): Promise<Response> {
  return fetch(`${config.google.gmailApiBase}/upload/gmail/v1/users/me/messages/send?uploadType=media`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'message/rfc822' },
    body: new Uint8Array(raw),
    signal: AbortSignal.timeout(120_000),
  });
}

/** Submits one RFC 822 message through the Gmail API (users.messages.send, media upload, up to 35 MB). */
export async function sendRawMessage(raw: Buffer, accountId: number): Promise<SendResult> {
  let token: string;
  try {
    token = await getAccessToken(accountId);
  } catch (err) {
    if (err instanceof GmailAuthError) {
      return { ok: false, kind: err.needsReconnect ? 'auth' : 'transient', message: err.message };
    }
    throw err;
  }

  let resp: Response;
  try {
    resp = await post(raw, token);
    if (resp.status === 401) {
      // Access token expired early or was revoked: refresh once and try again. Gmail did not accept the first call.
      await resp.body?.cancel();
      try {
        token = await getAccessToken(accountId, true);
      } catch (err) {
        if (err instanceof GmailAuthError) return { ok: false, kind: err.needsReconnect ? 'auth' : 'transient', status: 401, message: err.message };
        throw err;
      }
      resp = await post(raw, token);
    }
  } catch (err) {
    const code = errorCode(err);
    if (code && CONNECT_ERRORS.has(code)) {
      return { ok: false, kind: 'transient', message: `Could not connect to Gmail (${code}).` };
    }
    return {
      ok: false,
      kind: 'unknown',
      message: `Connection to Gmail was interrupted (${code ?? (err as Error).name}). The message may or may not have been sent; check the Gmail "Sent" folder before retrying.`,
    };
  }

  const text = await resp.text();
  let json: { id?: string; threadId?: string; labelIds?: string[]; error?: { message?: string; status?: string; errors?: { reason?: string }[] } } = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = {};
  }

  if (resp.ok && json.id) {
    return { ok: true, id: json.id, threadId: json.threadId ?? '', labelIds: json.labelIds ?? [] };
  }
  if (resp.ok) {
    return { ok: false, kind: 'unknown', status: resp.status, message: 'Gmail returned success without a message ID; check the Sent folder before retrying.' };
  }

  const message = json.error?.message ?? `Gmail API error HTTP ${resp.status}`;
  const reasons = (json.error?.errors ?? []).map((e) => e.reason ?? '');
  const retryAfterMs = parseRetryAfter(resp.headers.get('retry-after'), message);
  const lower = message.toLowerCase();

  if (resp.status === 429 || reasons.some((r) => /ratelimit|dailylimit|quota/i.test(r))) {
    const daily = /daily|sending limit/.test(lower) || reasons.includes('dailyLimitExceeded');
    return { ok: false, kind: daily ? 'quota' : 'transient', status: resp.status, message, retryAfterMs };
  }
  if (resp.status === 401 || (resp.status === 403 && (reasons.includes('insufficientPermissions') || /permission|scope/.test(lower)))) {
    return { ok: false, kind: 'auth', status: resp.status, message };
  }
  if (resp.status >= 500 || resp.status === 408) {
    return { ok: false, kind: 'transient', status: resp.status, message, retryAfterMs };
  }
  return { ok: false, kind: 'permanent', status: resp.status, message };
}
