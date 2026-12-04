/**
 * TEST-ONLY minimal stand-in for the subset of Express 5 used by this app.
 * It exists so the server can be exercised in environments without npm registry access.
 * Production always uses the real `express` package from package.json.
 */
import { createReadStream, existsSync, statSync } from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';

export interface Request extends IncomingMessage {
  params: Record<string, string>;
  query: Record<string, unknown>;
  body: unknown;
  path: string;
  ip?: string;
}
export interface Response extends ServerResponse {
  locals: Record<string, unknown>;
  status(code: number): Response;
  json(body: unknown): Response;
  send(body: string | Buffer): Response;
  redirect(url: string): void;
  sendFile(file: string): void;
}
export type NextFunction = (err?: unknown) => void;
export type RequestHandler = (req: Request, res: Response, next: NextFunction) => unknown;
type ErrorHandler = (err: any, req: Request, res: Response, next: NextFunction) => unknown;
type Route = (path: string, ...handlers: RequestHandler[]) => void;
type Use = (pathOrHandler: string | RequestHandler | ErrorHandler, ...handlers: (RequestHandler | ErrorHandler)[]) => void;
type Layer = { method: string | null; prefix: boolean; path: string; handlers: (RequestHandler | ErrorHandler)[] };

function matchPath(pattern: string, prefix: boolean, actual: string): Record<string, string> | null {
  const p = pattern.split('/').filter(Boolean);
  const a = actual.split('/').filter(Boolean);
  if (prefix ? a.length < p.length : a.length !== p.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < p.length; i++) {
    if (p[i].startsWith(':')) params[p[i].slice(1)] = decodeURIComponent(a[i]);
    else if (p[i] !== a[i]) return null;
  }
  return params;
}

function enhance(req: IncomingMessage, res: ServerResponse) {
  const r = req as Request;
  const url = new URL(req.url ?? '/', 'http://local');
  r.path = url.pathname;
  r.query = Object.fromEntries(url.searchParams.entries());
  r.params = {};
  r.ip = req.socket.remoteAddress;
  const s = res as Response;
  s.locals = {};
  s.status = (code) => { s.statusCode = code; return s; };
  s.json = (body) => {
    if (!s.getHeader('content-type')) s.setHeader('Content-Type', 'application/json; charset=utf-8');
    s.end(JSON.stringify(body));
    return s;
  };
  s.send = (body) => { s.end(body); return s; };
  s.redirect = (u) => { s.statusCode = 302; s.setHeader('Location', u); s.end(); };
  s.sendFile = (file) => {
    s.setHeader('Content-Type', file.endsWith('.html') ? 'text/html; charset=utf-8' : 'application/octet-stream');
    createReadStream(file).pipe(s);
  };
  return { r, s };
}

function createApp() {
  const layers: Layer[] = [];
  const add = (method: string | null, prefix: boolean, args: unknown[]) => {
    const pathArg = typeof args[0] === 'string' ? (args.shift() as string) : '/';
    layers.push({ method, prefix, path: pathArg, handlers: args as RequestHandler[] });
  };
  const handle = (req: IncomingMessage, res: ServerResponse) => {
    const { r, s } = enhance(req, res);
    const stack: { fn: RequestHandler | ErrorHandler; params: Record<string, string> }[] = [];
    for (const l of layers) {
      if (l.method && l.method !== req.method) continue;
      const params = matchPath(l.path, l.prefix, r.path);
      if (!params) continue;
      for (const fn of l.handlers) stack.push({ fn, params });
    }
    let i = 0;
    const next: NextFunction = (err?: unknown) => {
      while (i < stack.length) {
        const { fn, params } = stack[i++];
        const isErr = fn.length === 4;
        if (err ? !isErr : isErr) continue;
        r.params = params;
        try {
          const out = err ? (fn as ErrorHandler)(err, r, s, next) : (fn as RequestHandler)(r, s, next);
          if (out && typeof (out as Promise<unknown>).catch === 'function') (out as Promise<unknown>).catch(next);
        } catch (e) {
          next(e);
        }
        return;
      }
      if (!s.headersSent) {
        s.statusCode = err ? 500 : 404;
        s.end(err ? 'Internal error' : 'Not found');
      }
    };
    next();
  };
  const app = handle as unknown as {
    (req: IncomingMessage, res: ServerResponse): void;
    use: Use; get: Route; post: Route; put: Route; patch: Route; delete: Route;
    disable: (k: string) => void; set: (k: string, v: unknown) => void;
    listen: (port: number, host: string, cb?: () => void) => http.Server;
  };
  app.use = (...a: unknown[]) => add(null, true, a);
  app.get = (...a: unknown[]) => add('GET', false, a);
  app.post = (...a: unknown[]) => add('POST', false, a);
  app.put = (...a: unknown[]) => add('PUT', false, a);
  app.patch = (...a: unknown[]) => add('PATCH', false, a);
  app.delete = (...a: unknown[]) => add('DELETE', false, a);
  app.disable = () => {};
  app.set = () => {};
  app.listen = (port, host, cb) => http.createServer(handle).listen(port, host, cb);
  return app;
}

function json(opts: { limit: string }): RequestHandler {
  const max = Number.parseInt(opts.limit, 10) * 1024 * 1024;
  return (req, _res, next) => {
    const ct = String(req.headers['content-type'] ?? '');
    if (!ct.includes('application/json')) { req.body = req.body ?? {}; next(); return; }
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => { size += c.length; chunks.push(c); });
    req.on('end', () => {
      if (size > max) { next(Object.assign(new Error('too large'), { type: 'entity.too.large' })); return; }
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        req.body = text ? JSON.parse(text) : {};
        next();
      } catch {
        next(Object.assign(new Error('bad json'), { type: 'entity.parse.failed' }));
      }
    });
  };
}

function staticFiles(root: string, _opts?: unknown): RequestHandler {
  return (req, res, next) => {
    const file = path.join(root, path.normalize(req.path).replace(/^([/\\])+/, ''));
    if (!file.startsWith(root) || !existsSync(file) || !statSync(file).isFile()) { next(); return; }
    const types: Record<string, string> = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml', '.png': 'image/png' };
    res.setHeader('Content-Type', types[path.extname(file)] ?? 'application/octet-stream');
    createReadStream(file).pipe(res);
  };
}

const express = Object.assign(createApp, { json, static: staticFiles });
export default express;
