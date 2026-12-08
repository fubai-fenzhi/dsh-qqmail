import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { truncate } from './lib/qqmail.mjs';
import { SKILL_REGISTRATION } from './lib/skill.mjs';
import { accountRuntimeConfig, loadAccounts, pickAccount } from './lib/accounts.mjs';
import { CATEGORIES, CATEGORY_ORDER, formatCounts } from './lib/classify.mjs';
import { formatCount } from './lib/counts.mjs';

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

const ACCOUNT_PROP = {
  type: 'string',
  description: '账号 id（先跑 qqmail_accounts 看列表）；省略时用第一个账号',
};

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
    // Multi-account: the account book may live in the row or in ~/.dsh/mail-accounts.json.
    accounts: Array.isArray(source.accounts) ? source.accounts : undefined,
    accountsFile: text(source.accountsFile),
    provider: text(source.provider),
    accountId: text(source.accountId),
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
  const base = normalizeConfig(config);
  const { accounts: inlineAccounts, accountsFile, ...rest } = base;
  let runtime;
  try {
    const accounts = loadAccounts({ ...rest, accounts: inlineAccounts, accountsFile });
    const account = pickAccount(accounts, params.account);
    runtime = accountRuntimeConfig(account, rest);
  } catch (error) {
    return Promise.reject(error);
  }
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
    child.stdin.end(JSON.stringify({ config: runtime, op, params }));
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
      'Verify QQ Mail IMAP login and report inbox counts plus every folder with its message and unread counts. Counts come from UID SEARCH on the actual contents, never from STATUS. Run this first; it is read-only.',
    parameters: objectSchema({ account: ACCOUNT_PROP }),
    output: textOutput,
    async execute(args) {
      const result = await callTool(config, 'check', { account: args.account });
      return {
        text: [
          `登录成功：${result.email}`,
          `收件箱：${formatCount(result.inbox.messages)} 封，未读 ${formatCount(result.inbox.unseen)} 封（SEARCH 实测，非 STATUS）`,
          '文件夹：',
          ...result.folders.map(
            (folder) => `  ${folder.name.padEnd(26)} ${formatCount(folder.messages).padStart(4)} 封  未读 ${formatCount(folder.unseen)}`,
          ),
          ...(result.folders.some((folder) => folder.messages === null)
            ? ['（部分文件夹无法 SELECT，计为 —，不代表 0 封）']
            : []),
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
      account: ACCOUNT_PROP,
      folder: { type: 'string', description: 'Folder name as shown in qqmail_check, e.g. INBOX or 其他文件夹/通知-npm.' },
      limit: { type: 'integer', description: 'How many messages to show (default 20).' },
      unseen: { type: 'boolean', description: 'Only unread messages.' },
    }),
    output: textOutput,
    async execute(args) {
      const result = await callTool(config, 'list', {
        account: args.account,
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
        account: ACCOUNT_PROP,
        uid: { type: 'string', description: 'Message UID from qqmail_list.' },
        folder: { type: 'string', description: 'Folder name; default INBOX.' },
        markSeen: { type: 'boolean', description: 'Mark the message as read (default false).' },
      },
      ['uid'],
    ),
    output: textOutput,
    async execute(args) {
      const message = await callTool(config, 'read', {
        account: args.account,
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
        account: ACCOUNT_PROP,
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
        account: args.account,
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
        account: ACCOUNT_PROP,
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
        account: args.account,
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
        account: ACCOUNT_PROP,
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
        account: args.account,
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
        account: ACCOUNT_PROP,
        folder: { type: 'string', description: 'Folder to clean, e.g. 其他文件夹/通知-npm.' },
        apply: { type: 'boolean', description: 'false (default) reports only; true deletes duplicates.' },
      },
      ['folder'],
    ),
    output: textOutput,
    async execute(args) {
      const result = await callTool(config, 'dedupe', {
        account: args.account,
        folder: args.folder,
        apply: Boolean(args.apply),
      });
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
        account: ACCOUNT_PROP,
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
        account: args.account,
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

  ctx.tools.register({
    name: 'qqmail_accounts',
    description:
      'List the mailboxes this plugin manages (id, label, provider, address, host) and whether each secret file exists. Read-only. Pass probe=true to also verify login for every account (slower).',
    parameters: objectSchema({
      probe: { type: 'boolean', description: 'Also connect and verify each account (default false).' },
    }),
    output: textOutput,
    async execute(args) {
      const accounts = loadAccounts(normalizeConfig(config));
      const lines = [`已配置 ${accounts.length} 个账号：`];
      for (const account of accounts) {
        const hasSecret = existsSync(account.secretFile);
        lines.push(
          `· ${account.id}  ${account.label}  ${account.email || '(未填地址)'}`,
          `   provider=${account.provider}  imap=${account.imapHost}:${account.imapPort}  smtp=${account.smtpHost}:${account.smtpPort}`,
          `   凭据文件：${hasSecret ? '存在' : '缺失'}  ${account.secretFile}`,
        );
        if (args.probe) {
          try {
            const status = await callTool(config, 'check', { account: account.id });
            lines.push(`   连接：成功（收件箱 ${status.inbox.messages} 封 / 未读 ${status.inbox.unseen}）`);
          } catch (error) {
            lines.push(`   连接：失败 — ${String(error?.message ?? error).split('\n')[0]}`);
          }
        }
      }
      return { text: lines.join('\n') };
    },
    presentCall: present('列出邮箱账号'),
  });

  ctx.tools.register({
    name: 'qqmail_digest',
    description:
      'Summarize what arrived recently in one or all mailboxes: counts per category (person / bill / security / platform / ad / suspicious) plus the newest few with their tag. Counts come from UID SEARCH on the actual contents, never from STATUS. Read-only; nothing is marked or moved.',
    parameters: objectSchema({
      account: ACCOUNT_PROP,
      hours: { type: 'integer', description: 'Window in hours (default 24).' },
      limit: { type: 'integer', description: 'Max messages listed per account (default 8).' },
      folder: { type: 'string', description: 'Folder name; default INBOX.' },
    }),
    output: textOutput,
    async execute(args) {
      const accounts = loadAccounts(normalizeConfig(config));
      const targets = args.account ? [pickAccount(accounts, args.account)] : accounts;
      const hours = Number.isInteger(args.hours) ? args.hours : 24;
      const limit = Number.isInteger(args.limit) ? args.limit : 8;
      const lines = [];
      for (const account of targets) {
        lines.push(`${account.label} · ${account.email || account.id}`);
        try {
          const result = await callTool(config, 'digest', {
            account: account.id,
            hours,
            limit,
            folder: args.folder ?? 'INBOX',
          });
          lines.push(
            `  ${result.folder} ${result.total} 封 / 未读 ${result.unread}（SEARCH 实测）`,
            `  近 ${hours} 小时新到 ${result.recentCount} 封：${formatCounts(result.counts)}`,
          );
          for (const message of result.recent) {
            lines.push(
              `    · ${message.date}  ${CATEGORIES[message.category]?.label ?? message.category}  ${truncate(message.from, 26)}  |  ${truncate(message.subject, 46)}`,
            );
          }
          if (!result.recent.length && result.latest) {
            lines.push(`    （窗口内无新信；最近一封是 ${result.latest.date}）`);
          }
        } catch (error) {
          lines.push(`  失败：${String(error?.message ?? error).split('\n')[0]}`);
        }
        lines.push('');
      }
      return { text: lines.join('\n').trimEnd() };
    },
    presentCall: present('邮箱摘要'),
  });

  ctx.tools.register({
    name: 'qqmail_account_setup',
    description:
      'Add or update one mailbox in ~/.dsh/mail-accounts.json (mode 600) so qqmail_digest and the other tools can manage several accounts. Only points at a secret file; never stores the authorization code.',
    parameters: objectSchema(
      {
        id: { type: 'string', description: 'Short account id, e.g. qq or 139.' },
        provider: { type: 'string', description: 'qq / 139 / 163 / gmail / icloud / custom.' },
        email: { type: 'string', description: 'Full mailbox address.' },
        label: { type: 'string', description: 'Display name; defaults to the provider label.' },
        secretFile: { type: 'string', description: 'Secret file path, or a bare name under ~/.dsh (e.g. mail-139.json).' },
      },
      ['id', 'email'],
    ),
    output: textOutput,
    async execute(args) {
      const account = {
        id: String(args.id ?? '').trim(),
        provider: String(args.provider ?? 'custom').trim(),
        email: String(args.email ?? '').trim(),
        ...(args.label ? { label: String(args.label).trim() } : {}),
        ...(args.secretFile ? { secretFile: String(args.secretFile).trim() } : {}),
      };
      if (!account.id || !account.email) throw new Error('id 和 email 都不能为空');
      const file = join(homedir(), '.dsh', 'mail-accounts.json');
      let book = { accounts: [] };
      if (existsSync(file)) {
        try {
          const parsed = JSON.parse(readFileSync(file, 'utf8'));
          if (Array.isArray(parsed?.accounts)) book = parsed;
        } catch {
          book = { accounts: [] };
        }
      }
      const index = book.accounts.findIndex((item) => item.id === account.id);
      if (index >= 0) book.accounts[index] = { ...book.accounts[index], ...account };
      else book.accounts.push(account);
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      writeFileSync(file, `${JSON.stringify(book, null, 2)}\n`, { mode: 0o600 });
      return {
        text: `${index >= 0 ? '已更新' : '已添加'}账号 ${account.id}（${account.email}）\n文件：${file}\n现有账号：${book.accounts
          .map((item) => item.id)
          .join(', ')}`,
      };
    },
    presentCall: present('登记邮箱账号'),
  });

  const skills = ctx.get('skills');
  if (skills) ctx.effect(() => skills.register(SKILL_REGISTRATION));
}
