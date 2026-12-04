import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type Request, type Response } from 'express';
import { config, configProblems, googleConfigured } from './config.js';
import { sendQueue } from './campaigns/queue.js';
import * as svc from './campaigns/service.js';
import { buildAuthUrl, disconnectGmail, getAccount, GmailAuthError, gmailStatus, handleOAuthCallback, setDefaultAccount, verifyConnection } from './gmail/oauth.js';
import { all } from './db.js';
import { ah, badRequest, errorHandler, HttpError, intParam, rateLimit, securityHeaders } from './http.js';
import { log } from './logger.js';
import { backupDatabase, listBackups } from './maintenance.js';
import { parseMultipart } from './multipart.js';
import { checkCredentials, createSession, destroySession, loadSession, requireAuth, sessionOf } from './security/auth.js';
import { getSettings, updateSettings } from './settings.js';

const q = (v: unknown) => (typeof v === 'string' ? v : undefined);
const qNum = (v: unknown) => (typeof v === 'string' && v !== '' && Number.isFinite(Number(v)) ? Number(v) : undefined);

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', 1);
  app.use(securityHeaders());
  app.use('/api', rateLimit({ windowMs: 60_000, max: 600 }));
  app.use('/api', express.json({ limit: '25mb' }));

  // ---------------------------------------------------------------- health & auth (public)
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, configProblems: configProblems().length, googleConfigured: googleConfigured() });
  });

  const loginLimiter = rateLimit({ windowMs: 15 * 60_000, max: 10, message: 'Too many sign-in attempts. Wait 15 minutes and try again.' });
  app.post('/api/auth/login', loginLimiter, ah((req, res) => {
    const { username, password } = (req.body ?? {}) as { username?: unknown; password?: unknown };
    if (typeof username !== 'string' || typeof password !== 'string' || password.length > 500) throw badRequest('Enter your username and password.');
    if (!checkCredentials(username, password)) {
      log.warn('Failed sign-in attempt', { ip: req.ip });
      throw new HttpError(401, 'Incorrect username or password.', 'bad_credentials');
    }
    const { csrfToken } = createSession(req, res, config.admin.username);
    res.json({ username: config.admin.username, csrfToken });
  }));

  app.get('/api/auth/me', (req, res) => {
    const s = loadSession(req);
    if (!s) {
      res.status(401).json({ error: 'Please sign in.', code: 'unauthenticated', configProblems: configProblems() });
      return;
    }
    res.json({ username: s.username, csrfToken: s.csrf_token, expiresAt: s.expires_at });
  });

  app.post('/api/auth/logout', (req, res) => {
    destroySession(req, res);
    res.json({ ok: true });
  });

  // OAuth callback: a top-level redirect from Google. Requires the signed-in session that started it.
  app.get('/api/gmail/callback', ah(async (req, res) => {
    const target = (status: string, message?: string) =>
      `${config.appBaseUrl}/settings?gmail=${status}${message ? `&message=${encodeURIComponent(message)}` : ''}`;
    const s = loadSession(req);
    if (!s) {
      res.redirect(target('error', 'Your session expired. Sign in and connect Gmail again.'));
      return;
    }
    try {
      const { email, added } = await handleOAuthCallback(req.query as Record<string, unknown>, s.id);
      res.redirect(`${target('connected', email)}&added=${added ? 1 : 0}`);
    } catch (err) {
      const message = err instanceof GmailAuthError ? err.message : 'Unexpected error while connecting Gmail.';
      if (!(err instanceof GmailAuthError)) log.error('OAuth callback failed', { err: err as Error });
      res.redirect(target('error', message));
    }
  }));

  // ---------------------------------------------------------------- everything below requires sign-in
  app.use('/api', requireAuth);

  // Gmail sender accounts (several can be connected; one is the default)
  app.get('/api/gmail/status', (_req, res) => {
    res.json(gmailStatus());
  });
  app.post('/api/gmail/connect', ah((req, res) => {
    const hint = typeof (req.body as { loginHint?: unknown })?.loginHint === 'string' ? (req.body as { loginHint: string }).loginHint : undefined;
    res.json({ url: buildAuthUrl(sessionOf(res).id, hint) });
  }));
  const aid = (req: Request) => intParam(req.params.accountId, 'account id');
  app.post('/api/gmail/verify', ah(async (_req, res) => {
    res.json(await verifyConnection());
  }));
  app.post('/api/gmail/accounts/:accountId/verify', ah(async (req, res) => {
    res.json(await verifyConnection(aid(req)));
  }));
  app.post('/api/gmail/accounts/:accountId/default', ah((req, res) => {
    setDefaultAccount(aid(req));
    res.json(gmailStatus());
  }));
  app.post('/api/gmail/accounts/:accountId/disconnect', ah(async (req, res) => {
    const id = aid(req);
    const acc = getAccount(id);
    if (!acc) throw new HttpError(404, 'Gmail account not found.');
    const busy = all<{ name: string }>("SELECT name FROM campaigns WHERE sender_account_id = ? AND status = 'sending'", id);
    if (busy.length) throw new HttpError(409, `${acc.email} is sending “${busy[0].name}”. Pause or cancel it before disconnecting this account.`);
    await disconnectGmail(id);
    res.json(gmailStatus());
  }));

  // Dashboard & settings
  app.get('/api/dashboard', (_req, res) => {
    res.json(svc.dashboard());
  });
  app.get('/api/settings', (_req, res) => {
    res.json({
      settings: getSettings(),
      limits: {
        hardDailyCap: config.sending.hardDailyCap,
        maxTotalAttachmentBytes: config.limits.maxTotalAttachmentBytes,
        maxRecipients: config.limits.maxRecipients,
        maxAttempts: config.sending.maxAttempts,
      },
      backups: listBackups().slice(0, 10),
      gmail: gmailStatus(),
    });
  });
  app.put('/api/settings', ah((req, res) => {
    res.json({ settings: updateSettings((req.body ?? {}) as Record<string, unknown>) });
  }));
  app.post('/api/settings/backup', ah((_req, res) => {
    backupDatabase();
    res.json({ backups: listBackups().slice(0, 10) });
  }));

  // Campaigns
  const cid = (req: Request) => intParam(req.params.id, 'campaign id');

  app.get('/api/campaigns', (req, res) => {
    res.json(svc.listCampaigns({
      search: q(req.query.search)?.slice(0, 200),
      from: qNum(req.query.from),
      to: qNum(req.query.to),
      status: q(req.query.status),
      limit: qNum(req.query.limit),
      offset: qNum(req.query.offset),
    }));
  });
  app.post('/api/campaigns', ah((req, res) => {
    res.status(201).json(svc.createCampaign((req.body ?? {}) as Record<string, unknown>));
  }));
  app.get('/api/campaigns/:id', ah((req, res) => {
    res.json(svc.campaignDetail(cid(req)));
  }));
  app.patch('/api/campaigns/:id', ah((req, res) => {
    res.json(svc.updateCampaign(cid(req), (req.body ?? {}) as Record<string, unknown>));
  }));
  app.delete('/api/campaigns/:id', ah((req, res) => {
    svc.deleteCampaign(cid(req));
    res.json({ ok: true });
  }));

  // Recipients
  app.get('/api/campaigns/:id/recipients', ah((req, res) => {
    res.json(svc.listRecipients(cid(req), {
      status: q(req.query.status),
      search: q(req.query.search)?.slice(0, 200),
      limit: qNum(req.query.limit),
      offset: qNum(req.query.offset),
      selectedOnly: req.query.selectedOnly === '1',
    }));
  }));
  app.put('/api/campaigns/:id/recipients', ah((req, res) => {
    res.json(svc.replaceRecipients(cid(req), (req.body ?? {}) as Record<string, unknown>));
  }));
  app.post('/api/campaigns/:id/recipients/selection', ah((req, res) => {
    res.json(svc.setSelection(cid(req), (req.body ?? {}) as Record<string, unknown>));
  }));
  app.delete('/api/campaigns/:id/recipients/:rid', ah((req, res) => {
    svc.deleteRecipient(cid(req), intParam(req.params.rid, 'recipient id'));
    res.json({ ok: true });
  }));
  app.post('/api/campaigns/:id/recipients/:rid/cancel', ah((req, res) => {
    svc.cancelRecipient(cid(req), intParam(req.params.rid, 'recipient id'));
    res.json({ ok: true });
  }));

  // Attachments
  const uploadLimit = config.limits.maxTotalAttachmentBytes * 4 + 1024 * 1024;
  app.post('/api/campaigns/:id/attachments', ah(async (req, res) => {
    const id = cid(req);
    svc.getCampaign(id);
    const { fields, files } = await parseMultipart(req, uploadLimit);
    res.json({ attachments: svc.addAttachments(id, fields.kind ?? 'common', files) });
  }));
  app.post('/api/campaigns/:id/attachments/:aid/replace', ah(async (req, res) => {
    const id = cid(req);
    const aid = intParam(req.params.aid, 'attachment id');
    const existing = svc.attachmentsFor(id).find((a) => a.id === aid);
    if (!existing) throw new HttpError(404, 'Attachment not found.');
    const { files } = await parseMultipart(req, uploadLimit);
    if (files.length !== 1) throw badRequest('Choose exactly one replacement file.');
    res.json({ attachments: svc.addAttachments(id, existing.kind, files, aid) });
  }));
  app.delete('/api/campaigns/:id/attachments/:aid', ah((req, res) => {
    res.json({ attachments: svc.removeAttachment(cid(req), intParam(req.params.aid, 'attachment id')) });
  }));
  app.get('/api/campaigns/:id/attachments/:aid/file', ah((req, res) => {
    const { meta, data } = svc.attachmentFile(cid(req), intParam(req.params.aid, 'attachment id'));
    const disposition = req.query.download === '1' ? 'attachment' : 'inline';
    // The page CSP is meant for HTML; some built-in PDF viewers refuse to render under it.
    res.removeHeader('Content-Security-Policy');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Length', String(data.length));
    res.setHeader('Content-Disposition', `${disposition}; filename*=UTF-8''${encodeURIComponent(meta.original_name)}`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.end(data);
  }));

  // Preview & send
  app.get('/api/campaigns/:id/preview', ah((req, res) => {
    res.json(svc.previewCampaign(cid(req)));
  }));
  app.get('/api/campaigns/:id/preview/:rid', ah((req, res) => {
    res.json(svc.previewRecipient(cid(req), intParam(req.params.rid, 'recipient id')));
  }));

  const sendLimiter = rateLimit({ windowMs: 60_000, max: 20, message: 'Too many sending actions. Wait a minute.' });
  const lifecycle = (fn: (id: number, body: Record<string, unknown>) => unknown) =>
    ah((req: Request, res: Response) => {
      const out = fn(cid(req), (req.body ?? {}) as Record<string, unknown>);
      sendQueue.poke();
      res.json(out);
    });
  app.post('/api/campaigns/:id/send', sendLimiter, lifecycle((id, b) => svc.startSending(id, b)));
  app.post('/api/campaigns/:id/pause', sendLimiter, lifecycle((id) => svc.pauseCampaign(id)));
  app.post('/api/campaigns/:id/resume', sendLimiter, lifecycle((id) => svc.resumeCampaign(id)));
  app.post('/api/campaigns/:id/cancel', sendLimiter, lifecycle((id) => svc.cancelCampaign(id)));
  app.post('/api/campaigns/:id/retry-failed', sendLimiter, lifecycle((id, b) => svc.retryFailed(id, b)));

  app.get('/api/campaigns/:id/progress', ah((req, res) => {
    res.json(svc.progress(cid(req)));
  }));
  app.get('/api/campaigns/:id/report', ah((req, res) => {
    res.json(svc.reportRows(cid(req)));
  }));

  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'Unknown API endpoint.' });
  });
  app.use('/api', errorHandler);

  // ---------------------------------------------------------------- built frontend (production)
  const here = path.dirname(fileURLToPath(import.meta.url));
  const clientDist = process.env.CLIENT_DIST ?? path.resolve(here, '..', '..', 'client', 'dist');
  if (existsSync(clientDist)) {
    app.use(express.static(clientDist, { index: false, maxAge: '1h' }));
    app.use((req: Request, res: Response, next: () => void) => {
      if (req.method !== 'GET' || req.path.startsWith('/api')) return next();
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(clientDist, 'index.html'));
    });
  }
  app.use(errorHandler);
  return app;
}
