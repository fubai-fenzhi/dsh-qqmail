# QQ Mail

Reads, files, and sends mail from a QQ mailbox over IMAP and SMTP. Everything is
implemented against `node:tls` and the MIME/IMAP standards, so installing the
bundle adds no dependencies and no build step.

## What it does

- **Inspect** — `qqmail_check` logs in and prints the inbox counts plus every
  folder with its message and unread counts.
- **Read** — `qqmail_list`, `qqmail_read`, and `qqmail_search` cover browsing,
  opening one message, and looking for a keyword. Reading is read-only unless
  `markSeen` is passed.
- **File** — `qqmail_archive` moves mail according to rules. Each rule matches
  substrings against the decoded sender and subject (and can exclude subjects),
  and the first matching rule claims a message. The default is a dry run that
  reports how many messages each rule would move.
- **Tidy** — `qqmail_mark_read` clears unread flags by sender; `qqmail_dedupe`
  deletes exact duplicates (same `Message-ID`) inside one folder, which matters
  because QQ re-imports history into the inbox.
- **Send** — `qqmail_send` renders the message first and only transmits when
  `apply: true`, so a composed mail can be reviewed without risk.

## Setup

1. In QQ Mail, open 设置 → 账号 and enable **IMAP/SMTP 服务**. QQ issues a
   16-character authorization code; the QQ password does not work here.
2. Either run `qqmail_setup` with the address and code (it writes
   `~/.dsh/qqmail.json` with mode 600), or set `QQMAIL_EMAIL` and
   `QQMAIL_AUTHCODE`, or put both into the plugin config.
3. Run `qqmail_check`. A successful reply lists the folders; an authentication
   error means the code is wrong, was regenerated, or IMAP is still disabled.

Do not paste the authorization code into a repository, an issue, or a chat
message. If it has leaked, regenerate it in QQ Mail settings — the old code stops
working immediately.

## Provider behavior worth knowing

These shaped the implementation and are worth keeping in mind when extending it:

- Custom folders must be created under `其他文件夹/`. QQ accepts a folder at the
  IMAP root, accepts moves into it, and then cannot read the messages back:
  `SEARCH` returns nothing and `UIDNEXT` stays at 1. Such a folder usually
  becomes readable again after QQ re-indexes it (hours later), so an apparently
  empty folder is not proof of data loss. `qqmail_archive` refuses a `moveTo`
  without a parent folder.
- Only one nesting level exists under `其他文件夹`. Group related folders with a
  shared name prefix instead.
- After QQ imports historical mail, UID order no longer matches date order, so
  every list sorts on the `Date` header.
- The same message can appear twice after an import. Archiving followed by
  `qqmail_dedupe` is the normal rhythm.

## Limits

- Rules are client-side substring matches; the plugin does not manage QQ's
  server-side 收信规则. Set those in the web UI for automatic filing that works
  while DSH is closed.
- Attachment contents are not downloaded; only the file names are reported.
- Deleting real mail is out of scope. The one destructive path is duplicate
  removal, which always keeps one copy and previews first.
- A single call scans the newest N messages of a folder (300 by default, 500 for
  archiving) so it stays fast on large mailboxes.

## Troubleshooting

- **A tool returns an empty error.** Earlier builds ran IMAP inside the DSH host,
  where a long call is cancelled without a message. The current build spawns
  `lib/cli.mjs` as a child process, so failures come back as text. If an empty
  error reappears, the profile is still on the old module generation: disable and
  re-enable the plugin row, or restart DSH.
- **`qqmail_check` reports a login failure.** The authorization code is wrong,
  was regenerated, or IMAP/SMTP is still disabled in QQ Mail settings. The QQ
  password never works here.
- **A folder exists but `qqmail_list` shows nothing.** If it was created at the
  IMAP root, QQ reports a message count but cannot serve the mail; recreate the
  folder under `其他文件夹/`. A folder that goes empty this way usually becomes
  readable again after QQ re-indexes it, so don't delete it immediately.
