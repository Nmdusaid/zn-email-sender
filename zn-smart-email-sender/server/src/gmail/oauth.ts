import { createHash } from 'node:crypto';
import { config, googleConfigured } from '../config.js';
import { all, get, now, run, tx } from '../db.js';
import { HttpError, notFound } from '../http.js';
import { log } from '../logger.js';
import { decryptSecret, encryptSecret, randomToken } from '../security/crypto.js';

export const GMAIL_SEND_SCOPE = 'https://www.googleapis.com/auth/gmail.send';
// openid + email only identify which Google account was authorised; gmail.send is the only Gmail permission.
export const OAUTH_SCOPES = ['openid', 'email', GMAIL_SEND_SCOPE];

export interface GmailAccountRow {
  id: number;
  email: string;
  google_sub: string | null;
  refresh_token_enc: string;
  scope: string;
  status: 'connected' | 'needs_reconnect';
  is_default: number;
  connected_at: number;
  last_verified_at: number | null;
  last_error: string | null;
}

export class GmailAuthError extends Error {
  constructor(message: string, public needsReconnect = true) {
    super(message);
  }
}

// Access tokens live only in server memory, one per connected account.
const accessCache = new Map<number, { token: string; expiresAt: number }>();

export function clearAccessTokenCache(accountId?: number) {
  if (accountId === undefined) accessCache.clear();
  else accessCache.delete(accountId);
}

export function listAccounts(): GmailAccountRow[] {
  return all<GmailAccountRow>('SELECT * FROM gmail_accounts ORDER BY is_default DESC, email');
}

export function getAccount(id: number): GmailAccountRow | undefined {
  return get<GmailAccountRow>('SELECT * FROM gmail_accounts WHERE id = ?', id);
}

export function defaultAccount(): GmailAccountRow | undefined {
  return get<GmailAccountRow>('SELECT * FROM gmail_accounts ORDER BY is_default DESC, id LIMIT 1');
}

/** The account a campaign sends from: its chosen account, or the default when none was chosen. */
export function resolveAccount(accountId: number | null | undefined): GmailAccountRow | undefined {
  if (accountId) return getAccount(accountId);
  return defaultAccount();
}

export function publicAccount(a: GmailAccountRow) {
  return {
    id: a.id,
    email: a.email,
    status: a.status,
    connected: a.status === 'connected',
    isDefault: a.is_default === 1,
    connectedAt: a.connected_at,
    lastVerifiedAt: a.last_verified_at,
    lastError: a.last_error,
  };
}

export function gmailStatus() {
  const accounts = listAccounts();
  const def = accounts.find((a) => a.is_default === 1) ?? accounts[0];
  return {
    configured: googleConfigured(),
    // Summary fields describe the default sender account.
    connected: def?.status === 'connected',
    status: def ? def.status : 'not_connected',
    email: def?.email ?? null,
    connectedAt: def?.connected_at ?? null,
    lastVerifiedAt: def?.last_verified_at ?? null,
    lastError: def?.last_error ?? null,
    scopes: def ? def.scope.split(' ') : [],
    redirectUri: config.google.redirectUri,
    accounts: accounts.map(publicAccount),
    connectedCount: accounts.filter((a) => a.status === 'connected').length,
  };
}

function pkceChallenge(verifier: string) {
  return createHash('sha256').update(verifier).digest('base64url');
}

/** Starts Google sign-in. With loginHint, Google pre-selects that account (used for "Reconnect"). */
export function buildAuthUrl(sessionId: string, loginHint?: string): string {
  if (!googleConfigured()) {
    throw new HttpError(400, 'Google OAuth is not configured. Set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and GOOGLE_REDIRECT_URI.', 'oauth_not_configured');
  }
  const state = randomToken(24);
  const verifier = randomToken(48);
  run('INSERT INTO oauth_states (state, session_id, code_verifier, created_at) VALUES (?, ?, ?, ?)', state, sessionId, verifier, now());
  const url = new URL(config.google.authEndpoint);
  url.searchParams.set('client_id', config.google.clientId);
  url.searchParams.set('redirect_uri', config.google.redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', OAUTH_SCOPES.join(' '));
  url.searchParams.set('access_type', 'offline');
  // select_account always shows Google's account chooser, so a different Gmail can be added each time.
  url.searchParams.set('prompt', 'consent select_account');
  url.searchParams.set('state', state);
  url.searchParams.set('code_challenge', pkceChallenge(verifier));
  url.searchParams.set('code_challenge_method', 'S256');
  if (loginHint && /^[^\s@]+@[^\s@]+$/.test(loginHint)) url.searchParams.set('login_hint', loginHint);
  return url.toString();
}

interface TokenResponse {
  access_token?: string;
  expires_in?: number;
  refresh_token?: string;
  scope?: string;
  id_token?: string;
  token_type?: string;
  error?: string;
  error_description?: string;
}

async function tokenRequest(params: Record<string, string>): Promise<{ status: number; body: TokenResponse }> {
  const resp = await fetch(config.google.tokenEndpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params).toString(),
    signal: AbortSignal.timeout(20_000),
  });
  let body: TokenResponse = {};
  try {
    body = (await resp.json()) as TokenResponse;
  } catch {
    body = { error: 'invalid_response', error_description: `Token endpoint returned HTTP ${resp.status}` };
  }
  return { status: resp.status, body };
}

/**
 * The ID token is received directly from Google's token endpoint over TLS, so per OpenID Connect
 * (section 3.1.3.7) the signature check may be skipped; we still validate issuer, audience and expiry.
 */
function parseIdToken(idToken: string): { email: string; sub: string } {
  const parts = idToken.split('.');
  if (parts.length !== 3) throw new GmailAuthError('Google returned an invalid identity token.');
  const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as {
    iss?: string; aud?: string; exp?: number; email?: string; email_verified?: boolean; sub?: string;
  };
  const validIss = ['https://accounts.google.com', 'accounts.google.com'];
  if (!payload.iss || !validIss.includes(payload.iss)) throw new GmailAuthError('Identity token issuer is not Google.');
  if (payload.aud !== config.google.clientId) throw new GmailAuthError('Identity token was issued for a different app.');
  if (!payload.exp || payload.exp * 1000 < Date.now() - 60_000) throw new GmailAuthError('Identity token has expired.');
  if (!payload.email || payload.email_verified === false) throw new GmailAuthError('Google did not return a verified email address.');
  return { email: payload.email.toLowerCase(), sub: payload.sub ?? '' };
}

/** Adds a new sender account, or renews an existing one when the same Gmail address signs in again. */
export async function handleOAuthCallback(query: Record<string, unknown>, sessionId: string): Promise<{ email: string; added: boolean }> {
  const state = typeof query.state === 'string' ? query.state : '';
  const stored = state ? get<{ session_id: string; code_verifier: string; created_at: number }>('SELECT * FROM oauth_states WHERE state = ?', state) : undefined;
  if (state) run('DELETE FROM oauth_states WHERE state = ?', state);
  if (!stored || stored.session_id !== sessionId || now() - stored.created_at > 15 * 60_000) {
    throw new GmailAuthError('The Google sign-in request expired or did not start from this browser. Please try connecting again.', false);
  }
  if (typeof query.error === 'string') {
    const reason = query.error === 'access_denied' ? 'Access was denied on the Google consent screen.' : `Google returned an error: ${query.error}`;
    throw new GmailAuthError(reason, false);
  }
  const code = typeof query.code === 'string' ? query.code : '';
  if (!code) throw new GmailAuthError('Google did not return an authorization code.', false);

  const { status, body } = await tokenRequest({
    code,
    client_id: config.google.clientId,
    client_secret: config.google.clientSecret,
    redirect_uri: config.google.redirectUri,
    grant_type: 'authorization_code',
    code_verifier: stored.code_verifier,
  });
  if (status !== 200 || !body.access_token) {
    throw new GmailAuthError(`Google rejected the authorization (${body.error ?? status}${body.error_description ? `: ${body.error_description}` : ''}).`, false);
  }
  const granted = (body.scope ?? '').split(/\s+/);
  if (!granted.includes(GMAIL_SEND_SCOPE)) {
    throw new GmailAuthError('The Gmail "send email" permission was not granted. Please reconnect and tick the Gmail permission on the consent screen.', false);
  }
  if (!body.refresh_token) {
    throw new GmailAuthError('Google did not issue a refresh token. Remove the app at myaccount.google.com/permissions and connect again.', false);
  }
  if (!body.id_token) throw new GmailAuthError('Google did not return the account identity.', false);
  const identity = parseIdToken(body.id_token);

  const t = now();
  let added = false;
  const id = tx(() => {
    const existing = get<GmailAccountRow>('SELECT * FROM gmail_accounts WHERE email = ?', identity.email);
    const isFirst = (get<{ n: number }>('SELECT COUNT(*) AS n FROM gmail_accounts')?.n ?? 0) === 0;
    if (existing) {
      run(
        `UPDATE gmail_accounts SET google_sub = ?, refresh_token_enc = ?, scope = ?, status = 'connected',
           connected_at = ?, last_verified_at = ?, last_error = NULL WHERE id = ?`,
        identity.sub, encryptSecret(body.refresh_token!), granted.join(' '), t, t, existing.id,
      );
      return existing.id;
    }
    added = true;
    const res = run(
      `INSERT INTO gmail_accounts (email, google_sub, refresh_token_enc, scope, status, is_default, connected_at, last_verified_at)
       VALUES (?, ?, ?, ?, 'connected', ?, ?, ?)`,
      identity.email, identity.sub, encryptSecret(body.refresh_token!), granted.join(' '), isFirst ? 1 : 0, t, t,
    );
    const newId = Number(res.lastInsertRowid);
    // Campaigns that were started from this address before it was disconnected continue with the new connection.
    run("UPDATE campaigns SET sender_account_id = ? WHERE sender_email = ? AND status IN ('sending', 'paused')", newId, identity.email);
    return newId;
  });
  accessCache.set(id, { token: body.access_token, expiresAt: t + (body.expires_in ?? 3600) * 1000 });
  log.info(added ? 'Gmail sender account added' : 'Gmail sender account reconnected', { email: identity.email });
  return { email: identity.email, added };
}

function markNeedsReconnect(accountId: number, reason: string) {
  run("UPDATE gmail_accounts SET status = 'needs_reconnect', last_error = ? WHERE id = ?", reason, accountId);
  clearAccessTokenCache(accountId);
}

/** Returns a valid access token for one account, refreshing it when needed. Never sent to the browser. */
export async function getAccessToken(accountId: number, forceRefresh = false): Promise<string> {
  const acc = getAccount(accountId);
  if (!acc) throw new GmailAuthError('This Gmail sender account is no longer connected.');
  if (acc.status !== 'connected') throw new GmailAuthError(`The Gmail connection for ${acc.email} needs to be renewed. Please reconnect it.`);
  const cached = accessCache.get(accountId);
  if (!forceRefresh && cached && cached.expiresAt - 60_000 > Date.now()) return cached.token;

  let refreshToken: string;
  try {
    refreshToken = decryptSecret(acc.refresh_token_enc);
  } catch {
    markNeedsReconnect(accountId, 'Stored credentials could not be decrypted (encryption key changed?).');
    throw new GmailAuthError(`Stored credentials for ${acc.email} could not be decrypted. Please reconnect it.`);
  }
  let result: { status: number; body: TokenResponse };
  try {
    result = await tokenRequest({
      client_id: config.google.clientId,
      client_secret: config.google.clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    });
  } catch (err) {
    // Network problem: temporary, do not disconnect.
    throw new GmailAuthError(`Could not reach Google to refresh access: ${(err as Error).message}`, false);
  }
  const { status, body } = result;
  if (status === 200 && body.access_token) {
    accessCache.set(accountId, { token: body.access_token, expiresAt: Date.now() + (body.expires_in ?? 3600) * 1000 });
    run('UPDATE gmail_accounts SET last_verified_at = ?, last_error = NULL WHERE id = ?', now(), accountId);
    return body.access_token;
  }
  if (body.error === 'invalid_grant' || body.error === 'unauthorized_client' || status === 401) {
    markNeedsReconnect(accountId, 'Google revoked or expired the authorization (invalid_grant).');
    throw new GmailAuthError(`Gmail authorization for ${acc.email} was revoked or expired. Please reconnect it.`);
  }
  throw new GmailAuthError(`Google token refresh failed (${body.error ?? `HTTP ${status}`}).`, false);
}

export async function verifyConnection(accountId?: number) {
  const acc = accountId ? getAccount(accountId) : defaultAccount();
  if (!acc) throw notFound('Gmail account not found.');
  try {
    await getAccessToken(acc.id, true);
  } catch (err) {
    if (err instanceof GmailAuthError) {
      if (!err.needsReconnect) run('UPDATE gmail_accounts SET last_error = ? WHERE id = ?', err.message, acc.id);
      return { ok: false, error: err.message, account: publicAccount(getAccount(acc.id)!), status: gmailStatus() };
    }
    throw err;
  }
  return { ok: true, account: publicAccount(getAccount(acc.id)!), status: gmailStatus() };
}

export function setDefaultAccount(accountId: number) {
  if (!getAccount(accountId)) throw notFound('Gmail account not found.');
  tx(() => {
    run('UPDATE gmail_accounts SET is_default = 0');
    run('UPDATE gmail_accounts SET is_default = 1 WHERE id = ?', accountId);
  });
}

export async function disconnectGmail(accountId: number) {
  const acc = getAccount(accountId);
  if (!acc) throw notFound('Gmail account not found.');
  try {
    const token = decryptSecret(acc.refresh_token_enc);
    await fetch(`${config.google.revokeEndpoint}?token=${encodeURIComponent(token)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      signal: AbortSignal.timeout(10_000),
    });
  } catch (err) {
    log.warn('Token revoke call failed; removing local credentials anyway', { err: err as Error });
  }
  tx(() => {
    run('DELETE FROM gmail_accounts WHERE id = ?', accountId);
    // Draft campaigns that had chosen this account fall back to the default sender.
    run("UPDATE campaigns SET sender_account_id = NULL WHERE sender_account_id = ? AND status = 'draft'", accountId);
    if (acc.is_default === 1) {
      run('UPDATE gmail_accounts SET is_default = 1 WHERE id = (SELECT id FROM gmail_accounts ORDER BY id LIMIT 1)');
    }
  });
  clearAccessTokenCache(accountId);
}
