/**
 * Minimal SMTP client over implicit TLS (node:tls), AUTH LOGIN only.
 * QQ Mail expects the 16-character authorization code as the password.
 */
import { connect as tlsConnect } from 'node:tls';

class Reader {
  #chunks = [];
  #socket;
  #error = null;
  #waiters = [];

  constructor(socket) {
    this.#socket = socket;
    socket.on('data', (chunk) => {
      this.#chunks.push(chunk);
      this.#wake();
    });
    socket.on('error', (error) => {
      this.#error = error;
      this.#wake();
    });
    socket.on('close', () => {
      this.#error = this.#error ?? new Error('SMTP connection closed');
      this.#wake();
    });
  }

  #wake() {
    const waiters = this.#waiters;
    this.#waiters = [];
    for (const wake of waiters) wake();
  }

  async readLine() {
    for (;;) {
      const data = Buffer.concat(this.#chunks);
      const index = data.indexOf('\r\n');
      if (index !== -1) {
        this.#chunks = [data.subarray(index + 2)];
        return data.subarray(0, index).toString('utf8');
      }
      if (this.#error) throw this.#error;
      await new Promise((resolve) => this.#waiters.push(resolve));
    }
  }
}

export class SmtpError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'SmtpError';
    this.code = code;
  }
}

export async function sendMail({ host, port = 465, user, pass, from, recipients, raw, timeoutMs = 45000 }) {
  const socket = await new Promise((resolve, reject) => {
    const sock = tlsConnect({ host, port, servername: host }, () => resolve(sock));
    sock.setTimeout(timeoutMs, () => sock.destroy(new Error(`连接 ${host}:${port} 超时`)));
    sock.once('error', reject);
  });
  const reader = new Reader(socket);
  const write = (line) => socket.write(`${line}\r\n`);

  const expect = async (expected) => {
    for (;;) {
      const line = await reader.readLine();
      const code = Number(line.slice(0, 3));
      if (line[3] === '-') continue; // multi-line response continues
      if (!expected.includes(code)) throw new SmtpError(`SMTP ${code}：${line.slice(4)}`, code);
      return { code, text: line.slice(4) };
    }
  };

  try {
    await expect([220]);
    write('EHLO dsh-qqmail');
    const ehlo = await expect([250]);
    const authLine = `${ehlo.code} ${ehlo.text}`;
    void authLine;

    write('AUTH LOGIN');
    await expect([334]);
    write(Buffer.from(user, 'utf8').toString('base64'));
    await expect([334]);
    write(Buffer.from(pass, 'utf8').toString('base64'));
    await expect([235]);

    write(`MAIL FROM:<${from}>`);
    await expect([250]);
    for (const address of recipients) {
      write(`RCPT TO:<${address}>`);
      const result = await expect([250, 251]);
      void result;
    }
    write('DATA');
    await expect([354]);
    const stuffed = raw.replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..');
    socket.write(`${stuffed}\r\n.\r\n`);
    await expect([250]);
    write('QUIT');
    return { ok: true };
  } finally {
    try {
      socket.end();
    } catch {
      // ignore
    }
  }
}
