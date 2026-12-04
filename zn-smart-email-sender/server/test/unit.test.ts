import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildMergeFields, htmlToText, mergeVariables, sanitizeHtml, unknownVariables } from '../src/mail/html.js';
import { buildMime, encodeHeaderWords } from '../src/mail/mime.js';
import { headerSafe, isValidEmail } from '../src/mail/validate.js';

describe('email validation', () => {
  it('accepts normal addresses and rejects malformed ones', () => {
    for (const ok of ['abc@gmail.com', 'first.last+tag@sub.example.co.in', "o'neil@example.org"]) assert.ok(isValidEmail(ok), ok);
    for (const bad of ['', 'abc', 'abc@', '@gmail.com', 'a b@gmail.com', 'a@@gmail.com', 'a..b@gmail.com', 'abc@gmail', 'abc@gmail.c', 'a@-x.com', 'a,b@x.com']) {
      assert.ok(!isValidEmail(bad), bad);
    }
  });
  it('strips header injection characters', () => {
    assert.equal(headerSafe('Hello\r\nBcc: evil@x.com'), 'Hello Bcc: evil@x.com');
  });
});

describe('MIME builder', () => {
  it('encodes non-ASCII subjects and file names and omits CC/BCC when not configured', () => {
    const raw = buildMime({
      from: { email: 'me@x.com', name: 'ZN Synergies' },
      to: { email: 'you@y.com', name: 'Société Générale' },
      subject: 'Devis – prix spécial ₹ 2026\r\nBcc: attacker@z.com',
      html: '<p>Hi</p>',
      text: 'Hi',
      messageId: 'abc@x.com',
      attachments: [{ filename: 'Quotation ₹.pdf', contentType: 'application/pdf', content: Buffer.from('%PDF-1.4') }],
    }).toString();
    assert.doesNotMatch(raw, /^Bcc:/im);
    assert.match(raw, /^Subject: =\?UTF-8\?B\?/m);
    assert.match(raw, /filename\*=UTF-8''Quotation%20%E2%82%B9\.pdf/);
    assert.match(raw, /^To: =\?UTF-8\?B\?.*<you@y.com>$/m);
    assert.match(raw, /Content-Type: multipart\/mixed/);
  });
  it('adds all configured CC addresses to each message without adding BCC', () => {
    const raw = buildMime({
      from: { email: 'sender@znsynergies.com' },
      to: { email: 'customer@example.com' },
      cc: ['manager@znsynergies.com', 'accounts@znsynergies.com'],
      subject: 'Business introduction',
      html: '<p>Hello</p>',
      text: 'Hello',
      messageId: 'cc-test@znsynergies.com',
      attachments: [],
    }).toString();
    assert.match(raw, /^Cc: manager@znsynergies\.com, accounts@znsynergies\.com$/m);
    assert.doesNotMatch(raw, /^Bcc:/im);
  });
  it('splits long encoded subjects into short words', () => {
    const enc = encodeHeaderWords('ü'.repeat(200));
    for (const line of enc.split('\r\n')) assert.ok(line.length <= 76, line);
  });
});

describe('HTML handling', () => {
  it('sanitizes dangerous markup', () => {
    const out = sanitizeHtml('<p style="color:red;background:url(x)">a<img src=x onerror=alert(1)><scr<script>x</script>ipt>alert(1)</script><iframe src="//x"></iframe><a href="jav&#x61;script:alert(1)">x</a></p>');
    assert.doesNotMatch(out, /<script|onerror|<iframe|javascript|url\(/i);
    assert.match(out, /style="color: red"/);
  });
  it('merges only variables the user typed, escaping values', () => {
    const f = buildMergeFields('A & B', 'a@b.com', { 'Company Name': 'A & B <Ltd>' });
    assert.equal(mergeVariables('<p>{{ company name }} / {{Email}}</p>', f, 'html'), '<p>A &amp; B &lt;Ltd&gt; / a@b.com</p>');
    assert.equal(mergeVariables('Hello', f, 'text'), 'Hello');
    assert.deepEqual(unknownVariables('{{Company Name}} {{Price}}', ['Company Name']), ['Price']);
  });
  it('produces a readable plain-text alternative', () => {
    assert.equal(htmlToText('<p>Hi <b>there</b></p><ul><li>One</li></ul><p><a href="https://x.com">site</a></p>'), 'Hi there\n\n• One\n\nsite (https://x.com)');
  });
});
