/**
 * Worker entry for the QQ Mail tools.
 *
 * The tools spawn this file instead of touching sockets in the DSH host: the
 * host process can cancel long-running in-process calls, which surfaced as an
 * empty error. Running the IMAP/SMTP work in a plain Node child keeps the host
 * event loop free and makes failures reportable.
 *
 * Protocol: one JSON object on stdin, one JSON object on stdout.
 *   in : { config: {...}, op: 'check', params: {...} }
 *   out: { ok: true, data: ... } | { ok: false, error: { message, hint, code } }
 */
import { QqMail } from './qqmail.mjs';

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  input += chunk;
});
process.stdin.on('end', async () => {
  let request;
  try {
    request = JSON.parse(input);
  } catch (error) {
    process.stdout.write(JSON.stringify({ ok: false, error: { message: `worker 输入不是合法 JSON：${error.message}` } }));
    return;
  }
  const mail = new QqMail(request.config ?? {});
  try {
    const operation = request.op;
    if (typeof mail[operation] !== 'function' || operation.startsWith('#')) {
      throw new Error(`未知操作：${operation}`);
    }
    const data = await mail[operation](request.params ?? {});
    process.stdout.write(JSON.stringify({ ok: true, data }));
  } catch (error) {
    process.stdout.write(
      JSON.stringify({
        ok: false,
        error: {
          message: error?.message ?? String(error),
          hint: error?.hint ?? '',
          code: error?.code ?? '',
        },
      }),
    );
  } finally {
    await mail.close().catch(() => {});
  }
});
