import { existsSync } from 'node:fs';
import path from 'node:path';

// Load .env from the server folder or the project root (first one found wins).
const envFile = process.env.ENV_FILE
  ?? [path.resolve(process.cwd(), '.env'), path.resolve(process.cwd(), '..', '.env')].find((p) => existsSync(p));
if (envFile && existsSync(envFile)) {
  process.loadEnvFile(envFile);
}

/** Docker's --env-file keeps quotes literally, so surrounding quotes are removed here. */
function unquote(v: string): string {
  const t = v.trim();
  if (t.length >= 2 && ((t.startsWith("'") && t.endsWith("'")) || (t.startsWith('"') && t.endsWith('"')))) return t.slice(1, -1).trim();
  return t;
}

function str(name: string, fallback?: string): string {
  const raw = process.env[name];
  const v = raw === undefined ? '' : unquote(raw);
  if (v === '') {
    if (fallback !== undefined) return fallback;
    return '';
  }
  return v;
}

function int(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  const n = raw === undefined || raw.trim() === '' ? fallback : Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function bool(name: string, fallback: boolean): boolean {
  const v = process.env[name];
  if (v === undefined || v === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(v.toLowerCase());
}

const nodeEnv = str('NODE_ENV', 'development');
const appBaseUrl = str('APP_BASE_URL', 'http://localhost:5173').replace(/\/+$/, '');

export const config = {
  nodeEnv,
  isProduction: nodeEnv === 'production',
  port: int('PORT', 4000, 1, 65535),
  host: str('HOST', '0.0.0.0'),
  appBaseUrl,
  trustProxy: bool('TRUST_PROXY', false),

  google: {
    clientId: str('GOOGLE_CLIENT_ID'),
    clientSecret: str('GOOGLE_CLIENT_SECRET'),
    redirectUri: str('GOOGLE_REDIRECT_URI', `${appBaseUrl}/api/gmail/callback`),
    // Endpoint overrides exist only for automated testing against a mock server. Leave blank in real use.
    authEndpoint: str('GOOGLE_AUTH_ENDPOINT', 'https://accounts.google.com/o/oauth2/v2/auth'),
    tokenEndpoint: str('GOOGLE_TOKEN_ENDPOINT', 'https://oauth2.googleapis.com/token'),
    revokeEndpoint: str('GOOGLE_REVOKE_ENDPOINT', 'https://oauth2.googleapis.com/revoke'),
    gmailApiBase: str('GMAIL_API_BASE', 'https://gmail.googleapis.com'),
  },

  sessionSecret: str('SESSION_SECRET'),
  tokenEncryptionKey: str('TOKEN_ENCRYPTION_KEY'),
  sessionTtlHours: int('SESSION_TTL_HOURS', 12, 1, 24 * 30),

  admin: {
    username: str('ADMIN_USERNAME', 'admin'),
    passwordHash: str('ADMIN_PASSWORD_HASH'),
  },

  dataDir: path.resolve(str('DATA_DIR', path.resolve(process.cwd(), 'data'))),

  sending: {
    // Defaults are deliberately below Gmail's published limits (about 500/day for free Gmail,
    // about 2,000/day for Google Workspace). The hard cap prevents misconfiguration.
    defaultIntervalMs: int('SEND_INTERVAL_MS', 2000, 500, 60_000),
    defaultDailyLimit: int('DAILY_SEND_LIMIT', 450, 1, 2000),
    hardDailyCap: 2000,
    maxAttempts: int('SEND_MAX_ATTEMPTS', 5, 1, 10),
    backoffBaseMs: int('SEND_BACKOFF_BASE_MS', 5000, 100, 600_000),
  },

  limits: {
    // Total size of attachments per message, before base64 encoding.
    // 18 MB raw is roughly 24 MB once encoded, which stays under Gmail's 25 MB message limit.
    maxTotalAttachmentBytes: int('MAX_TOTAL_ATTACHMENT_MB', 18, 1, 24) * 1024 * 1024,
    maxAttachmentFiles: int('MAX_ATTACHMENT_FILES', 200, 1, 2000),
    maxRecipients: int('MAX_RECIPIENTS_PER_CAMPAIGN', 10_000, 1, 100_000),
    maxBodyBytes: 2 * 1024 * 1024,
  },

  backups: {
    intervalHours: int('BACKUP_INTERVAL_HOURS', 24, 0, 24 * 30),
    keep: int('BACKUP_KEEP', 14, 1, 365),
  },
  attachmentRetentionDays: int('ATTACHMENT_RETENTION_DAYS', 30, 0, 3650),
};

export type AppConfig = typeof config;

/** Returns a list of configuration problems that prevent the app from running safely. */
export function configProblems(): string[] {
  const problems: string[] = [];
  if (!config.sessionSecret || config.sessionSecret.length < 32) {
    problems.push('SESSION_SECRET must be set to a random value of at least 32 characters.');
  }
  const key = config.tokenEncryptionKey ? Buffer.from(config.tokenEncryptionKey, 'base64') : Buffer.alloc(0);
  if (key.length !== 32) {
    problems.push('TOKEN_ENCRYPTION_KEY must be 32 random bytes encoded as base64 (run `npm run generate-secrets`).');
  }
  if (!config.admin.passwordHash) {
    problems.push('ADMIN_PASSWORD_HASH must be set (run `npm run hash-password -- "your password"`).');
  }
  return problems;
}

export function googleConfigured(): boolean {
  return Boolean(config.google.clientId && config.google.clientSecret && config.google.redirectUri);
}
