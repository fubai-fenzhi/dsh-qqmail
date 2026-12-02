# Changelog

## 0.2.0

- 多账号：账号表 `~/.dsh/mail-accounts.json` + provider 预设（qq / 139 / 163 / gmail / icloud / custom），所有工具新增 `account` 参数，单账号配置向后兼容。
- 每日摘要：新增 `qqmail_digest`（每箱总量/未读、窗口内新到、六类分布、最新几封带标签）与 `qqmail_accounts` / `qqmail_account_setup`；分类器覆盖 人类来信 / 账单票据 / 验证码安全 / 平台通知 / 广告推广 / 可疑。
- 安全移动：无 MOVE 能力的服务商（如 139）改为逐封 COPY + SEARCH 校验目标确实增长后才删源，校验失败保留源邮件；QQ 专属的「根目录禁建文件夹」改为按 provider 开关。

## 0.1.4

- 修复：包含 UID 空洞的批量 FETCH / STORE / MOVE 会被 QQ 回 `OK Mails not exist!` 并整批静默返回 0，改为按连续 UID 段拆分。
- 每条 IMAP 命令加 45s 兜底超时，避免服务端不响应时工具静默挂起。

## 0.1.3

- 中文描述（插件卡片显示中文）。
- 修复：literal 跨 TCP 包到达时 `readBytes` 空转导致大文件夹列取卡死。

## 0.1.2

- 首个公开版本：IMAP/SMTP 零依赖客户端，读写、搜索、规则归档、标已读、去重、发信，附同名技能。
