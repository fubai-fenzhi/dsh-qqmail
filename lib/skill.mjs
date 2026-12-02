export const SKILL_NAME = 'qqmail';

export const SKILL_DESCRIPTION =
  'Manage a QQ mailbox from DSH over IMAP/SMTP: verify login, list and read mail, search, archive by rule, mark read, deduplicate, and send with a dry-run first.';

export const SKILL_CONTENT = `# QQ Mail workflow

Use this skill whenever the user asks to read, tidy, categorize, search, or send mail from a QQ mailbox (\`@qq.com\` or a Foxmail alias) on this machine.

## Preconditions

- QQ Mail → 设置 → 账号 must have **IMAP/SMTP 服务** enabled; the password is the **16-character 授权码**, never the QQ password.
- Credentials resolve from plugin config \`email\`/\`authcode\`, then \`QQMAIL_EMAIL\`/\`QQMAIL_AUTHCODE\`, then the secret file (\`~/.dsh/qqmail.json\`, mode 600).
- Never print the authorization code back to the user or write it into a repository, README, or chat message. If it must be stored, use \`qqmail_setup\`, which writes the local secret file instead of the profile.
- If the code leaks into a transcript, tell the user they can regenerate it in QQ Mail settings; regenerating invalidates the old one immediately.

## Steps

1. \`qqmail_check\` first. It proves login and prints every folder with message and unread counts. Its numbers are the baseline for every later claim.
2. Read with \`qqmail_list\` → \`qqmail_read\`. Both are read-only unless \`markSeen\` is set. \`qqmail_search\` filters subject/sender/date inside the newest N messages.
3. Before any bulk move, run \`qqmail_archive\` **without** \`apply\` and show the user the per-rule hit counts. Only then re-run with \`apply: true\`.
4. Compose with \`qqmail_send\` and \`apply: false\` first; it returns the rendered message without sending. Send only after the user approves the exact recipients, subject, and body.
5. After archiving, run \`qqmail_dedupe\` on the destination folder without \`apply\`, then with it if duplicates appear.

## Several mailboxes and the digest

- \`qqmail_accounts\` lists what is managed (\`~/.dsh/mail-accounts.json\`, mode 600, secrets in their own files); \`qqmail_account_setup\` adds or updates one entry; \`qqmail_accounts\` with \`probe: true\` verifies them all.
- Every tool takes \`account: "<id>"\`; omitted, the first account wins.
- When the user asks "有什么新邮件" or "这封是广告还是真信", reach for \`qqmail_digest\` instead of listing everything: it reports per mailbox the totals, how many arrived in the window, a category breakdown (person / bill / security / platform / ad / suspicious), and the newest few with their tag. Read-only.
- Classification is rule-based on sender + subject. If a message lands in the wrong bucket, fix the rule in \`lib/classify.mjs\` instead of hand-labelling it in chat.

## Folder rules (learned the hard way)
- Custom folders must live under \`其他文件夹/\` (wire name \`&UXZO1mWHTvZZOQ-\`). \`qqmail_archive\` refuses a \`moveTo\` without a parent folder.
- A folder created at the IMAP root accepts CREATE and MOVE and reports N messages, but is then **unreadable**: \`SEARCH\` returns nothing and \`UIDNEXT\` stays 1. Do not create one, and do not delete a folder that looks empty this way — QQ usually re-indexes it within a few hours and the mail returns.
- QQ allows only **one level** under \`其他文件夹\`. Two levels fail with "Invalid top folder" or "create the parent folder first". Group siblings with a shared prefix such as \`其他文件夹/通知-npm\` and \`其他文件夹/通知-GitHub\`.
- UID order is not date order once QQ imports old mail; always sort by the \`Date\` header.
- QQ re-imports history and writes exact duplicates (identical Message-ID). Archiving then deduplicating is normal; do not treat duplicates as separate mail.

## Etiquette

- Report counts before and after a bulk action, and say plainly which numbers are unreliable while an import is running.
- Deletion is not in this plugin's scope except duplicate removal; if the user asks to delete real mail, move it to a folder instead and let them decide.
- Sending is irreversible. Never pass \`apply: true\` to \`qqmail_send\` without an explicit go-ahead in this conversation.
`;

export const SKILL_REGISTRATION = {
  name: SKILL_NAME,
  description: SKILL_DESCRIPTION,
  whenToUse:
    'when the user asks to read, search, tidy, categorize, or send mail from a QQ mailbox (@qq.com) on this machine',
  source: 'custom',
  content: SKILL_CONTENT,
};
