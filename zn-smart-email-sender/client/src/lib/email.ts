// Mirrors server/src/mail/validate.ts so the preview matches what the server will accept.

const LOCAL_RE = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/;
const LABEL_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;

export function normalizeEmail(raw: string): string {
  return raw.trim().replace(/^mailto:/i, '').replace(/^<|>$/g, '').trim().toLowerCase();
}

export function cleanEmailCell(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  let s = String(raw).replace(/ /g, ' ').trim();
  // "Name <email@x.com>" → email@x.com
  const angle = /<([^<>]+@[^<>]+)>/.exec(s);
  if (angle) s = angle[1];
  return s.replace(/^mailto:/i, '').trim();
}

export function isValidEmail(raw: string): boolean {
  const email = raw.trim();
  if (email.length < 6 || email.length > 254) return false;
  if (/[\s,;<>()[\]\\"]/.test(email)) return false;
  const at = email.lastIndexOf('@');
  if (at <= 0 || at !== email.indexOf('@')) return false;
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  if (local.length > 64 || !LOCAL_RE.test(local)) return false;
  const labels = domain.split('.');
  if (labels.length < 2 || !labels.every((l) => LABEL_RE.test(l))) return false;
  const tld = labels[labels.length - 1];
  return /^[A-Za-z]{2,63}$/.test(tld) || /^xn--[A-Za-z0-9-]{2,59}$/.test(tld);
}

/** Explains why an address is invalid, for the invalid-records report. */
export function invalidReason(raw: string): string {
  const e = raw.trim();
  if (/[,;]/.test(e) && e.split(/[,;]/).filter((x) => x.includes('@')).length > 1) return 'More than one email in the cell';
  if (/\s/.test(e)) return 'Contains spaces';
  if (!e.includes('@')) return 'Missing @';
  if (e.indexOf('@') !== e.lastIndexOf('@')) return 'More than one @';
  if (!/\.[A-Za-z]{2,}$/.test(e)) return 'Missing or invalid domain ending';
  return 'Invalid email format';
}
