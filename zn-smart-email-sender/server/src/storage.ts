import { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { randomToken } from './security/crypto.js';

export const attachmentsRoot = () => path.join(config.dataDir, 'attachments');

function campaignDir(campaignId: number) {
  return path.join(attachmentsRoot(), String(campaignId));
}

/** Stored names are random and never derived from user input, which rules out path traversal. */
export function storeFile(campaignId: number, data: Buffer): string {
  const dir = campaignDir(campaignId);
  mkdirSync(dir, { recursive: true });
  const stored = `${randomToken(18)}.bin`;
  writeFileSync(path.join(dir, stored), data, { mode: 0o600 });
  return stored;
}

function resolveStored(campaignId: number, stored: string) {
  if (!/^[A-Za-z0-9_-]+\.bin$/.test(stored)) throw new Error('Invalid stored file name');
  return path.join(campaignDir(campaignId), stored);
}

export function readStoredFile(campaignId: number, stored: string): Buffer {
  return readFileSync(resolveStored(campaignId, stored));
}

export function storedFileExists(campaignId: number, stored: string): boolean {
  return existsSync(resolveStored(campaignId, stored));
}

export function deleteStoredFile(campaignId: number, stored: string) {
  rmSync(resolveStored(campaignId, stored), { force: true });
}

export function deleteCampaignFiles(campaignId: number) {
  rmSync(campaignDir(campaignId), { recursive: true, force: true });
}

export function copyStoredFile(fromCampaign: number, stored: string, toCampaign: number): string {
  return storeFile(toCampaign, readStoredFile(fromCampaign, stored));
}

export function diskUsageBytes(): number {
  const root = attachmentsRoot();
  if (!existsSync(root)) return 0;
  let total = 0;
  for (const d of readdirSync(root)) {
    const dir = path.join(root, d);
    for (const f of readdirSync(dir)) total += statSync(path.join(dir, f)).size;
  }
  return total;
}

/** Strips directory parts and control characters from an uploaded file name for display purposes. */
export function cleanFileName(name: string): string {
  // eslint-disable-next-line no-control-regex
  const base = name.split(/[\\/]/).pop() ?? 'file';
  // eslint-disable-next-line no-control-regex
  const cleaned = base.replace(/[\u0000-\u001f\u007f"<>|*?:]/g, '_').trim().slice(0, 180);
  return cleaned || 'file';
}

export function looksLikePdf(buf: Buffer): boolean {
  if (buf.length < 8) return false;
  const head = buf.subarray(0, 1024).toString('latin1');
  return head.includes('%PDF-');
}
