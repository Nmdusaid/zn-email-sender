import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config } from './config.js';

export type SqlValue = string | number | bigint | null | Uint8Array;

export const MIGRATIONS: string[] = [
  // v1
  `
  CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    csrf_token TEXT NOT NULL,
    username TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL,
    ip TEXT,
    user_agent TEXT
  );

  CREATE TABLE oauth_states (
    state TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    code_verifier TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE gmail_account (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    email TEXT NOT NULL,
    google_sub TEXT,
    refresh_token_enc TEXT NOT NULL,
    scope TEXT NOT NULL,
    status TEXT NOT NULL,
    connected_at INTEGER NOT NULL,
    last_verified_at INTEGER,
    last_error TEXT
  );

  CREATE TABLE campaigns (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    subject TEXT NOT NULL DEFAULT '',
    body_html TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'draft',
    sender_email TEXT,
    source_file_name TEXT,
    column_map_json TEXT,
    import_issues_json TEXT,
    pause_reason TEXT,
    cloned_from INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    started_at INTEGER,
    completed_at INTEGER
  );
  CREATE INDEX idx_campaigns_created ON campaigns(created_at);
  CREATE INDEX idx_campaigns_status ON campaigns(status);

  CREATE TABLE recipients (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
    row_number INTEGER,
    name TEXT NOT NULL DEFAULT '',
    email TEXT NOT NULL,
    email_normalized TEXT NOT NULL,
    fields_json TEXT NOT NULL DEFAULT '{}',
    attachment_ref TEXT,
    selected INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'pending',
    attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt_at INTEGER,
    idempotency_key TEXT NOT NULL,
    gmail_message_id TEXT,
    gmail_thread_id TEXT,
    error TEXT,
    outcome_unknown INTEGER NOT NULL DEFAULT 0,
    sent_at INTEGER,
    updated_at INTEGER NOT NULL,
    UNIQUE (campaign_id, email_normalized)
  );
  CREATE INDEX idx_recipients_campaign_status ON recipients(campaign_id, status);
  CREATE INDEX idx_recipients_sent_at ON recipients(sent_at);

  CREATE TABLE attachments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('common', 'mapped')),
    original_name TEXT NOT NULL,
    stored_name TEXT NOT NULL,
    size INTEGER NOT NULL,
    mime TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    file_purged INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX idx_attachments_campaign ON attachments(campaign_id);

  CREATE TABLE send_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    campaign_id INTEGER NOT NULL,
    recipient_id INTEGER NOT NULL,
    at INTEGER NOT NULL,
    outcome TEXT NOT NULL,
    http_status INTEGER,
    detail TEXT
  );
  CREATE INDEX idx_send_events_at ON send_events(at);
  `,
  // v2: multiple Gmail sender accounts
  `
  CREATE TABLE gmail_accounts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL UNIQUE,
    google_sub TEXT,
    refresh_token_enc TEXT NOT NULL,
    scope TEXT NOT NULL,
    status TEXT NOT NULL,
    is_default INTEGER NOT NULL DEFAULT 0,
    connected_at INTEGER NOT NULL,
    last_verified_at INTEGER,
    last_error TEXT
  );
  INSERT INTO gmail_accounts (email, google_sub, refresh_token_enc, scope, status, is_default, connected_at, last_verified_at, last_error)
    SELECT email, google_sub, refresh_token_enc, scope, status, 1, connected_at, last_verified_at, last_error FROM gmail_account;
  DROP TABLE gmail_account;
  ALTER TABLE campaigns ADD COLUMN sender_account_id INTEGER;
  ALTER TABLE send_events ADD COLUMN account_id INTEGER;
  UPDATE send_events SET account_id = (SELECT id FROM gmail_accounts WHERE is_default = 1);
  UPDATE campaigns SET sender_account_id = (SELECT g.id FROM gmail_accounts g WHERE g.email = campaigns.sender_email)
    WHERE sender_email IS NOT NULL;
  CREATE INDEX idx_send_events_account_at ON send_events(account_id, at);
  `,
  // v3: campaign-wide CC recipients
  `ALTER TABLE campaigns ADD COLUMN cc_emails_json TEXT NOT NULL DEFAULT '[]';`,
];

let dbInstance: DatabaseSync | null = null;

export function openDb(file?: string): DatabaseSync {
  const dbFile = file ?? path.join(config.dataDir, 'zn-email-sender.sqlite');
  if (dbFile !== ':memory:') mkdirSync(path.dirname(dbFile), { recursive: true });
  const db = new DatabaseSync(dbFile);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  migrate(db);
  dbInstance = db;
  return db;
}

function migrate(db: DatabaseSync) {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number };
  let version = row.user_version;
  while (version < MIGRATIONS.length) {
    db.exec('BEGIN');
    try {
      db.exec(MIGRATIONS[version]);
      version += 1;
      db.exec(`PRAGMA user_version = ${version}`);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
}

export function db(): DatabaseSync {
  if (!dbInstance) throw new Error('Database not opened');
  return dbInstance;
}

export function closeDb() {
  dbInstance?.close();
  dbInstance = null;
}

export function all<T>(sql: string, ...params: SqlValue[]): T[] {
  return db().prepare(sql).all(...params) as T[];
}

export function get<T>(sql: string, ...params: SqlValue[]): T | undefined {
  return db().prepare(sql).get(...params) as T | undefined;
}

export function run(sql: string, ...params: SqlValue[]) {
  return db().prepare(sql).run(...params);
}

export function tx<T>(fn: () => T): T {
  const d = db();
  d.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    d.exec('COMMIT');
    return result;
  } catch (err) {
    d.exec('ROLLBACK');
    throw err;
  }
}

export const now = () => Date.now();
