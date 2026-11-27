/**
 * MIME helpers: modified UTF-7 mailbox names (RFC 3501 §5.1.3), RFC 2047
 * header decoding, plain-text body extraction, and message building.
 */

/* ------------------------------------------------------------ UTF-7 (mailbox) */

/** Decode a modified-UTF-7 name into JavaScript text. */
export function utf7Decode(raw) {
  if (!raw) return '';
  let out = '';
  let index = 0;
  while (index < raw.length) {
    const char = raw[index];
    if (char !== '&') {
      out += char;
      index += 1;
      continue;
    }
    const end = raw.indexOf('-', index);
    if (end === -1) {
      out += raw.slice(index);
      break;
    }
    if (end === index + 1) {
      out += '&';
      index = end + 1;
      continue;
    }
    const encoded = raw.slice(index + 1, end).replace(/,/g, '/');
    const padded = encoded + '='.repeat((4 - (encoded.length % 4)) % 4);
    const bytes = Buffer.from(padded, 'base64');
    // bytes are UTF-16BE
    const swapped = Buffer.alloc(bytes.length);
    for (let i = 0; i + 1 < bytes.length; i += 2) {
      swapped[i] = bytes[i + 1];
      swapped[i + 1] = bytes[i];
    }
    out += swapped.toString('utf16le');
    index = end + 1;
  }
  return out;
}

/** Encode JavaScript text into modified UTF-7 for IMAP mailbox names. */
export function utf7Encode(text) {
  let out = '';
  let buffer = '';
  const flush = () => {
    if (!buffer) return;
    const bytes = Buffer.from(buffer, 'utf16le');
    const swapped = Buffer.alloc(bytes.length);
    for (let i = 0; i + 1 < bytes.length; i += 2) {
      swapped[i] = bytes[i + 1];
      swapped[i + 1] = bytes[i];
    }
    out += `&${swapped.toString('base64').replace(/=+$/, '').replace(/\//g, ',')}-`;
    buffer = '';
  };
  for (const char of text) {
    const code = char.codePointAt(0);
    if (code >= 0x20 && code <= 0x7e && char !== '&') {
      flush();
      out += char;
    } else {
      buffer += char;
    }
  }
  flush();
  return out;
}

/** Wire form of a mailbox name: modified UTF-7, quoted only when required. */
export function encodeMailbox(name) {
  const ascii = /^[\x20-\x7e]*$/.test(name);
  const wire = ascii ? name : utf7Encode(name);
  // `&`, `-`, `,`, `/`, `.` and alphanumerics are safe unquoted; QQ rejects
  // SELECT on a quoted name it did not quote itself.
  if (/[\s"(){}%\\*]/.test(wire)) {
    return `"${wire.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  }
  return wire;
}

/* ------------------------------------------------------------- header decoding */

/** Decode RFC 2047 encoded words such as `=?UTF-8?B?...?=`. */
export function decodeHeader(value) {
  if (!value) return '';
  return String(value)
    .replace(/\?=\s+=\?/g, '?==?')
    .replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g, (_, charset, encoding, payload) => {
      try {
        let bytes;
        if (encoding.toUpperCase() === 'B') {
          bytes = Buffer.from(payload, 'base64');
        } else {
          const text = payload.replace(/_/g, ' ');
          const decoded = [];
          for (let i = 0; i < text.length; i += 1) {
            if (text[i] === '=') {
              decoded.push(Number.parseInt(text.slice(i + 1, i + 3), 16));
              i += 2;
            } else {
              decoded.push(text.charCodeAt(i));
            }
          }
          bytes = Buffer.from(decoded);
        }
        const label = String(charset).toLowerCase();
        if (label === 'utf-8' || label === 'utf8') return bytes.toString('utf8');
        if (label === 'gb2312' || label === 'gbk' || label === 'gb18030') {
          // Node cannot decode GBK natively; fall back to latin1-ish text rather
          // than throwing. Modern QQ mail is UTF-8.
          return bytes.toString('utf8').replace(/\uFFFD/g, '');
        }
        return bytes.toString('utf8');
      } catch {
        return payload;
      }
    })
    .trim();
}

/** Parse `Name <addr@host>` into its parts. */
export function parseAddress(value) {
  const text = decodeHeader(value);
  const match = text.match(/<([^>]+)>/);
  return {
    name: text.replace(/<[^>]*>/, '').replace(/"/g, '').trim(),
    address: match ? match[1].trim() : text.trim(),
  };
}

/* -------------------------------------------------------------- header parsing */

/** Parse a raw header block into a case-insensitive map of first values. */
export function parseHeaders(raw) {
  const headers = new Map();
  const unfolded = String(raw).replace(/\r\n[ \t]+/g, ' ');
  for (const line of unfolded.split(/\r?\n/)) {
    const index = line.indexOf(':');
    if (index <= 0) continue;
    const key = line.slice(0, index).trim().toLowerCase();
    const value = line.slice(index + 1).trim();
    if (!headers.has(key)) headers.set(key, value);
  }
  return headers;
}

/* ------------------------------------------------------------ body extraction */

function decodeQuotedPrintable(input) {
  const text = input.replace(/=\r?\n/g, '');
  const bytes = [];
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (char === '=') {
      bytes.push(Number.parseInt(text.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      bytes.push(char.charCodeAt(0));
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

export function stripHtml(html) {
  return String(html)
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/p>|<\/div>|<\/tr>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;?/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Walk a raw MIME message and return its readable text plus a body kind.
 * Prefers text/plain, falls back to stripped text/html. Attachments are skipped.
 */
export function extractBody(raw) {
  const text = String(raw);
  const headerEnd = text.search(/\r?\n\r?\n/);
  if (headerEnd === -1) return { body: text.trim(), kind: 'raw', attachments: [] };
  const headerBlock = text.slice(0, headerEnd);
  const headers = parseHeaders(headerBlock);
  const contentType = headers.get('content-type') ?? 'text/plain';
  const boundary = contentType.match(/boundary="?([^";]+)"?/i)?.[1];

  if (boundary) {
    const parts = text.split(`--${boundary}`);
    const attachments = [];
    const bodies = [];
    for (const part of parts.slice(1)) {
      if (part.startsWith('--')) break;
      const split = part.search(/\r?\n\r?\n/);
      if (split === -1) continue;
      const partRaw = part.slice(split + 2);
      const partHeaders = parseHeaders(part.slice(0, split));
      const disposition = (partHeaders.get('content-disposition') ?? '').toLowerCase();
      const filename = partHeaders.get('content-disposition')?.match(/filename="?([^";]+)"?/i)?.[1];
      if (filename) attachments.push(decodeHeader(filename));
      if (disposition.includes('attachment')) continue;
      const partType = partHeaders.get('content-type') ?? 'text/plain';
      const encoding = (partHeaders.get('content-transfer-encoding') ?? '').toLowerCase();
      let decoded = partRaw;
      if (encoding === 'base64') {
        decoded = Buffer.from(partRaw.replace(/\s/g, ''), 'base64').toString('utf8');
      } else if (encoding === 'quoted-printable') {
        decoded = decodeQuotedPrintable(partRaw);
      }
      if (partType.includes('text/plain')) bodies.unshift({ body: decoded.trim(), kind: 'text/plain' });
      else if (partType.includes('text/html')) bodies.push({ body: stripHtml(decoded), kind: 'text/html' });
    }
    const pick = bodies[0];
    return pick ? { ...pick, attachments } : { body: '（无正文）', kind: 'empty', attachments };
  }

  const bodyRaw = text.slice(headerEnd + 2);
  const encoding = (headers.get('content-transfer-encoding') ?? '').toLowerCase();
  let decoded = bodyRaw;
  if (encoding === 'base64') decoded = Buffer.from(bodyRaw.replace(/\s/g, ''), 'base64').toString('utf8');
  else if (encoding === 'quoted-printable') decoded = decodeQuotedPrintable(bodyRaw);
  if (contentType.includes('text/html')) return { body: stripHtml(decoded), kind: 'text/html', attachments: [] };
  return { body: decoded.trim(), kind: 'text/plain', attachments: [] };
}

/* ------------------------------------------------------------ message building */

function encodeHeaderValue(value) {
  const text = String(value ?? '');
  if (/^[\x20-\x7e]*$/.test(text)) return text;
  return `=?UTF-8?B?${Buffer.from(text, 'utf8').toString('base64')}?=`;
}

function foldHeaderLine(name, value) {
  const line = `${name}: ${value}`;
  if (line.length <= 76) return line;
  const chunks = [];
  let rest = line;
  while (rest.length > 76) {
    let cut = rest.lastIndexOf(' ', 76);
    if (cut <= 0) cut = 76;
    chunks.push(rest.slice(0, cut));
    rest = ` ${rest.slice(cut).trimStart()}`;
  }
  chunks.push(rest);
  return chunks.join('\r\n');
}

/**
 * Build a simple text (or HTML) message with optional attachments.
 * Attachments are base64 encoded; no external dependencies.
 */
export function buildMessage({ from, to, cc = [], subject, body, html = false, attachments = [] }) {
  const boundary = `dsh-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const lines = [
    `From: ${from}`,
    `To: ${to.join(', ')}`,
    ...(cc.length ? [`Cc: ${cc.join(', ')}`] : []),
    foldHeaderLine('Subject', encodeHeaderValue(subject)),
    `Date: ${new Date().toUTCString()}`,
    'MIME-Version: 1.0',
  ];

  if (!attachments.length) {
    lines.push(`Content-Type: text/${html ? 'html' : 'plain'}; charset=UTF-8`);
    lines.push('Content-Transfer-Encoding: base64');
    lines.push('', Buffer.from(String(body ?? ''), 'utf8').toString('base64').replace(/(.{76})/g, '$1\r\n'));
    return lines.join('\r\n');
  }

  lines.push(`Content-Type: multipart/mixed; boundary="${boundary}"`);
  lines.push('', `--${boundary}`);
  lines.push(`Content-Type: text/${html ? 'html' : 'plain'}; charset=UTF-8`);
  lines.push('Content-Transfer-Encoding: base64');
  lines.push('', Buffer.from(String(body ?? ''), 'utf8').toString('base64').replace(/(.{76})/g, '$1\r\n'));
  lines.push('', `--${boundary}`);
  for (const item of attachments) {
    const name = encodeHeaderValue(item.filename);
    lines.push(`Content-Type: ${item.contentType}; name="${name}"`);
    lines.push('Content-Transfer-Encoding: base64');
    lines.push(`Content-Disposition: attachment; filename="${name}"`);
    lines.push('', item.data.toString('base64').replace(/(.{76})/g, '$1\r\n'));
    lines.push('', `--${boundary}`);
  }
  lines[lines.length - 1] = `${lines[lines.length - 1]}--`;
  return lines.join('\r\n');
}
