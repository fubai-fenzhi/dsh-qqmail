import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { truncate } from './lib/qqmail.mjs';
import { SKILL_REGISTRATION } from './lib/skill.mjs';

export const name = 'dsh-qqmail';
export const inject = ['tools'];

const WORKER = fileURLToPath(new URL('./lib/cli.mjs', import.meta.url));
const WORKER_TIMEOUT_MS = 120000;

const textOutput = {
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['text'],
    properties: { text: { type: 'string' } },
  },
  render: (_args, value) => [{ type: 'text', text: value.text }],
};

const present = (title) => (args) => ({ card: 'generic', title, kind: 'other', rawInput: args });

function objectSchema(properties, required = []) {
  return { type: 'object', additionalProperties: false, properties, required };
}

function normalizeConfig(config) {
  const source = config && typeof config === 'object' ? config : {};
  const text = (value) => (typeof value === 'string' && value.trim() ? value.trim() : undefined);
  return {
    email: text(source.email),
    authcode: text(source.authcode),
    secretFile: text(source.secretFile),
    imapHost: text(source.imapHost),
    smtpHost: text(source.smtpHost),
    imapPort: Number.isInteger(source.imapPort) ? source.imapPort : undefined,
    smtpPort: Number.isInteger(source.smtpPort) ? source.smtpPort : undefined,
    timeoutMs: Number.isInteger(source.timeoutMs) ? source.timeoutMs : undefined,
  };
}

/**
 * Run one mailbox operation in a Node child process.
 *
 * Doing IMAP/SMTP in the DSH host made long calls cancel silently (an empty
 * error, no stack). A short-lived child keeps the host responsive and turns
 * every failure into a readable message. Credentials travel over stdin, never
 * through argv or the environment.
 */
function callTool(config, op, params = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [WORKER], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`邮箱操作超时（${WORKER_TIMEOUT_MS / 1000}s）：${op}`));
    }, WORKER_TIMEOUT_MS);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(new Error(`无法启动邮箱子进程：${error.message}`));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (!stdout.trim()) {
        reject(new Error(stderr.trim() || `邮箱子进程退出（code ${code}），没有输出`));
        return;
      }
      let payload;
      try {
        payload = JSON.parse(stdout);
      } catch {
        reject(new Error(`邮箱子进程输出无法解析：${stdout.slice(0, 300)}`));
        return;
      }
      if (!payload.ok) {
        const message = payload.error?.message || '未知错误';
        const hint = payload.error?.hint ? `\n提示：${payload.error.hint}` : '';
        reject(new Error(`${message}${hint}`));
        return;
      }
      resolve(payload.data);
    });
    child.stdin.end(JSON.stringify({ config: normalizeConfig(config), op, params }));
  });
}

function formatMessages(messages) {
  return messages
    .map(
      (item) =>
        `${String(item.uid).padStart(6)}  ${item.date.padEnd(16)}  ${truncate(item.from, 28).padEnd(28)}  ${truncate(
          item.subject,
          56,
        )}`,
    )
    .join('\n');
}

export function apply(ctx, config) {
  ctx.tools.register({
    name: 'qqmail_check',
    description:
      'Verify QQ Mail IMAP login and report inbox counts plus every folder with its message and unread counts. Run this first; it is read-only.',
    parameters: objectSchema({}),
    output: textOutput,
    async execute() {
      const result = await callTool(config, 'check');
      return {
        text: [
          `登录成功：${result.email}`,
          `收件箱：${result.inbox.messages} 封，未读 ${result.inbox.unseen} 封`,
          '文件夹：',
          ...result.folders.map(
            (folder) => `  ${folder.name.padEnd(26)} ${String(folder.messages).padStart(4)} 封  未读 ${folder.unseen}`,
          ),
        ].join('\n'),
      };
    },
    presentCall: present('检查 QQ 邮箱'),
  });

  ctx.tools.register({
    name: 'qqmail_list',
    description:
      'List recent messages in a QQ Mail folder, newest first by Date header. Read-only. Use folder "INBOX" by default; unread-only with unseen=true.',
    parameters: objectSchema({
      folder: { type: 'string', description: 'Folder name as shown in qqmail_check, e.g. INBOX or 其他文件夹/通知-npm.' },
      limit: { type: 'integer', description: 'How many messages to show (default 20).' },
      unseen: { type: 'boolean', description: 'Only unread messages.' },
    }),
    output: textOutput,
    async execute(args) {
      const result = await callTool(config, 'list', {
        folder: args.folder ?? 'INBOX',
        limit: args.limit ?? 20,
        unseen: Boolean(args.unseen),
      });
      const header = `# ${result.folder}  匹配 ${result.total} 封（显示 ${result.messages.length}）`;
      if (!result.messages.length) return { text: `${header}\n（没有邮件）` };
      return { text: `${header}\n${formatMessages(result.messages)}` };
    },
    presentCall: present('列出邮件'),
  });

  ctx.tools.register({
    name: 'qqmail_read',
    description:
      'Read one message by UID. Read-only unless markSeen=true. Returns headers, attachment names, and the text body (HTML is converted to text).',
    parameters: objectSchema(
      {
        uid: { type: 'string', description: 'Message UID from qqmail_list.' },
        folder: { type: 'string', description: 'Folder name; default INBOX.' },
        markSeen: { type: 'boolean', description: 'Mark the message as read (default false).' },
      },
      ['uid'],
    ),
    output: textOutput,
    async execute(args) {
      const message = await callTool(config, 'read', {
        uid: String(args.uid),
        folder: args.folder ?? 'INBOX',
        markSeen: Boolean(args.markSeen),
      });
      return {
        text: [
          `UID      : ${message.uid}`,
          `日期     : ${message.date}`,
          `发件人   : ${message.from}`,
          `收件人   : ${truncate(message.to, 80)}`,
          ...(message.cc ? [`抄送     : ${truncate(message.cc, 80)}`] : []),
          `主题     : ${message.subject}`,
          ...(message.attachments.length ? [`附件     : ${message.attachments.join(', ')}`] : []),
          '-'.repeat(60),
          message.body,
        ].join('\n'),
      };
    },
    presentCall: present('读邮件'),
  });

  ctx.tools.register({
    name: 'qqmail_search',
    description:
      'Search subject, sender and date within the newest N messages of a folder (QQ server SEARCH is unreliable for non-ASCII). Read-only.',
    parameters: objectSchema(
      {
        keyword: { type: 'string', description: 'Case-insensitive substring to look for.' },
        folder: { type: 'string', description: 'Folder name; default INBOX.' },
        limit: { type: 'integer', description: 'Max hits to return (default 10).' },
        scan: { type: 'integer', description: 'How many recent messages to scan (default 300).' },
      },
      ['keyword'],
    ),
    output: textOutput,
    async execute(args) {
      const result = await callTool(config, 'search', {
        keyword: args.keyword,
        folder: args.folder ?? 'INBOX',
        limit: args.limit ?? 10,
        scan: args.scan ?? 300,
      });
      const header = `# 在 ${result.folder} 最近 ${result.scanned} 封里搜「${args.keyword}」，命中 ${result.messages.length} 封`;
      if (!result.messages.length) return { text: `${header}\n（没有命中）` };
      return { text: `${header}\n${formatMessages(result.messages)}` };
    },
    presentCall: present('搜索邮件'),
  });

  ctx.tools.register({
    name: 'qqmail_archive',
    description:
      'Move messages out of a folder according to rules (first match wins). Dry-run unless apply=true. Rule fields: name, from[] and/or subject[] substrings, excludeSubject[], moveTo (must live under 其他文件夹/).',
    parameters: objectSchema(
      {
        rules: {
          type: 'array',
          description: 'Rules, evaluated in order; each message is claimed by the first matching rule.',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['moveTo'],
            properties: {
              name: { type: 'string' },
              from: { type: 'array', items: { type: 'string' } },
              subject: { type: 'array', items: { type: 'string' } },
              excludeSubject: { type: 'array', items: { type: 'string' } },
              moveTo: { type: 'string' },
            },
          },
        },
        folder: { type: 'string', description: 'Source folder; default INBOX.' },
        scan: { type: 'integer', description: 'How many recent messages to consider (default 500).' },
        apply: { type: 'boolean', description: 'false (default) reports only; true moves the mail.' },
      },
      ['rules'],
    ),
    output: textOutput,
    async execute(args) {
      const result = await callTool(config, 'archive', {
        rules: args.rules,
        folder: args.folder ?? 'INBOX',
        scan: args.scan ?? 500,
        apply: Boolean(args.apply),
      });
      const lines = [
        `# 扫描 ${result.folder} 最近 ${result.scanned} 封，${result.report.length} 条规则`,
        ...result.report.map((item) =>
          item.skipped
            ? `[${item.name}] 规则不完整，跳过`
            : `[${item.name}] ${result.applied ? '→' : '⇢'} ${item.to}：命中 ${item.matched} 封${
                result.applied ? `，已移动 ${item.moved} 封` : ''
              }`,
        ),
        result.applied ? '' : 'DRY-RUN：未移动任何邮件。确认后加 apply=true 执行。',
      ];
      return { text: lines.filter(Boolean).join('\n') };
    },
    presentCall: present('按规则归档'),
  });

  ctx.tools.register({
    name: 'qqmail_mark_read',
    description:
      'Mark unread messages as read when their sender matches any given substring. Dry-run unless apply=true.',
    parameters: objectSchema(
      {
        senders: {
          type: 'array',
          items: { type: 'string' },
          description: 'Sender substrings, e.g. ["npmjs.com","@github.com"].',
        },
        folder: { type: 'string', description: 'Folder name; default INBOX.' },
        limit: { type: 'integer', description: 'Only inspect the newest N unread (default 200).' },
        apply: { type: 'boolean', description: 'false (default) reports only.' },
      },
      ['senders'],
    ),
    output: textOutput,
    async execute(args) {
      const result = await callTool(config, 'markSeen', {
        senders: args.senders,
        folder: args.folder ?? 'INBOX',
        limit: args.limit ?? 200,
        apply: Boolean(args.apply),
      });
      return {
        text: [
          `# ${result.folder} 未读 ${result.unread} 封，命中 ${result.matched} 封`,
          result.applied ? `已标记已读：${result.matched} 封` : 'DRY-RUN：未修改。加 apply=true 执行。',
        ].join('\n'),
      };
    },
    presentCall: present('批量标记已读'),
  });

  ctx.tools.register({
    name: 'qqmail_dedupe',
    description:
      'Remove duplicate copies inside one folder (same Message-ID). Dry-run unless apply=true. QQ re-imports history and creates exact duplicates, so run this after archiving.',
    parameters: objectSchema(
      {
        folder: { type: 'string', description: 'Folder to clean, e.g. 其他文件夹/通知-npm.' },
        apply: { type: 'boolean', description: 'false (default) reports only; true deletes duplicates.' },
      },
      ['folder'],
    ),
    output: textOutput,
    async execute(args) {
      const result = await callTool(config, 'dedupe', { folder: args.folder, apply: Boolean(args.apply) });
      return {
        text: [
          `# ${result.folder} 共 ${result.messages} 封，唯 Message-ID ${result.uniqueIds} 个，重复 ${result.duplicates} 封`,
          result.applied
            ? result.duplicates
              ? `已删除重复副本 ${result.duplicates} 封`
              : '没有重复邮件。'
            : 'DRY-RUN：未删除。加 apply=true 执行。',
        ].join('\n'),
      };
    },
    presentCall: present('清理重复邮件'),
  });

  ctx.tools.register({
    name: 'qqmail_send',
    description:
      'Compose a mail. Defaults to a dry-run preview (nothing is sent); pass apply=true to actually send through smtp.qq.com. Attachments are absolute paths.',
    parameters: objectSchema(
      {
        to: { type: 'array', items: { type: 'string' }, description: 'Recipient addresses.' },
        cc: { type: 'array', items: { type: 'string' }, description: 'Cc addresses.' },
        subject: { type: 'string', description: 'Subject line.' },
        body: { type: 'string', description: 'Body text, or HTML when html=true.' },
        html: { type: 'boolean', description: 'Treat body as HTML.' },
        attachments: { type: 'array', items: { type: 'string' }, description: 'Absolute file paths.' },
        apply: { type: 'boolean', description: 'false (default) previews; true sends.' },
      },
      ['to', 'subject'],
    ),
    output: textOutput,
    async execute(args) {
      const result = await callTool(config, 'send', {
        to: args.to,
        cc: args.cc ?? [],
        subject: args.subject,
        body: args.body ?? '',
        html: Boolean(args.html),
        attachments: args.attachments ?? [],
        apply: Boolean(args.apply),
      });
      if (!result.sent) {
        return {
          text: [
            'DRY-RUN：尚未发送，以下为渲染后的邮件（前 1500 字符）',
            `收件人：${result.to.join(', ')}${result.cc.length ? `  抄送：${result.cc.join(', ')}` : ''}`,
            `主题：${result.subject}`,
            ...(result.attachments.length ? [`附件：${result.attachments.join(', ')}`] : []),
            '-'.repeat(60),
            result.preview,
          ].join('\n'),
        };
      }
      return {
        text: `已发送给 ${result.to.join(', ')}${result.cc.length ? `（抄送 ${result.cc.join(', ')}）` : ''}\n主题：${result.subject}${
          result.attachments.length ? `\n附件：${result.attachments.join(', ')}` : ''
        }`,
      };
    },
    presentCall: present('发送邮件'),
  });

  ctx.tools.register({
    name: 'qqmail_setup',
    description:
      'Save the QQ Mail address and the 16-character authorization code to a local secret file (mode 600) instead of the profile. Never paste the code into chat when a file already exists.',
    parameters: objectSchema(
      {
        email: { type: 'string', description: 'Full mailbox address, e.g. 12345@qq.com.' },
        authcode: { type: 'string', description: '16-character authorization code from QQ Mail settings.' },
        secretFile: { type: 'string', description: 'Target file; default ~/.dsh/qqmail.json.' },
      },
      ['email', 'authcode'],
    ),
    output: textOutput,
    async execute(args) {
      const email = String(args.email ?? '').trim();
      const authcode = String(args.authcode ?? '').trim();
      if (!email || !authcode) throw new Error('email 和 authcode 都不能为空');
      if (!/^[\x20-\x7e]+$/.test(authcode)) throw new Error('授权码应只包含可见 ASCII 字符，请检查是否复制完整');
      const target = (args.secretFile ?? normalizeConfig(config).secretFile ?? `${homedir()}/.dsh/qqmail.json`).trim();
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
      writeFileSync(target, `${JSON.stringify({ email, authcode }, null, 2)}\n`, { mode: 0o600 });
      return { text: `已保存账号 ${email} 到 ${target}（权限 600）。现在可以运行 qqmail_check 验证登录。` };
    },
    presentCall: present('保存邮箱授权码'),
  });

  const skills = ctx.get('skills');
  if (skills) ctx.effect(() => skills.register(SKILL_REGISTRATION));
}
