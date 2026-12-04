import { randomBytes } from 'node:crypto';
import { headerSafe } from './validate.js';

export interface MimeAttachment {
  filename: string;
  contentType: string;
  content: Buffer;
}

export interface MimeMessage {
  from: { email: string; name?: string };
  to: { email: string; name?: string };
  cc?: string[];
  subject: string;
  html: string;
  text: string;
  attachments: MimeAttachment[];
  messageId: string; // without angle brackets
  headers?: Record<string, string>;
}

const isAscii = (s: string) => /^[\x20-\x7e]*$/.test(s);

/** RFC 2047 encoded-words, split so each line stays short and multibyte characters are never cut. */
export function encodeHeaderWords(value: string): string {
  const clean = headerSafe(value);
  if (isAscii(clean) && clean.length <= 900) return clean;
  const chunks: string[] = [];
  let current = '';
  for (const ch of clean) {
    if (Buffer.byteLength(current + ch, 'utf8') > 42) {
      chunks.push(current);
      current = '';
    }
    current += ch;
  }
  if (current) chunks.push(current);
  return chunks.map((c) => `=?UTF-8?B?${Buffer.from(c, 'utf8').toString('base64')}?=`).join('\r\n ');
}

function formatAddress(addr: { email: string; name?: string }): string {
  const email = headerSafe(addr.email);
  const name = addr.name ? headerSafe(addr.name) : '';
  if (!name) return email;
  if (isAscii(name)) return `"${name.replace(/["\\]/g, '\\$&')}" <${email}>`;
  return `${encodeHeaderWords(name)} <${email}>`;
}

function base64Lines(buf: Buffer): string {
  const b64 = buf.toString('base64');
  const lines: string[] = [];
  for (let i = 0; i < b64.length; i += 76) lines.push(b64.slice(i, i + 76));
  return lines.join('\r\n');
}

function filenameParams(filename: string): string {
  const safe = headerSafe(filename).replace(/["\\]/g, '_');
  if (isAscii(safe)) return `filename="${safe}"`;
  const ascii = safe.replace(/[^\x20-\x7e]/g, '_');
  return `filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(safe)}`;
}

function contentTypeName(filename: string): string {
  const safe = headerSafe(filename).replace(/["\\]/g, '_');
  return isAscii(safe) ? `name="${safe}"` : `name="${encodeHeaderWords(safe)}"`;
}

const boundary = (tag: string) => `----=_ZN_${tag}_${randomBytes(12).toString('hex')}`;

/** Builds a complete RFC 5322 message addressed to exactly one recipient. CC headers are included only when configured; BCC headers are never produced. */
export function buildMime(msg: MimeMessage): Buffer {
  const altBoundary = boundary('alt');
  const headers: string[] = [
    `From: ${formatAddress(msg.from)}`,
    `To: ${formatAddress(msg.to)}`,
    ...(msg.cc?.length ? [`Cc: ${msg.cc.map((email) => formatAddress({ email })).join(', ')}`] : []),
    `Subject: ${encodeHeaderWords(msg.subject)}`,
    `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${headerSafe(msg.messageId)}>`,
    'MIME-Version: 1.0',
  ];
  for (const [k, v] of Object.entries(msg.headers ?? {})) {
    if (/^(to|cc|bcc|from|subject)$/i.test(k)) continue;
    headers.push(`${headerSafe(k).replace(/[^A-Za-z0-9-]/g, '')}: ${headerSafe(v)}`);
  }

  const alternative = [
    `--${altBoundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    base64Lines(Buffer.from(msg.text, 'utf8')),
    `--${altBoundary}`,
    'Content-Type: text/html; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    base64Lines(Buffer.from(msg.html, 'utf8')),
    `--${altBoundary}--`,
    '',
  ].join('\r\n');

  let body: string;
  if (msg.attachments.length === 0) {
    headers.push(`Content-Type: multipart/alternative; boundary="${altBoundary}"`);
    body = alternative;
  } else {
    const mixedBoundary = boundary('mix');
    headers.push(`Content-Type: multipart/mixed; boundary="${mixedBoundary}"`);
    const parts: string[] = [`--${mixedBoundary}`, `Content-Type: multipart/alternative; boundary="${altBoundary}"`, '', alternative];
    for (const a of msg.attachments) {
      parts.push(
        `--${mixedBoundary}`,
        `Content-Type: ${headerSafe(a.contentType)}; ${contentTypeName(a.filename)}`,
        `Content-Disposition: attachment; ${filenameParams(a.filename)}`,
        'Content-Transfer-Encoding: base64',
        '',
        base64Lines(a.content),
      );
    }
    parts.push(`--${mixedBoundary}--`, '');
    body = parts.join('\r\n');
  }
  return Buffer.from(`${headers.join('\r\n')}\r\n\r\n${body}`, 'utf8');
}
