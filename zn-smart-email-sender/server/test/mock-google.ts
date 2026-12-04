/**
 * TEST-ONLY mock of Google's OAuth 2.0 and Gmail send endpoints.
 * Lets the full connect → send → report flow be exercised without real credentials.
 */
import { createHash, randomBytes } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

export interface SentMessage {
  id: string;
  raw: string;
  token: string;
  /** Which connected Google account's token submitted the message. */
  account: string;
}

export interface MockGoogle {
  url: string;
  sent: SentMessage[];
  /** Queue of forced responses for upcoming send calls: HTTP status (+ optional message). */
  failNext: { status: number; message?: string; reason?: string }[];
  /** Emails that Gmail should reject permanently with HTTP 400. */
  rejectEmails: Set<string>;
  /** Simulates the user revoking access for every account. */
  revoked: boolean;
  /** The Google account that "signs in" on the next consent screen. */
  email: string;
  sendDelayMs: number;
  close(): Promise<void>;
}

const b64url = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');

export async function startMockGoogle(opts: { clientId: string; email: string }): Promise<MockGoogle> {
  const codes = new Map<string, { challenge: string; redirect: string }>();
  const accessTokens = new Map<string, string>(); // token -> email
  const refreshTokens = new Map<string, string>(); // refresh token -> email
  const revokedTokens = new Set<string>();
  const state: MockGoogle = {
    url: '',
    sent: [],
    failNext: [],
    rejectEmails: new Set(),
    revoked: false,
    email: opts.email,
    sendDelayMs: 0,
    close: async () => {},
  };

  const readBody = (req: http.IncomingMessage) =>
    new Promise<Buffer>((resolve) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => resolve(Buffer.concat(chunks)));
    });

  const json = (res: http.ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  };

  const issueAccess = (email: string) => {
    const t = `ya29.mock-${randomBytes(8).toString('hex')}`;
    accessTokens.set(t, email);
    return t;
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://mock');
    if (req.method === 'GET' && url.pathname === '/auth') {
      // Simulates the user approving the consent screen.
      const redirect = url.searchParams.get('redirect_uri') ?? '';
      const code = `code-${randomBytes(6).toString('hex')}`;
      codes.set(code, { challenge: url.searchParams.get('code_challenge') ?? '', redirect });
      const scopes = url.searchParams.get('scope') ?? '';
      if (!scopes.includes('gmail.send')) {
        res.writeHead(400).end('missing scope');
        return;
      }
      const loc = new URL(redirect);
      loc.searchParams.set('code', code);
      loc.searchParams.set('state', url.searchParams.get('state') ?? '');
      res.writeHead(302, { Location: loc.toString() }).end();
      return;
    }
    if (req.method === 'POST' && url.pathname === '/token') {
      const p = new URLSearchParams((await readBody(req)).toString());
      if (p.get('client_id') !== opts.clientId) return json(res, 401, { error: 'invalid_client' });
      if (p.get('grant_type') === 'authorization_code') {
        const entry = codes.get(p.get('code') ?? '');
        codes.delete(p.get('code') ?? '');
        if (!entry) return json(res, 400, { error: 'invalid_grant' });
        const challenge = createHash('sha256').update(p.get('code_verifier') ?? '').digest('base64url');
        if (challenge !== entry.challenge) return json(res, 400, { error: 'invalid_grant', error_description: 'PKCE mismatch' });
        if (p.get('redirect_uri') !== entry.redirect) return json(res, 400, { error: 'redirect_uri_mismatch' });
        state.revoked = false;
        const email = state.email;
        const refresh = `1//mock-refresh-${randomBytes(10).toString('hex')}`;
        refreshTokens.set(refresh, email);
        const idToken = `${b64url({ alg: 'none' })}.${b64url({
          iss: 'https://accounts.google.com', aud: opts.clientId, sub: `sub-${email}`, email, email_verified: true,
          exp: Math.floor(Date.now() / 1000) + 3600,
        })}.sig`;
        return json(res, 200, {
          access_token: issueAccess(email), expires_in: 3599, refresh_token: refresh,
          scope: 'openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/gmail.send',
          token_type: 'Bearer', id_token: idToken,
        });
      }
      if (p.get('grant_type') === 'refresh_token') {
        const rt = p.get('refresh_token') ?? '';
        const email = refreshTokens.get(rt);
        if (state.revoked || !email || revokedTokens.has(rt)) return json(res, 400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' });
        return json(res, 200, { access_token: issueAccess(email), expires_in: 3599, token_type: 'Bearer' });
      }
      return json(res, 400, { error: 'unsupported_grant_type' });
    }
    if (req.method === 'POST' && url.pathname === '/revoke') {
      const rt = url.searchParams.get('token') ?? '';
      revokedTokens.add(rt);
      const email = refreshTokens.get(rt);
      for (const [t, e] of accessTokens) if (e === email) accessTokens.delete(t);
      return json(res, 200, {});
    }
    if (req.method === 'POST' && url.pathname === '/upload/gmail/v1/users/me/messages/send') {
      const auth = String(req.headers.authorization ?? '').replace(/^Bearer /, '');
      const body = (await readBody(req)).toString('utf8');
      if (!accessTokens.has(auth)) return json(res, 401, { error: { code: 401, message: 'Invalid Credentials' } });
      if (state.sendDelayMs) await new Promise((r) => setTimeout(r, state.sendDelayMs));
      const forced = state.failNext.shift();
      if (forced) {
        return json(res, forced.status, { error: { code: forced.status, message: forced.message ?? 'Backend Error', errors: [{ reason: forced.reason ?? 'backendError' }] } });
      }
      const to = /^To: (.*)$/m.exec(body)?.[1] ?? '';
      const addr = (/<([^>]+)>/.exec(to)?.[1] ?? to).trim().toLowerCase();
      if (state.rejectEmails.has(addr)) return json(res, 400, { error: { code: 400, message: 'Invalid To header', errors: [{ reason: 'invalidArgument' }] } });
      const id = randomBytes(8).toString('hex');
      state.sent.push({ id, raw: body, token: auth, account: accessTokens.get(auth) ?? '' });
      return json(res, 200, { id, threadId: `t${id}`, labelIds: ['SENT'] });
    }
    res.writeHead(404).end('not found');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  state.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  state.close = () => new Promise((r) => server.close(() => r()));
  return state;
}
