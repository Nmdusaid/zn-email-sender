import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { it } from 'node:test';

it('upgrades a single-account database to multiple sender accounts without losing data', async () => {
  process.env.ENV_FILE = '/nonexistent/.env';
  const { MIGRATIONS, openDb, closeDb, all } = await import('../src/db.js');
  const dir = mkdtempSync(path.join(os.tmpdir(), 'zn-mig-'));
  const file = path.join(dir, 'db.sqlite');
  const old = new DatabaseSync(file);
  old.exec(MIGRATIONS[0]);
  old.exec('PRAGMA user_version = 1');
  old.exec(`INSERT INTO gmail_account VALUES (1, 'old@gmail.com', 'sub', 'v1.enc', 'openid email https://www.googleapis.com/auth/gmail.send', 'connected', 1, 2, NULL)`);
  old.exec(`INSERT INTO campaigns (name, status, sender_email, created_at, updated_at) VALUES ('Old', 'completed', 'old@gmail.com', 1, 1)`);
  old.exec(`INSERT INTO send_events (campaign_id, recipient_id, at, outcome) VALUES (1, 1, 5, 'submitted')`);
  old.close();
  openDb(file);
  const accounts = all<{ id: number; email: string; is_default: number }>('SELECT id, email, is_default FROM gmail_accounts');
  assert.deepEqual(accounts.map((a) => [a.email, a.is_default]), [['old@gmail.com', 1]]);
  assert.equal(all<{ sender_account_id: number }>('SELECT sender_account_id FROM campaigns')[0].sender_account_id, accounts[0].id);
  assert.equal(all<{ account_id: number }>('SELECT account_id FROM send_events')[0].account_id, accounts[0].id);
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});
