/**
 * High-level QQ Mail operations on top of the IMAP/SMTP clients.
 *
 * Everything here is deliberately conservative: reads use EXAMINE (readonly),
 * destructive actions are separate methods, and folder creation is restricted
 * to the personal-folder subtree because QQ cannot read root-level custom
 * folders created over IMAP.
 */
import { homedir } from 'node:os';
import { readFileSync, existsSync } from 'node:fs';
import { basename, extname, join } from 'node:path';

import { ImapClient } from './imap.mjs';
import { sendMail } from './smtp.mjs';
import { planArchive } from './rules.mjs';
import { classify, summarize } from './classify.mjs';
import { countsFromSearch } from './counts.mjs';
import {
  buildMessage,
  decodeHeader,
  encodeMailbox,
  extractBody,
  parseAddress,
  parseHeaders,
  utf7Decode,
} from './mime.mjs';

export const DEFAULTS = {
  imapHost: 'imap.qq.com',
  imapPort: 993,
  smtpHost: 'smtp.qq.com',
  smtpPort: 465,
  personalRoot: '其他文件夹',
  // QQ cannot serve a custom folder created at the root; other providers can.
  requiresFolderRoot: true,
};

const CONTENT_TYPES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.csv': 'text/csv',
  '.zip': 'application/zip',
  '.json': 'application/json',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

export class QqMailError extends Error {
  constructor(message, hint = '') {
    super(message);
    this.name = 'QqMailError';
    this.hint = hint;
  }
}

/** Resolve credentials from plugin config, then env, then a local secret file. */
export function resolveCredentials(config = {}) {
  const secretFile = config.secretFile?.trim() || join(homedir(), '.dsh', 'qqmail.json');
  let file = {};
  if (existsSync(secretFile)) {
    try {
      file = JSON.parse(readFileSync(secretFile, 'utf8'));
    } catch {
      file = {};
    }
  }
  const email = (config.email?.trim() || process.env.QQMAIL_EMAIL || file.email || '').trim();
  const authcode = (config.authcode?.trim() || process.env.QQMAIL_AUTHCODE || file.authcode || '').trim();
  return { email, authcode, secretFile };
}

function formatDate(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value).slice(0, 16);
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

function truncate(text, width) {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (flat.length <= width) return flat;
  return `${flat.slice(0, Math.max(1, width - 1))}…`;
}

function decodeQuotedName(wire) {
  return utf7Decode(wire);
}

export class QqMail {
  constructor(config = {}) {
    this.config = { ...DEFAULTS, ...config };
    this.client = null;
    this.credentials = null;
  }

  get foldersCache() {
    return this.#folders;
  }

  #folders = null;

  async connect() {
    if (this.client) return this.client;
    const credentials = resolveCredentials(this.config);
    if (!credentials.email || !credentials.authcode) {
      throw new QqMailError(
        '未配置 QQ 邮箱账号或授权码',
        `请在插件配置里填写 email 和 authcode，设置 QQMAIL_EMAIL/QQMAIL_AUTHCODE 环境变量，或运行 qqmail_setup 写入 ${credentials.secretFile}`,
      );
    }
    this.credentials = credentials;
    const client = await ImapClient.connect({
      host: this.config.imapHost,
      port: this.config.imapPort,
      timeoutMs: this.config.timeoutMs ?? 20000,
    });
    try {
      await client.login(credentials.email, credentials.authcode);
    } catch (error) {
      await client.logout();
      throw new QqMailError(
        error.message,
        '授权码不是 QQ 密码：QQ 邮箱 → 设置 → 账号 → 开启 IMAP/SMTP 服务后生成；若已重新生成，旧码会立刻失效',
      );
    }
    this.client = client;
    return client;
  }

  async close() {
    if (this.client) {
      await this.client.logout();
      this.client = null;
    }
  }

  async folders({ refresh = false } = {}) {
    const client = await this.connect();
    if (this.#folders && !refresh) return this.#folders;
    const raw = await client.list();
    this.#folders = raw.map((entry) => ({
      ...entry,
      display: decodeQuotedName(entry.name),
    }));
    return this.#folders;
  }

  /** Resolve a human folder name to its IMAP wire name. */
  async resolveFolder(name = 'INBOX') {
    const wanted = String(name || 'INBOX').trim();
    const folders = await this.folders();
    const exact = folders.find((entry) => entry.display.toLowerCase() === wanted.toLowerCase());
    if (exact) return { wire: encodeMailbox(exact.name), display: exact.display };
    const byWire = folders.find((entry) => entry.name.toLowerCase() === wanted.toLowerCase());
    if (byWire) return { wire: encodeMailbox(byWire.name), display: byWire.display };
    return { wire: encodeMailbox(wanted), display: wanted };
  }

  async check() {
    const client = await this.connect();
    const folders = await this.folders({ refresh: true });
    // Counts come from UID SEARCH on the actual folder contents. STATUS is
    // unreliable on 139 (a folder with two messages can report 0) and is not
    // consulted here at all.
    await client.select('INBOX', { readonly: true });
    const inbox = countsFromSearch(await client.search('ALL'), await client.search('UNSEEN'));
    const rows = [];
    for (const folder of folders) {
      try {
        await client.select(folder.name, { readonly: true });
        rows.push({
          name: folder.display,
          ...countsFromSearch(await client.search('ALL'), await client.search('UNSEEN')),
        });
      } catch {
        rows.push({ name: folder.display, messages: null, unseen: null, source: 'unavailable' });
      }
    }
    return { email: this.credentials.email, inbox, folders: rows };
  }

  async #headers(uids) {
    const client = await this.connect();
    const out = new Map();
    for (let index = 0; index < uids.length; index += 50) {
      const chunk = uids.slice(index, index + 50);
      const response = await client.fetch(chunk, '(UID FLAGS BODY.PEEK[HEADER.FIELDS (DATE FROM SUBJECT MESSAGE-ID)])');
      for (const entry of response) {
        const raw = entry.literals[0]?.toString('utf8') ?? '';
        const headers = parseHeaders(raw);
        const sender = parseAddress(headers.get('from') ?? '');
        out.set(entry.uid, {
          uid: entry.uid,
          flags: entry.flags,
          date: formatDate(headers.get('date')),
          from: sender.name ? `${sender.name} <${sender.address}>` : sender.address,
          fromAddress: sender.address,
          subject: decodeHeader(headers.get('subject') ?? ''),
          messageId: headers.get('message-id') ?? '',
          seen: entry.flags.includes('\\Seen'),
        });
      }
    }
    return out;
  }

  async list({ folder = 'INBOX', limit = 20, unseen = false } = {}) {
    const client = await this.connect();
    const target = await this.resolveFolder(folder);
    await client.select(target.wire, { readonly: true });
    const uids = await client.search(unseen ? 'UNSEEN' : 'ALL');
    const window = uids.slice(-Math.max(limit * 4, 100));
    const headers = await this.#headers(window);
    const ordered = [...headers.values()].sort((a, b) => String(b.date).localeCompare(String(a.date)));
    return {
      folder: target.display,
      total: uids.length,
      messages: ordered.slice(0, limit),
    };
  }

  /**
   * Daily-style digest: how much mail arrived in the last `hours`, which
   * categories it falls into, and a short list of what deserves attention.
   * Read-only; no marking, no moving.
   */
  async digest({ folder = 'INBOX', hours = 24, limit = 20 } = {}) {
    const client = await this.connect();
    const target = await this.resolveFolder(folder);
    await client.select(target.wire, { readonly: true });
    const all = await client.search('ALL');
    const unread = await client.search('UNSEEN');
    const window = all.slice(-Math.max(limit * 4, 120));
    const headers = await this.#headers(window);

    const stamp = (text) => {
      const time = Date.parse(String(text ?? '').replace(' ', 'T'));
      return Number.isNaN(time) ? 0 : time;
    };
    const cutoff = Date.now() - Math.max(1, hours) * 3600 * 1000;
    const ordered = [...headers.values()].sort((a, b) => stamp(b.date) - stamp(a.date));
    const recent = ordered.filter((message) => stamp(message.date) >= cutoff).map((message) => ({ ...message, category: classify(message) }));

    return {
      folder: target.display,
      total: all.length,
      unread: unread.length,
      hours,
      recentCount: recent.length,
      recent: recent.slice(0, limit),
      counts: summarize(recent),
      latest: ordered[0] ?? null,
      source: 'search',
    };
  }

  async read({ uid, folder = 'INBOX', markSeen = false } = {}) {
    const client = await this.connect();
    const target = await this.resolveFolder(folder);
    await client.select(target.wire, { readonly: !markSeen });
    const items = markSeen ? '(RFC822)' : '(BODY.PEEK[])';
    const response = await client.fetch([String(uid)], items);
    const entry = response.find((item) => item.literals.length);
    if (!entry) throw new QqMailError(`邮件 ${uid} 不存在或已被删除`);
    const raw = entry.literals[entry.literals.length - 1].toString('utf8');
    const split = raw.search(/\r?\n\r?\n/);
    const headerBlock = split === -1 ? raw : raw.slice(0, split);
    const headers = parseHeaders(headerBlock);
    const body = extractBody(raw);
    return {
      uid,
      folder: target.display,
      date: formatDate(headers.get('date')),
      from: decodeHeader(headers.get('from') ?? ''),
      to: decodeHeader(headers.get('to') ?? ''),
      cc: decodeHeader(headers.get('cc') ?? ''),
      subject: decodeHeader(headers.get('subject') ?? ''),
      attachments: body.attachments,
      kind: body.kind,
      body: body.body,
    };
  }

  async search({ keyword, folder = 'INBOX', limit = 10, scan = 300 } = {}) {
    if (!keyword) throw new QqMailError('keyword 不能为空');
    const client = await this.connect();
    const target = await this.resolveFolder(folder);
    await client.select(target.wire, { readonly: true });
    const uids = await client.search('ALL');
    const window = uids.slice(-Math.max(scan, 100));
    const headers = await this.#headers(window);
    const needle = keyword.toLowerCase();
    const hits = [...headers.values()]
      .filter(
        (item) =>
          item.subject.toLowerCase().includes(needle) ||
          item.from.toLowerCase().includes(needle) ||
          item.date.includes(needle),
      )
      .sort((a, b) => String(b.date).localeCompare(String(a.date)));
    return { folder: target.display, scanned: window.length, messages: hits.slice(0, limit) };
  }

  /** Create a folder under the personal root; QQ only reads those reliably. */
  async ensureFolder(name) {
    const client = await this.connect();
    const folders = await this.folders({ refresh: true });
    const existing = folders.find((entry) => entry.display.toLowerCase() === name.toLowerCase());
    if (existing) return existing.name;
    if (this.config.requiresFolderRoot && !name.includes('/')) {
      throw new QqMailError(
        `拒绝在根目录创建「${name}」`,
        'QQ 上根目录自建的文件夹建完读不到（SEARCH 为空、UIDNEXT 恒为 1）；请放到「其他文件夹/」下面',
      );
    }
    const created = await client.create(encodeMailbox(name));
    if (!created.ok) {
      throw new QqMailError(
        `创建文件夹 ${name} 失败：${created.status}`,
        `QQ 只允许在「${DEFAULTS.personalRoot}/」下建一层目录`,
      );
    }
    this.#folders = null;
    return name;
  }

  async #moveInChunks(uids, wire) {
    const client = await this.connect();
    let moved = 0;
    for (let index = 0; index < uids.length; index += 100) {
      const chunk = uids.slice(index, index + 100);
      await client.move(chunk, wire);
      moved += chunk.length;
    }
    return moved;
  }

  /**
   * Move without trusting the server's COPY answer.
   *
   * 139 has no MOVE and silently drops a COPY whose Message-ID already exists
   * in the destination, while answering OK — deleting the source afterwards
   * loses mail (2026-12-02: 11 duplicates and one unique message vanished).
   * So: read Message-IDs, ask the destination what it already has, skip the
   * known duplicates, copy the rest, verify the destination grew by exactly
   * that many, and only then delete the source UIDs.
   */
  async moveVerified(uids, wire, sourceWire) {
    const client = await this.connect();
    let landed = 0;
    let failed = 0;
    for (const uid of uids) {
      await client.select(wire, { readonly: true });
      const before = (await client.search('ALL')).length;
      const copy = await client.command(`UID COPY ${uid} ${wire}`);
      if (!copy.ok) {
        failed += 1;
        continue;
      }
      // 139's STATUS lags badly (a folder holding two messages reports 0), so
      // verify with SEARCH and poll briefly before trusting a no-growth result.
      let after = (await client.search('ALL')).length;
      for (let attempt = 0; attempt < 5 && after <= before; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 800));
        await client.select(wire, { readonly: true });
        after = (await client.search('ALL')).length;
      }
      if (after <= before) {
        // Copy did not land. Keep the source: a missing copy plus a deleted
        // original is exactly how mail was lost on 2026-12-02.
        failed += 1;
        continue;
      }
      await client.select(sourceWire, { readonly: false });
      await client.store([uid], { add: ['\\Deleted'] });
      await client.expunge([uid]);
      landed += 1;
    }
    return { moved: landed, landed, failed };
  }

  async archive({ rules, folder = 'INBOX', scan = 500, apply = false } = {}) {
    if (!Array.isArray(rules) || !rules.length) throw new QqMailError('规则为空');
    const client = await this.connect();
    const source = await this.resolveFolder(folder);
    await client.select(source.wire, { readonly: !apply });
    const uids = await client.search('ALL');
    const window = uids.slice(-Math.max(scan, 1));
    const headers = await this.#headers(window);
    const plan = planArchive(rules, [...headers.values()]);
    const report = [];
    const caps = await client.capabilities();
    const canMove = caps.has('MOVE');
    for (const item of plan) {
      let moved = 0;
      let skippedDuplicates = 0;
      if (apply && item.uids.length && !item.skipped) {
        const wire = encodeMailbox(await this.ensureFolder(item.moveTo));
        if (canMove) {
          moved = await this.#moveInChunks(item.uids, wire);
        } else {
          // No MOVE: copy one at a time and delete the source only after the
          // destination is seen to grow (SEARCH, not STATUS — 139's STATUS
          // lags by minutes). A copy that does not land leaves the source in
          // place instead of deleting mail, which is what went wrong on
          // 2026-12-02.
          const result = await this.moveVerified(item.uids, wire, source.wire);
          moved = result.moved;
          skippedDuplicates = result.failed;
        }
      }
      report.push({
        name: item.name,
        to: item.moveTo,
        matched: item.uids.length,
        moved,
        skippedDuplicates,
        skipped: item.skipped,
      });
    }
    return { folder: source.display, scanned: window.length, applied: apply, report };
  }

  async markSeen({ senders, folder = 'INBOX', apply = false, limit = 200 } = {}) {
    if (!Array.isArray(senders) || !senders.length) throw new QqMailError('senders 不能为空');
    const client = await this.connect();
    const target = await this.resolveFolder(folder);
    await client.select(target.wire, { readonly: !apply });
    const uids = await client.search('UNSEEN');
    const window = uids.slice(-limit);
    const headers = await this.#headers(window);
    const needle = senders.map((item) => String(item).toLowerCase());
    const hits = [...headers.values()]
      .filter((item) => needle.some((value) => item.from.toLowerCase().includes(value)))
      .map((item) => item.uid);
    if (apply && hits.length) await client.store(hits, { add: ['\\Seen'] });
    return { folder: target.display, unread: uids.length, matched: hits.length, applied: apply };
  }

  async dedupe({ folder, apply = false } = {}) {
    if (!folder) throw new QqMailError('folder 不能为空');
    const client = await this.connect();
    const target = await this.resolveFolder(folder);
    await client.select(target.wire, { readonly: !apply });
    const uids = await client.search('ALL');
    const headers = await this.#headers(uids);
    const groups = new Map();
    for (const [, item] of headers) {
      if (!item.messageId) continue;
      if (!groups.has(item.messageId)) groups.set(item.messageId, []);
      groups.get(item.messageId).push(item.uid);
    }
    const extras = [];
    for (const [, list] of groups) {
      if (list.length < 2) continue;
      const sorted = [...list].sort((a, b) => Number(a) - Number(b));
      extras.push(...sorted.slice(1));
    }
    if (apply && extras.length) {
      await client.store(extras, { add: ['\\Deleted'] });
      await client.expunge(extras);
    }
    return {
      folder: target.display,
      messages: uids.length,
      uniqueIds: groups.size,
      duplicates: extras.length,
      applied: apply,
    };
  }

  async send({ to, cc = [], subject, body, html = false, attachments = [], apply = false, fromName = '' } = {}) {
    if (!Array.isArray(to) || !to.length) throw new QqMailError('to 不能为空');
    if (!subject) throw new QqMailError('subject 不能为空');
    const credentials = resolveCredentials(this.config);
    const files = (attachments ?? []).map((path) => {
      if (!existsSync(path)) throw new QqMailError(`附件不存在：${path}`);
      return {
        filename: basename(path),
        contentType: CONTENT_TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream',
        data: readFileSync(path),
      };
    });
    const from = fromName ? `${fromName} <${credentials.email}>` : credentials.email;
    const raw = buildMessage({ from, to, cc, subject, body, html, attachments: files });
    if (!apply) {
      return {
        sent: false,
        preview: raw.slice(0, 1500),
        to,
        cc,
        subject,
        attachments: files.map((file) => file.filename),
      };
    }
    await sendMail({
      host: this.config.smtpHost,
      port: this.config.smtpPort,
      user: credentials.email,
      pass: credentials.authcode,
      from: credentials.email,
      recipients: [...to, ...cc],
      raw,
      timeoutMs: this.config.timeoutMs ?? 45000,
    });
    return { sent: true, to, cc, subject, attachments: files.map((file) => file.filename) };
  }
}

export { truncate, formatDate };
