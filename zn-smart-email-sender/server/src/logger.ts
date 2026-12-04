// Minimal structured logger that redacts anything that looks like a secret.

const SECRET_KEYS = /token|secret|password|authorization|cookie|^code$|^key$|apikey/i;
const TOKEN_LIKE = /(ya29\.[\w-]+|1\/\/[\w-]{20,}|Bearer\s+[\w.-]+|GOCSPX-[\w-]+)/g;

function redact(value: unknown, depth = 0): unknown {
  if (depth > 5) return '[depth]';
  if (typeof value === 'string') return value.replace(TOKEN_LIKE, '[redacted]');
  if (value instanceof Error) {
    return { name: value.name, message: redact(value.message, depth + 1) };
  }
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = SECRET_KEYS.test(k) && typeof v !== 'number' && typeof v !== 'boolean' ? '[redacted]' : redact(v, depth + 1);
    }
    return out;
  }
  return value;
}

type Level = 'debug' | 'info' | 'warn' | 'error';

function write(level: Level, msg: string, meta?: Record<string, unknown>) {
  if (level === 'debug' && process.env.LOG_LEVEL !== 'debug') return;
  const line = {
    time: new Date().toISOString(),
    level,
    msg: redact(msg),
    ...(meta ? (redact(meta) as Record<string, unknown>) : {}),
  };
  const out = JSON.stringify(line);
  if (level === 'error' || level === 'warn') console.error(out);
  else console.log(out);
}

export const log = {
  debug: (msg: string, meta?: Record<string, unknown>) => write('debug', msg, meta),
  info: (msg: string, meta?: Record<string, unknown>) => write('info', msg, meta),
  warn: (msg: string, meta?: Record<string, unknown>) => write('warn', msg, meta),
  error: (msg: string, meta?: Record<string, unknown>) => write('error', msg, meta),
};

export { redact };
