import type { Request, RequestHandler, Response } from 'express';
import { config } from '../config.js';
import { get, now, run } from '../db.js';
import { HttpError, parseCookies, serializeCookie } from '../http.js';
import { randomToken, safeEqual, sha256, verifyPassword } from './crypto.js';

export const SESSION_COOKIE = 'zn_session';

export interface SessionRow {
  id: string;
  csrf_token: string;
  username: string;
  created_at: number;
  expires_at: number;
  last_seen_at: number;
}

export function sessionOf(res: Response): SessionRow {
  const s = res.locals.session as SessionRow | undefined;
  if (!s) throw new HttpError(401, 'Not signed in.', 'unauthenticated');
  return s;
}

export function checkCredentials(username: string, password: string): boolean {
  // Always run the password check so timing does not reveal whether the username matched.
  const userOk = safeEqual(username.trim().toLowerCase(), config.admin.username.toLowerCase());
  let passOk = false;
  try {
    passOk = verifyPassword(password, config.admin.passwordHash);
  } catch {
    passOk = false;
  }
  return userOk && passOk;
}

export function createSession(req: Request, res: Response, username: string) {
  const token = randomToken(32);
  const csrf = randomToken(24);
  const t = now();
  const ttl = config.sessionTtlHours * 3600_000;
  run(
    `INSERT INTO sessions (id, csrf_token, username, created_at, expires_at, last_seen_at, ip, user_agent)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    sha256(token), csrf, username, t, t + ttl, t, req.ip ?? null, String(req.headers['user-agent'] ?? '').slice(0, 300),
  );
  res.setHeader('Set-Cookie', serializeCookie(SESSION_COOKIE, token, { maxAgeSec: ttl / 1000 }));
  return { csrfToken: csrf };
}

export function destroySession(req: Request, res: Response) {
  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  if (token) run('DELETE FROM sessions WHERE id = ?', sha256(token));
  res.setHeader('Set-Cookie', serializeCookie(SESSION_COOKIE, '', { maxAgeSec: 0 }));
}

export function loadSession(req: Request): SessionRow | undefined {
  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  if (!token) return undefined;
  const s = get<SessionRow>('SELECT * FROM sessions WHERE id = ?', sha256(token));
  if (!s) return undefined;
  const t = now();
  if (s.expires_at <= t) {
    run('DELETE FROM sessions WHERE id = ?', s.id);
    return undefined;
  }
  if (t - s.last_seen_at > 60_000) run('UPDATE sessions SET last_seen_at = ? WHERE id = ?', t, s.id);
  return s;
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function originAllowed(req: Request): boolean {
  const origin = req.headers.origin;
  if (!origin) return true; // same-origin fetches from older browsers; CSRF token still required
  const allowed = new Set([new URL(config.appBaseUrl).origin]);
  const host = req.headers.host;
  if (host) {
    allowed.add(`http://${host}`);
    allowed.add(`https://${host}`);
  }
  return allowed.has(origin);
}

/** Requires a valid session; for state-changing requests also a matching CSRF header and origin. */
export const requireAuth: RequestHandler = (req, res, next) => {
  const s = loadSession(req);
  if (!s) {
    res.status(401).json({ error: 'Please sign in.', code: 'unauthenticated' });
    return;
  }
  if (!SAFE_METHODS.has(String(req.method))) {
    const header = String(req.headers['x-csrf-token'] ?? '');
    if (!header || !safeEqual(header, s.csrf_token) || !originAllowed(req)) {
      res.status(403).json({ error: 'Security check failed. Refresh the page and try again.', code: 'csrf' });
      return;
    }
  }
  res.locals.session = s;
  next();
};

export function purgeExpiredSessions() {
  run('DELETE FROM sessions WHERE expires_at <= ?', now());
  run('DELETE FROM oauth_states WHERE created_at <= ?', now() - 15 * 60_000);
}
