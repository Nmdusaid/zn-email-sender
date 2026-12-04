// HTML utilities for email bodies: allowlist sanitizer, HTML-to-text and {{variable}} merge.

const ALLOWED_TAGS = new Set([
  'p', 'br', 'div', 'span', 'b', 'strong', 'i', 'em', 'u', 's', 'strike', 'del', 'ins', 'sub', 'sup', 'small',
  'ul', 'ol', 'li', 'a', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'hr', 'pre', 'code', 'font',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'caption', 'colgroup', 'col', 'img', 'center', 'mark',
]);
const VOID_TAGS = new Set(['br', 'hr', 'img', 'col']);
const DROP_WITH_CONTENT = new Set(['script', 'style', 'iframe', 'object', 'embed', 'noscript', 'template', 'svg', 'math', 'head', 'title', 'xml', 'textarea', 'select', 'button', 'form']);

const ALLOWED_ATTRS: Record<string, Set<string>> = {
  '*': new Set(['style', 'align', 'dir', 'title']),
  a: new Set(['href', 'target', 'rel', 'name']),
  img: new Set(['src', 'alt', 'width', 'height']),
  font: new Set(['color', 'face', 'size']),
  td: new Set(['colspan', 'rowspan', 'width', 'valign', 'bgcolor']),
  th: new Set(['colspan', 'rowspan', 'width', 'valign', 'bgcolor']),
  table: new Set(['width', 'cellpadding', 'cellspacing', 'border', 'bgcolor']),
  col: new Set(['span', 'width']),
  ol: new Set(['start', 'type']),
};

const ALLOWED_CSS = new Set([
  'color', 'background-color', 'background', 'font-weight', 'font-style', 'font-size', 'font-family', 'text-decoration',
  'text-decoration-line', 'text-align', 'line-height', 'margin', 'margin-top', 'margin-bottom', 'margin-left', 'margin-right',
  'padding', 'padding-top', 'padding-bottom', 'padding-left', 'padding-right', 'border', 'border-collapse', 'border-top',
  'border-bottom', 'border-left', 'border-right', 'width', 'max-width', 'height', 'vertical-align', 'white-space',
  'list-style-type', 'text-indent', 'letter-spacing', 'display',
]);

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', colon: ':', tab: '\t', newline: '\n' };

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);?/gi, (m, ent: string) => {
    if (ent[0] === '#') {
      const code = ent[1].toLowerCase() === 'x' ? Number.parseInt(ent.slice(2), 16) : Number.parseInt(ent.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : '';
    }
    const v = NAMED[ent.toLowerCase()];
    return v ?? m;
  });
}

function safeUrl(raw: string, kind: 'href' | 'src'): string | null {
  // eslint-disable-next-line no-control-regex
  const v = decodeEntities(raw).replace(/[\u0000- \u007f-\u009f]/g, '');
  const lower = v.toLowerCase();
  if (kind === 'href') {
    if (/^(https?:|mailto:|tel:)/.test(lower)) return v;
    if (/^[a-z0-9.-]+\.[a-z]{2,}(\/|$)/.test(lower)) return `https://${v}`; // bare domain typed in the link dialog
    return null;
  }
  if (/^https:\/\//.test(lower)) return v;
  if (/^data:image\/(png|jpe?g|gif|webp);base64,/.test(lower)) return v;
  return null;
}

function sanitizeStyle(style: string): string {
  const out: string[] = [];
  for (const decl of decodeEntities(style).split(';')) {
    const idx = decl.indexOf(':');
    if (idx < 0) continue;
    const prop = decl.slice(0, idx).trim().toLowerCase();
    const value = decl.slice(idx + 1).trim();
    if (!ALLOWED_CSS.has(prop) || !value) continue;
    if (/url\s*\(|expression\s*\(|javascript:|@import|behavior|[<>]/i.test(value)) continue;
    out.push(`${prop}: ${value}`);
  }
  return out.join('; ');
}

const ATTR_RE = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

function sanitizeAttrs(tag: string, raw: string): string {
  const allowed = ALLOWED_ATTRS[tag];
  const out: string[] = [];
  let hasHref = false;
  for (const m of raw.matchAll(ATTR_RE)) {
    const name = m[1].toLowerCase();
    const value = m[2] ?? m[3] ?? m[4] ?? '';
    if (name.startsWith('on')) continue;
    if (!ALLOWED_ATTRS['*'].has(name) && !allowed?.has(name)) continue;
    let finalValue: string | null = decodeEntities(value);
    if (name === 'href') {
      finalValue = safeUrl(value, 'href');
      hasHref = finalValue !== null;
    } else if (name === 'src') {
      finalValue = safeUrl(value, 'src');
    } else if (name === 'style') {
      finalValue = sanitizeStyle(value);
      if (!finalValue) finalValue = null;
    } else if (name === 'target' || name === 'rel') {
      continue; // set below for links
    }
    if (finalValue === null) continue;
    out.push(`${name}="${escapeHtml(finalValue)}"`);
  }
  if (tag === 'a' && hasHref) out.push('target="_blank"', 'rel="noopener noreferrer"');
  return out.length ? ` ${out.join(' ')}` : '';
}

/** Allowlist-based sanitizer. Anything not explicitly allowed is removed; stray angle brackets are escaped. */
export function sanitizeHtml(input: string): string {
  const html = input.replace(/<!--[\s\S]*?-->/g, '').replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '').replace(/<![^>]*>/g, '').replace(/<\?[\s\S]*?\?>/g, '');
  const tagRe = /<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
  let out = '';
  let last = 0;
  let dropDepth = 0;
  let dropTag = '';
  const escapeText = (t: string) => t.replace(/</g, '&lt;').replace(/>/g, '&gt;');
  for (const m of html.matchAll(tagRe)) {
    const idx = m.index ?? 0;
    const text = html.slice(last, idx);
    last = idx + m[0].length;
    const closing = m[1] === '/';
    const tag = m[2].toLowerCase();
    if (dropDepth > 0) {
      if (tag === dropTag) dropDepth += closing ? -1 : 1;
      continue;
    }
    out += escapeText(text);
    if (DROP_WITH_CONTENT.has(tag)) {
      if (!closing && !/\/\s*$/.test(m[3])) {
        dropDepth = 1;
        dropTag = tag;
      }
      continue;
    }
    if (!ALLOWED_TAGS.has(tag)) continue;
    if (closing) {
      if (!VOID_TAGS.has(tag)) out += `</${tag}>`;
    } else {
      out += `<${tag}${sanitizeAttrs(tag, m[3])}>`;
    }
  }
  if (dropDepth === 0) out += escapeText(html.slice(last));
  return out;
}

export function htmlToText(html: string): string {
  let s = html;
  s = s.replace(/<a\b[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (_m, href: string, inner: string) => {
    const text = inner.replace(/<[^>]+>/g, '').trim();
    const url = decodeEntities(href);
    return text && decodeEntities(text) !== url ? `${text} (${url})` : url;
  });
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<li\b[^>]*>/gi, '\n• ');
  s = s.replace(/<\/(p|div|h[1-6]|blockquote|tr|table|ul|ol|pre)>/gi, '\n\n');
  s = s.replace(/<\/(td|th)>/gi, '\t');
  s = s.replace(/<hr\b[^>]*>/gi, '\n----------\n');
  s = s.replace(/<[^>]+>/g, '');
  s = decodeEntities(s).replace(/ /g, ' ');
  s = s.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n');
  return s.trim();
}

export const VARIABLE_RE = /\{\{\s*([^{}]+?)\s*\}\}/g;

export type MergeFields = Record<string, string>;

/** Builds the lookup used for {{variables}}: every Excel column plus Name and Email aliases. */
export function buildMergeFields(name: string, email: string, fields: Record<string, unknown>): Map<string, string> {
  const map = new Map<string, string>();
  for (const [k, v] of Object.entries(fields)) {
    map.set(normalizeVarName(k), v === null || v === undefined ? '' : String(v));
  }
  if (!map.has('name')) map.set('name', name);
  if (!map.has('email')) map.set('email', email);
  map.set('recipient name', name);
  map.set('recipient email', email);
  return map;
}

export const normalizeVarName = (k: string) => decodeEntities(k).replace(/\s+/g, ' ').trim().toLowerCase();

export function findVariables(text: string): string[] {
  const found = new Set<string>();
  for (const m of text.matchAll(VARIABLE_RE)) found.add(decodeEntities(m[1]).trim());
  return [...found];
}

export function unknownVariables(text: string, fieldNames: string[]): string[] {
  const known = new Set(['name', 'email', 'recipient name', 'recipient email', ...fieldNames.map(normalizeVarName)]);
  return findVariables(text).filter((v) => !known.has(normalizeVarName(v)));
}

/** Replaces only the variables the user typed. Values are HTML-escaped when merging into HTML. */
export function mergeVariables(text: string, fields: Map<string, string>, mode: 'html' | 'text'): string {
  return text.replace(VARIABLE_RE, (m, rawName: string) => {
    const v = fields.get(normalizeVarName(rawName));
    if (v === undefined) return m;
    return mode === 'html' ? escapeHtml(v) : v;
  });
}

export function wrapEmailHtml(bodyHtml: string): string {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div style="font-family: Arial, Helvetica, sans-serif; font-size: 14px; line-height: 1.55; color: #111111;">${bodyHtml}</div></body></html>`;
}
