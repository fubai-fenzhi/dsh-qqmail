# dsh-qqmail

[![npm](https://img.shields.io/npm/v/@fubai-fenzhi/dsh-qqmail)](https://www.npmjs.com/package/@fubai-fenzhi/dsh-qqmail)

Manage mailboxes from DeepSeek Harness over IMAP/SMTP: list and read mail, search,
file messages by rule, mark read, remove duplicates, and send. Since 0.2.0 it also
manages **several mailboxes at once** (QQ, 139, and other providers) and produces a
**classified daily digest** — which box received what, and whether it is a real
letter, a bill, a code, a platform notice, or an ad. The client is written against
`node:tls`, so the package has **no runtime dependencies**.

Install from npm as `@fubai-fenzhi/dsh-qqmail`, or add the local directory through
**Plugins** > **Add plugin**.

## What it registers

| Tool | Purpose |
| --- | --- |
| `qqmail_check` | Prove login; print inbox and per-folder message/unread counts. |
| `qqmail_list` | Newest-first message list for a folder, optional unread-only. |
| `qqmail_read` | One message by UID: headers, attachment names, text body. |
| `qqmail_search` | Substring search over subject/sender/date in the newest N messages. |
| `qqmail_archive` | Move mail by rules (sender/subject substrings). Dry-run by default. |
| `qqmail_mark_read` | Mark unread mail as read by sender. Dry-run by default. |
| `qqmail_dedupe` | Delete duplicate copies (same `Message-ID`) inside one folder. |
| `qqmail_send` | Compose; preview by default, send only with `apply: true`. |
| `qqmail_accounts` | List managed mailboxes and whether each secret file exists. |
| `qqmail_account_setup` | Point at one mailbox's secret file (`~/.dsh/mail-accounts.json`). |
| `qqmail_digest` | Per-mailbox digest: counts per category + the newest few, read-only. |
| `qqmail_setup` | Store the address and authorization code in a local secret file (mode 600). |

Every tool accepts `account: "<id>"`; omitted, the first account in the book wins.

## Several mailboxes

Accounts live in `~/.dsh/mail-accounts.json` (mode 600) and only point at secret
files — the authorization codes stay in their own files:

```json
{
  "accounts": [
    { "id": "qq",  "provider": "qq",  "email": "12345678@qq.com",      "secretFile": "qqmail.json" },
    { "id": "139", "provider": "139", "email": "13800000000@139.com",  "secretFile": "mail-139.json" }
  ]
}
```

Provider presets (`qq`, `139`, `163`, `gmail`, `icloud`, `custom`) fill in the
IMAP/SMTP hosts and the folder rules — QQ needs custom folders under `其他文件夹/`,
others may create them at the root.

## Daily digest

`qqmail_digest` answers "what arrived, and is it worth reading": per mailbox it
reports total/unread, how many messages arrived in the window, a per-category
breakdown (`person` / `bill` / `security` / `platform` / `ad` / `suspicious`), and
the newest few with their tag. It never marks or moves anything.


A companion skill (`qqmail`) carries the workflow and the provider-specific traps.

## How it runs

Every mailbox operation runs in a short-lived Node child process (`lib/cli.mjs`)
instead of the DSH host. Doing the IMAP/SMTP work in-process made long calls
vanish as an empty error with no stack, because the host cancels them; the child
also keeps blocking network I/O off the host event loop. Credentials travel to
the child over stdin, never through argv or the environment, and the child is
spawned with `process.execPath` plus `ELECTRON_RUN_AS_NODE=1` so the same code
works inside DSH Desktop and in plain Node.

After changing plugin source in a linked install, disable and re-enable the row
in **Plugins** (or restart DSH) to load a fresh module generation — editing the
files alone does not hot-reload a Host plugin.

## Requirements

- QQ Mail → 设置 → 账号 → 开启 **IMAP/SMTP 服务**. The client password is the
  16-character **授权码**, not the QQ password.
- Node 18 or newer. No build step, no dependencies.

## Configuration

Credentials are resolved in this order:

1. Plugin config `email` and `authcode`.
2. Environment `QQMAIL_EMAIL` and `QQMAIL_AUTHCODE`.
3. The secret file `~/.dsh/qqmail.json` (override with config `secretFile`).

Preferred: keep the profile clean and let `qqmail_setup` write the secret file.

```json
{ "email": "12345678@qq.com", "authcode": "<16-char authorization code>" }
```

Optional config keys: `imapHost`, `imapPort`, `smtpHost`, `smtpPort`, `timeoutMs`.

## Typical session

```text
qqmail_check                                   → login + folder inventory
qqmail_list  { folder: "INBOX", unseen: true }  → what needs attention
qqmail_archive { rules: [...], apply: false }   → preview hit counts per rule
qqmail_archive { rules: [...], apply: true }    → actually move
qqmail_dedupe { folder: "其他文件夹/通知-npm", apply: true }
qqmail_send { to: ["a@b.com"], subject: "Hi", body: "...", apply: false }
```

## Limitations

- Folder rules are substring matches on the decoded `From` and `Subject`; there is
  no server-side filter management (set those in the QQ Mail web UI).
- Attachment extraction: names are listed, contents are not downloaded.
- Deleting real mail is intentionally out of scope; only duplicate removal is
  implemented. Move mail to a folder and let the user decide.
- The plugin reads at most the newest N messages per folder (default 300–500) to
  keep a single tool call fast; pass a larger `scan` when needed.

## License

MIT

<!-- common-service-section:start -->
## 需要帮助？

- **遇到问题怎么提问**：请写清插件版本、你执行的命令、完整报错；有截图更好。
- **能提供什么**：发版体检（只出报告与会被拒项清单）、协作室搭建与用法答疑。
- **不提供什么**：不代注册账号、不碰凭据与密钥、不承诺过门或上架；收款方式未定前只收意向。

（本段为统一模板，包内信息以各自 README 为准。）
<!-- common-service-section:end -->
