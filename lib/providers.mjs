/**
 * Provider presets.
 *
 * A provider only carries what changes between hosts: where IMAP/SMTP live,
 * and whether custom folders may sit at the root. QQ needs `其他文件夹/`
 * (a root-level custom folder there reports messages it cannot serve); 139
 * and most others create folders at the root.
 */

export const PROVIDERS = {
  qq: {
    id: 'qq',
    label: 'QQ 邮箱',
    imapHost: 'imap.qq.com',
    imapPort: 993,
    smtpHost: 'smtp.qq.com',
    smtpPort: 465,
    folderRoot: '其他文件夹',
    requiresFolderRoot: true,
    notes: '授权码；自定义文件夹必须建在 其他文件夹/ 下，且只能一层',
  },
  '139': {
    id: '139',
    label: '139 邮箱',
    imapHost: 'imap.139.com',
    imapPort: 993,
    smtpHost: 'smtp.139.com',
    smtpPort: 465,
    folderRoot: '',
    requiresFolderRoot: false,
    notes: '网页版需先开启 IMAP/SMTP；客户端授权码约 90 天有效',
  },
  163: {
    id: '163',
    label: '网易邮箱',
    imapHost: 'imap.163.com',
    imapPort: 993,
    smtpHost: 'smtp.163.com',
    smtpPort: 465,
    folderRoot: '',
    requiresFolderRoot: false,
    requiresIdCommand: true,
    notes: '网易系需先发 ID 命令，否则 SELECT 可能被拒',
  },
  gmail: {
    id: 'gmail',
    label: 'Gmail',
    imapHost: 'imap.gmail.com',
    imapPort: 993,
    smtpHost: 'smtp.gmail.com',
    smtpPort: 465,
    folderRoot: '',
    requiresFolderRoot: false,
    notes: '需应用专用密码（账号要开两步验证）',
  },
  icloud: {
    id: 'icloud',
    label: 'iCloud',
    imapHost: 'imap.mail.me.com',
    imapPort: 993,
    smtpHost: 'smtp.mail.me.com',
    smtpPort: 587,
    folderRoot: '',
    requiresFolderRoot: false,
    notes: '需 App 专用密码',
  },
  custom: {
    id: 'custom',
    label: '自定义',
    imapHost: '',
    imapPort: 993,
    smtpHost: '',
    smtpPort: 465,
    folderRoot: '',
    requiresFolderRoot: false,
    notes: '在账号表里直接写 imapHost/smtpHost',
  },
};

export function getProvider(id) {
  const key = String(id ?? '').trim().toLowerCase();
  if (PROVIDERS[key]) return PROVIDERS[key];
  return { ...PROVIDERS.custom, id: key || 'custom', label: key || '自定义' };
}

/** Merge a preset with the account overrides; account fields win. */
export function resolveAccountEndpoint(account = {}) {
  const provider = getProvider(account.provider);
  return {
    provider: provider.id,
    label: account.label || provider.label,
    imapHost: account.imapHost || provider.imapHost,
    imapPort: account.imapPort || provider.imapPort,
    smtpHost: account.smtpHost || provider.smtpHost,
    smtpPort: account.smtpPort || provider.smtpPort,
    folderRoot: account.folderRoot ?? provider.folderRoot,
    requiresFolderRoot: account.requiresFolderRoot ?? provider.requiresFolderRoot,
    requiresIdCommand: account.requiresIdCommand ?? provider.requiresIdCommand ?? false,
  };
}
