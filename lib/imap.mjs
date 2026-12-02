/**
 * Minimal IMAP4rev1 client built on node:tls — no dependencies.
 *
 * Only the subset DSH needs for mailbox management: LOGIN, LIST, SELECT,
 * STATUS, UID SEARCH/FETCH/STORE/MOVE, CREATE, DELETE, EXPUNGE, LOGOUT.
 *
 * Design notes:
 * - Commands are serialized on one connection; every command reads lines until
 *   the tagged completion, collecting literals (`{n}\r\n<n bytes>`) as Buffers.
 * - Literal tails can themselves end in another literal marker, so the reader
 *   loops until a line stops ending in `{n}`.
 * - QQ rejects raw UTF-8 mailbox names; callers pass names already encoded by
 *   encodeMailbox() from mime.mjs.
 */
import { connect as tlsConnect } from 'node:tls';

class LineReader {
  #chunks = [];
  #size = 0;
  #socket;
  #error = null;
  #waiters = [];

  constructor(socket) {
    this.#socket = socket;
    socket.on('data', (chunk) => {
      this.#chunks.push(chunk);
      this.#size += chunk.length;
      this.#wake();
    });
    socket.on('error', (error) => {
      this.#error = error;
      this.#wake();
    });
    socket.on('close', () => {
      this.#error = this.#error ?? new Error('IMAP connection closed');
      this.#wake();
    });
  }

  #wake() {
    const waiters = this.#waiters;
    this.#waiters = [];
    for (const wake of waiters) wake();
  }

  #peek() {
    return this.#chunks[0] ?? Buffer.alloc(0);
  }

  #consume(n) {
    if (n === 0) return Buffer.alloc(0);
    const out = Buffer.allocUnsafe(n);
    let offset = 0;
    while (offset < n) {
      const head = this.#chunks[0];
      const take = Math.min(head.length, n - offset);
      head.copy(out, offset, 0, take);
      offset += take;
      this.#size -= take;
      if (take === head.length) this.#chunks.shift();
      else this.#chunks[0] = head.subarray(take);
    }
    return out;
  }

  async #waitForData() {
    if (this.#size > 0) return true;
    if (this.#error) throw this.#error;
    await new Promise((resolve) => this.#waiters.push(resolve));
    if (this.#error && this.#size === 0) throw this.#error;
    return this.#size > 0;
  }

  /** Read one CRLF-terminated line without the terminator. */
  async readLine() {
    for (;;) {
      if (!(await this.#waitForData())) throw this.#error ?? new Error('IMAP stream ended');
      const head = this.#peek();
      const idx = head.indexOf('\r\n');
      if (idx !== -1) {
        const line = this.#consume(idx).toString('utf8');
        this.#consume(2);
        return line;
      }
      if (this.#chunks.length > 1) {
        this.#chunks = [Buffer.concat(this.#chunks)];
        this.#size = this.#chunks[0].length;
      } else {
        await new Promise((resolve) => this.#waiters.push(resolve));
      }
    }
  }

  /** Read exactly n bytes (a literal payload). */
  async readBytes(n) {
    while (this.#size < n) {
      if (this.#error) throw this.#error;
      // Wait for the next chunk. Returning early because "some bytes are
      // buffered" would spin on a microtask and starve the socket's data
      // event, which hangs the whole command on any literal split across TCP
      // chunks — exactly what a 50-message batched FETCH produces.
      await new Promise((resolve) => this.#waiters.push(resolve));
      if (this.#error && this.#size < n) throw this.#error;
    }
    return this.#consume(n);
  }
}

function quote(value) {
  const text = String(value);
  // Mailbox names arriving here are already modified-UTF-7 encoded; a bare name
  // is valid and some servers (139) reject the quoted form of a name they
  // encoded themselves. Quote only when the characters require it.
  if (!/[\s"(){}%\\*]/.test(text)) return text;
  return `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/**
 * Split a UID list into runs of consecutive numbers.
 *
 * QQ's IMAP server rejects a UID FETCH/STORE/MOVE set containing a gap: it
 * answers `OK Mails not exist!` and returns nothing at all, so one missing UID
 * silently blanks the whole batch. Folder UIDs get gaps whenever messages are
 * moved or expunged, so every multi-UID command is split into contiguous runs.
 */
export function contiguousRuns(uids) {
  const numbers = uids.map((uid) => Number(uid)).filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  const runs = [];
  for (const number of numbers) {
    const current = runs[runs.length - 1];
    if (current && number === current[current.length - 1] + 1) current.push(number);
    else runs.push([number]);
  }
  return runs;
}

export class ImapError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'ImapError';
    this.status = status;
  }
}

export class ImapClient {
  #socket;
  #reader;
  #tag = 0;
  #capabilities = null;

  constructor(socket, reader) {
    this.#socket = socket;
    this.#reader = reader;
  }

  static async connect({ host, port = 993, timeoutMs = 20000 }) {
    const socket = await new Promise((resolve, reject) => {
      const sock = tlsConnect({ host, port, servername: host, rejectUnauthorized: true }, () => {
        sock.setTimeout(0);
        resolve(sock);
      });
      sock.setTimeout(timeoutMs, () => sock.destroy(new Error(`连接 ${host}:${port} 超时`)));
      sock.once('error', reject);
    });
    const client = new ImapClient(socket, new LineReader(socket));
    await client.#readGreeting();
    return client;
  }

  async #readGreeting() {
    const line = await this.#reader.readLine();
    if (!line.startsWith('* OK')) throw new ImapError(`服务器未返回 OK 问候：${line}`, 'BAD');
  }

  async command(command, { timeoutMs = 45000 } = {}) {
    const tag = `A${String(++this.#tag).padStart(4, '0')}`;
    // Nothing else guards a stalled read: the socket has no idle timeout once
    // connected, so a server that stops mid-response would hang the tool call
    // until the host cancels it with an empty error. Kill the socket instead.
    const timer = setTimeout(() => {
      this.#socket.destroy(new Error(`IMAP 命令超时（${timeoutMs}ms）：${command.split(' ')[0]}`));
    }, timeoutMs);
    try {
      this.#socket.write(`${tag} ${command}\r\n`);
      const responses = [];
      for (;;) {
        let text = await this.#reader.readLine();
        if (text.startsWith(`${tag} `)) {
          const status = text.slice(tag.length + 1);
          return { status, ok: status.toUpperCase().startsWith('OK'), responses };
        }
        const literals = [];
        const parts = [];
        for (;;) {
          const match = text.match(/\{(\d+)\}$/);
          parts.push(text.replace(/\{\d+\}$/, '').trim());
          if (!match) break;
          literals.push(await this.#reader.readBytes(Number(match[1])));
          text = await this.#reader.readLine();
        }
        // Keep the whole logical line: the first segment carries UID/FLAGS, the
        // tail after a literal is usually just ")". Dropping the first segment
        // would lose every UID.
        responses.push({ text: parts.filter(Boolean).join(' ').trim(), literals });
      }
    } finally {
      clearTimeout(timer);
    }
  }

  async login(user, pass) {
    const result = await this.command(`LOGIN ${quote(user)} ${quote(pass)}`);
    if (!result.ok) {
      throw new ImapError(
        `登录被拒：${result.status}（授权码错误、未开启 IMAP 服务，或账号被限制）`,
        result.status,
      );
    }
    return result;
  }

  async capabilities() {
    if (this.#capabilities) return this.#capabilities;
    const result = await this.command('CAPABILITY');
    const text = result.responses.map((entry) => entry.text).join(' ');
    this.#capabilities = new Set(
      (text.match(/CAPABILITY (.*)$/)?.[1] ?? '').toUpperCase().split(/\s+/).filter(Boolean),
    );
    return this.#capabilities;
  }

  async list() {
    const result = await this.command('LIST "" "*"');
    if (!result.ok) throw new ImapError(`LIST 失败：${result.status}`, result.status);
    return result.responses
      .filter((entry) => /^\* LIST /.test(entry.text))
      .map((entry) => {
        const match = entry.text.match(/^\* LIST \(([^)]*)\) ("([^"]*)"|NIL) (.+)$/);
        if (!match) return null;
        let name = match[4].trim();
        if (name.startsWith('"') && name.endsWith('"')) {
          name = name.slice(1, -1).replace(/\\(["\\])/g, '$1');
        }
        return { name, delimiter: match[3] ?? '/', flags: match[1].trim() };
      })
      .filter(Boolean);
  }

  async status(mailbox, items = '(MESSAGES UNSEEN UIDNEXT)') {
    const result = await this.command(`STATUS ${quote(mailbox)} ${items}`);
    if (!result.ok) return null;
    const text = result.responses.map((entry) => entry.text).join(' ');
    const match = text.match(/\(([^)]*)\)\s*$/);
    const values = {};
    if (match) {
      const tokens = match[1].match(/\d+/g) ?? [];
      const keys = match[1].match(/[A-Z]+/g) ?? [];
      keys.forEach((key, index) => {
        values[key] = Number(tokens[index] ?? 0);
      });
    }
    return values;
  }

  async select(mailbox, { readonly = true } = {}) {
    const command = readonly ? `EXAMINE ${quote(mailbox)}` : `SELECT ${quote(mailbox)}`;
    const result = await this.command(command);
    if (!result.ok) throw new ImapError(`无法打开文件夹 ${mailbox}：${result.status}`, result.status);
    const exists = result.responses.find((entry) => /^\* \d+ EXISTS$/.test(entry.text));
    return { exists: exists ? Number(exists.text.match(/\d+/)[0]) : 0 };
  }

  async search(criteria = 'ALL', { uid = true } = {}) {
    const result = await this.command(`${uid ? 'UID ' : ''}SEARCH ${criteria}`);
    if (!result.ok) throw new ImapError(`SEARCH 失败：${result.status}`, result.status);
    const line = result.responses.map((entry) => entry.text).find((text) => /^\* SEARCH/.test(text));
    if (!line) return [];
    return line.replace(/^\* SEARCH\s*/, '').trim().split(/\s+/).filter(Boolean);
  }

  /**
   * Fetch message data. `items` is a raw IMAP item list, e.g.
   * '(FLAGS BODY.PEEK[HEADER.FIELDS (DATE FROM SUBJECT)])'.
   * Returns [{ uid, flags, literals }] pairing the UID from the response text
   * with whatever literals the server attached.
   */
  async fetch(uids, items) {
    if (!uids.length) return [];
    const collected = [];
    for (const run of contiguousRuns(uids)) {
      for (let index = 0; index < run.length; index += 50) {
        const chunk = run.slice(index, index + 50);
        const result = await this.command(`UID FETCH ${chunk.join(',')} ${items}`);
        if (!result.ok) throw new ImapError(`FETCH 失败：${result.status}`, result.status);
        collected.push(
          ...result.responses
            .filter((entry) => /FETCH /.test(entry.text))
            .map((entry) => {
              const uid = entry.text.match(/UID (\d+)/)?.[1] ?? null;
              const flags = entry.text.match(/FLAGS \(([^)]*)\)/)?.[1] ?? '';
              return { uid, flags, literals: entry.literals };
            })
            .filter((entry) => entry.uid),
        );
      }
    }
    return collected;
  }

  async store(uids, { add = [], remove = [] } = {}) {
    if (!uids.length) return true;
    const parts = [];
    if (add.length) parts.push(`+FLAGS (${add.join(' ')})`);
    if (remove.length) parts.push(`-FLAGS (${remove.join(' ')})`);
    if (!parts.length) return true;
    for (const run of contiguousRuns(uids)) {
      const result = await this.command(`UID STORE ${run.join(',')} ${parts.join(' ')}`);
      if (!result.ok) throw new ImapError(`STORE 失败：${result.status}`, result.status);
    }
    return true;
  }

  async move(uids, mailbox) {
    if (!uids.length) return true;
    const caps = await this.capabilities();
    for (const run of contiguousRuns(uids)) {
      const set = run.join(',');
      if (caps.has('MOVE')) {
        const result = await this.command(`UID MOVE ${set} ${quote(mailbox)}`);
        if (!result.ok) throw new ImapError(`MOVE 失败：${result.status}`, result.status);
      } else {
        const copy = await this.command(`UID COPY ${set} ${quote(mailbox)}`);
        if (!copy.ok) throw new ImapError(`COPY 失败：${copy.status}`, copy.status);
        await this.store(run, { add: ['\\Deleted'] });
        await this.expunge(run);
      }
    }
    return true;
  }

  async expunge(uids = []) {
    const caps = await this.capabilities();
    const command = uids.length && caps.has('UIDPLUS')
      ? `UID EXPUNGE ${uids.join(',')}`
      : 'EXPUNGE';
    const result = await this.command(command);
    if (!result.ok) throw new ImapError(`EXPUNGE 失败：${result.status}`, result.status);
    return true;
  }

  async create(mailbox) {
    const result = await this.command(`CREATE ${quote(mailbox)}`);
    return { ok: result.ok, status: result.status };
  }

  /**
   * Does `mailbox` already hold a message with this Message-ID?
   *
   * Needed because some servers (139) silently drop a COPY whose Message-ID
   * already exists in the destination, while still answering OK. Deleting the
   * source after such a copy loses mail. Select `mailbox` before calling.
   */
  async hasMessageId(messageId) {
    if (!messageId) return false;
    const escaped = String(messageId).replace(/"/g, '');
    const result = await this.command(`UID SEARCH HEADER Message-ID "${escaped}"`);
    if (!result.ok) return false;
    const line = result.responses.map((entry) => entry.text).find((text) => /^\* SEARCH/.test(text));
    return Boolean(line && line.replace(/^\* SEARCH\s*/, '').trim());
  }

  async remove(mailbox) {
    const result = await this.command(`DELETE ${quote(mailbox)}`);
    return { ok: result.ok, status: result.status };
  }

  async logout() {
    try {
      await this.command('LOGOUT');
    } catch {
      // server may close the connection first
    }
    this.#socket.destroy();
  }
}
