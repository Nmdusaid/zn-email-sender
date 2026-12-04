import { config } from './config.js';
import { all, run } from './db.js';
import { badRequest } from './http.js';

export interface AppSettings {
  senderName: string;
  sendIntervalMs: number;
  dailyLimit: number;
  attachmentRetentionDays: number;
}

const defaults = (): AppSettings => ({
  senderName: 'ZN Synergies',
  sendIntervalMs: config.sending.defaultIntervalMs,
  dailyLimit: config.sending.defaultDailyLimit,
  attachmentRetentionDays: config.attachmentRetentionDays,
});

export function getSettings(): AppSettings {
  const s = defaults();
  for (const row of all<{ key: string; value: string }>('SELECT key, value FROM settings')) {
    if (row.key in s) {
      const parsed = JSON.parse(row.value) as never;
      (s as unknown as Record<string, unknown>)[row.key] = parsed;
    }
  }
  return s;
}

export function updateSettings(input: Partial<Record<keyof AppSettings, unknown>>): AppSettings {
  const next = getSettings();
  if (input.senderName !== undefined) {
    if (typeof input.senderName !== 'string' || input.senderName.length > 100) throw badRequest('Sender name must be text up to 100 characters.');
    next.senderName = input.senderName.replace(/[\r\n"<>]/g, '').trim();
  }
  if (input.sendIntervalMs !== undefined) {
    const n = Number(input.sendIntervalMs);
    if (!Number.isInteger(n) || n < 500 || n > 60_000) throw badRequest('Delay between emails must be between 500 ms and 60,000 ms.');
    next.sendIntervalMs = n;
  }
  if (input.dailyLimit !== undefined) {
    const n = Number(input.dailyLimit);
    if (!Number.isInteger(n) || n < 1 || n > config.sending.hardDailyCap) {
      throw badRequest(`Daily limit must be between 1 and ${config.sending.hardDailyCap} (Gmail's own limits apply regardless).`);
    }
    next.dailyLimit = n;
  }
  if (input.attachmentRetentionDays !== undefined) {
    const n = Number(input.attachmentRetentionDays);
    if (!Number.isInteger(n) || n < 0 || n > 3650) throw badRequest('Attachment retention must be between 0 and 3650 days (0 keeps files forever).');
    next.attachmentRetentionDays = n;
  }
  for (const [k, v] of Object.entries(next)) {
    run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', k, JSON.stringify(v));
  }
  return next;
}
