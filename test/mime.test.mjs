import assert from 'node:assert/strict';

import {
  buildMessage,
  decodeHeader,
  encodeMailbox,
  extractBody,
  parseHeaders,
  utf7Decode,
  utf7Encode,
} from '../lib/mime.mjs';

// Modified UTF-7 round trips for Chinese folder names.
assert.equal(utf7Encode('已发送'), '&XfJT0ZAB-');
assert.equal(utf7Decode('&XfJT0ZAB-'), '已发送');
const folder = '其他文件夹/通知-npm';
assert.equal(utf7Decode(utf7Encode(folder)), folder);

// Wire encoding: ASCII stays bare, non-ASCII gets encoded (quoted form is fine).
assert.equal(encodeMailbox('INBOX'), 'INBOX');
assert.equal(encodeMailbox('Sent Messages'), '"Sent Messages"');
const wire = encodeMailbox(folder);
assert.ok(wire.includes('&'), 'non-ASCII mailbox must be encoded');
assert.ok(!wire.includes('其'), 'wire form must not contain raw CJK');

// RFC 2047 decoding.
assert.equal(decodeHeader('=?UTF-8?B?5L2g5aW9?='), '你好');
assert.equal(decodeHeader('plain ASCII'), 'plain ASCII');

// Header parsing unfolds continuation lines.
const headers = parseHeaders('Subject: a\r\n b\r\nFrom: Foo <foo@bar>\r\n');
assert.equal(headers.get('subject'), 'a b');
assert.equal(headers.get('from'), 'Foo <foo@bar>');

// Body extraction prefers text/plain inside a multipart message.
const raw = [
  'From: a@b.c',
  'Subject: test',
  'Content-Type: multipart/alternative; boundary="XYZ"',
  '',
  '--XYZ',
  'Content-Type: text/html; charset=UTF-8',
  '',
  '<p>Hello&nbsp;HTML</p>',
  '--XYZ',
  'Content-Type: text/plain; charset=UTF-8',
  '',
  'Hello text',
  '--XYZ--',
].join('\r\n');
const body = extractBody(raw);
assert.equal(body.kind, 'text/plain');
assert.equal(body.body.trim(), 'Hello text');

// Message building encodes the subject and keeps the body decodable.
const built = buildMessage({
  from: 'me@qq.com',
  to: ['you@example.com'],
  subject: '中文主题',
  body: '正文',
});
assert.ok(built.includes('Subject: =?UTF-8?B?'), 'non-ASCII subject must be encoded');
assert.ok(built.includes('Content-Transfer-Encoding: base64'));
const bodyPart = built.split('\r\n\r\n').pop();
assert.equal(Buffer.from(bodyPart.replace(/\s/g, ''), 'base64').toString('utf8'), '正文');

console.log('mime.test.mjs ok');
