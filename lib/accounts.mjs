/**
 * Account book: which mailboxes this plugin manages.
 *
 * Sources, first found wins:
 *   1. plugin config `accounts` (array)
 *   2. ~/.dsh/mail-accounts.json  { accounts: [...] }
 *   3. the legacy single-account config (email/authcode, or the QQ secret file)
 *
 * An account entry carries identity plus endpoint overrides; the provider
 * preset fills whatever is missing. Secrets stay in their own 600 files:
 * the account book only points at them.
 */
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

import { resolveAccountEndpoint } from './providers.mjs';

export const ACCOUNTS_FILE = join(homedir(), '.dsh', 'mail-accounts.json');

const DEFAULT_SECRET_BY_PROVIDER = {
  qq: join(homedir(), '.dsh', 'qqmail.json'),
  '139': join(homedir(), '.dsh', 'mail-139.json'),
};

/** Resolve `secretFile`: absolute wins, a bare name lives under ~/.dsh. */
export function resolveSecretFile(value, provider) {
  if (!value) return DEFAULT_SECRET_BY_PROVIDER[provider] ?? join(homedir(), '.dsh', 'qqmail.json');
  return isAbsolute(value) ? value : join(homedir(), '.dsh', value);
}

function readAccountsFile(file) {
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    return Array.isArray(parsed?.accounts) ? parsed.accounts : null;
  } catch {
    return null;
  }
}

/** Normalize one raw entry into the shape the mail client expects. */
export function normalizeAccount(raw = {}, index = 0) {
  const endpoint = resolveAccountEndpoint(raw);
  const id = String(raw.id ?? endpoint.provider ?? `account-${index + 1}`).trim();
  return {
    id,
    label: String(raw.label ?? endpoint.label ?? id),
    provider: endpoint.provider,
    email: String(raw.email ?? '').trim(),
    secretFile: resolveSecretFile(raw.secretFile, endpoint.provider),
    imapHost: endpoint.imapHost,
    imapPort: endpoint.imapPort,
    smtpHost: endpoint.smtpHost,
    smtpPort: endpoint.smtpPort,
    folderRoot: endpoint.folderRoot,
    requiresFolderRoot: endpoint.requiresFolderRoot,
    requiresIdCommand: endpoint.requiresIdCommand,
  };
}

/**
 * Load the account list. `config` is the plugin row config; it can carry
 * `accounts` directly, and `secretFile`/`email` for the legacy single account.
 */
export function loadAccounts(config = {}) {
  if (Array.isArray(config.accounts) && config.accounts.length) {
    return config.accounts.map((raw, index) => normalizeAccount(raw, index));
  }
  const file = config.accountsFile ? resolveSecretFile(config.accountsFile) : ACCOUNTS_FILE;
  const fromFile = readAccountsFile(file);
  if (fromFile?.length) return fromFile.map((raw, index) => normalizeAccount(raw, index));

  // Legacy: one mailbox described by the plugin row itself.
  return [
    normalizeAccount({
      id: config.accountId ?? 'default',
      label: config.accountLabel ?? '',
      provider: config.provider ?? 'qq',
      email: config.email ?? '',
      secretFile: config.secretFile ?? '',
      imapHost: config.imapHost ?? '',
      smtpHost: config.smtpHost ?? '',
    }),
  ];
}

/** Runtime config for one account: enough for QqMail to connect and send. */
export function accountRuntimeConfig(account, baseConfig = {}) {
  return {
    ...baseConfig,
    email: account.email || baseConfig.email,
    secretFile: account.secretFile,
    imapHost: account.imapHost,
    imapPort: account.imapPort,
    smtpHost: account.smtpHost,
    smtpPort: account.smtpPort,
    requiresFolderRoot: account.requiresFolderRoot,
  };
}

export function pickAccount(accounts, accountId) {
  if (!accounts.length) throw new Error('没有配置任何邮箱账号');
  if (!accountId) return accounts[0];
  const wanted = String(accountId).trim().toLowerCase();
  const found = accounts.find(
    (account) =>
      account.id.toLowerCase() === wanted ||
      account.email.toLowerCase() === wanted ||
      account.label.toLowerCase() === wanted,
  );
  if (!found) {
    throw new Error(`未知账号 ${accountId}；可用：${accounts.map((account) => account.id).join(', ')}`);
  }
  return found;
}
