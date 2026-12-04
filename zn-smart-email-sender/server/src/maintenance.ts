import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { all, db, now, run } from './db.js';
import { log } from './logger.js';
import { purgeExpiredSessions } from './security/auth.js';
import { getSettings } from './settings.js';
import { deleteStoredFile } from './storage.js';

const backupDir = () => path.join(config.dataDir, 'backups');

/** Consistent online SQLite backup using VACUUM INTO, keeping the newest N copies. */
export function backupDatabase(): string {
  mkdirSync(backupDir(), { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = path.join(backupDir(), `zn-email-sender-${stamp}.sqlite`);
  db().exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  const files = readdirSync(backupDir()).filter((f) => f.endsWith('.sqlite')).sort();
  for (const old of files.slice(0, Math.max(0, files.length - config.backups.keep))) {
    rmSync(path.join(backupDir(), old), { force: true });
  }
  log.info('Database backup written', { file: path.basename(file) });
  return file;
}

export function listBackups() {
  if (!existsSync(backupDir())) return [];
  return readdirSync(backupDir())
    .filter((f) => f.endsWith('.sqlite'))
    .sort()
    .reverse()
    .map((f) => ({ name: f, size: statSync(path.join(backupDir(), f)).size, createdAt: statSync(path.join(backupDir(), f)).mtimeMs }));
}

/** Removes stored PDF files of finished campaigns older than the retention period. File names stay in history. */
export function cleanupAttachments(): number {
  const days = getSettings().attachmentRetentionDays;
  if (days <= 0) return 0;
  const cutoff = now() - days * 86_400_000;
  const rows = all<{ id: number; campaign_id: number; stored_name: string }>(
    `SELECT a.id, a.campaign_id, a.stored_name FROM attachments a JOIN campaigns c ON c.id = a.campaign_id
     WHERE a.file_purged = 0 AND c.status IN ('completed', 'completed_with_errors', 'cancelled') AND c.completed_at IS NOT NULL AND c.completed_at < ?`,
    cutoff,
  );
  for (const r of rows) {
    deleteStoredFile(r.campaign_id, r.stored_name);
    run('UPDATE attachments SET file_purged = 1 WHERE id = ?', r.id);
  }
  if (rows.length) log.info('Purged old attachment files', { count: rows.length });
  return rows.length;
}

export function startMaintenance() {
  const hourly = setInterval(() => {
    try {
      purgeExpiredSessions();
      cleanupAttachments();
    } catch (err) {
      log.error('Maintenance task failed', { err: err as Error });
    }
  }, 3600_000);
  hourly.unref();
  purgeExpiredSessions();

  if (config.backups.intervalHours > 0) {
    const last = listBackups()[0]?.createdAt ?? 0;
    const due = last + config.backups.intervalHours * 3600_000 - Date.now();
    const runBackup = () => {
      try {
        backupDatabase();
      } catch (err) {
        log.error('Database backup failed', { err: err as Error });
      }
    };
    setTimeout(runBackup, Math.max(30_000, due)).unref();
    setInterval(runBackup, config.backups.intervalHours * 3600_000).unref();
  }
}
