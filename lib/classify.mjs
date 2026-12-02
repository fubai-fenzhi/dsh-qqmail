/**
 * Mail classification: turn a header into one of six buckets so a digest can
 * say "这箱来了 5 封：1 封真信、4 封广告" instead of listing everything.
 *
 * Deliberately rule-based and readable: a wrong tag is easy to fix by editing
 * one line, and nothing here needs a model or a network call.
 */

export const CATEGORIES = {
  person: { id: 'person', label: '人类来信', zh: '人类来信' },
  bill: { id: 'bill', label: '账单票据', zh: '账单票据' },
  security: { id: 'security', label: '验证码安全', zh: '验证码安全' },
  platform: { id: 'platform', label: '平台通知', zh: '平台通知' },
  ad: { id: 'ad', label: '广告推广', zh: '广告推广' },
  suspicious: { id: 'suspicious', label: '可疑', zh: '可疑' },
};

export const CATEGORY_ORDER = ['person', 'bill', 'security', 'platform', 'ad', 'suspicious'];

// Order matters: the first bucket whose pattern matches wins. Security and
// billing sit before platform/ad because a bank or 10086 notice must not be
// filed as marketing just for containing 活动/通知.
const RULES = [
  {
    id: 'security',
    subject: [
      '验证码', '动态码', '校验码', 'otp', 'verification code', 'verify your', '安全提醒', '安全警报',
      '新设备登录', '异地登录', '密码修改', '密码重置', '异常登录', '双重认证', '两步验证', '登录提醒',
      'confirm your email', 'confirm your address', '邮箱验证', '地址验证', 'click to verify',
    ],
    from: ['account-security', 'security@', 'noreply@accounts', 'no-reply@accounts', 'verify@'],
  },
  {
    id: 'bill',
    subject: [
      '发票', '收据', '账单', '保单', '订单', '支付成功', '扣款', '退款', '回执', '受理单', '电子税票',
      '费用', '欠费', '过户', '合约', 'subscription receipt', 'invoice', 'receipt',
    ],
  },
  {
    id: 'suspicious',
    subject: [
      '中奖', '额度', '放款', '借款', '贷款', '信用卡邀请', '申请资格', 'pos机', '退订', '加群', '受理名额',
      '荷包', '兼职', '刷单', '初审通过', '预审通过', '白金卡', '金卡申请', '申卡', '恭喜您获',
    ],
    from: ['liuqiao@', 'pouser.', 'userbp.', 'cmbcuser.', 'posmessage', 'cbclub', 'lakpos'],
  },
  {
    id: 'ad',
    subject: [
      '广告', '<ad>', '(ad)', '推广', '促销', '优惠', '折扣', '特卖', '限时', '抢购', '活动', '领取',
      '会员', '订阅推荐', 'unsubscribe', 'newsletter', 'webinar', 'sale', 'deal',
      // 运营商营销常见话术：抽奖 / 送流量 / 点我戳我
      '抽', '赢', '抢', '摇', '点我', '戳我', '待签收', '大礼', '礼包', '好礼', '免费', '送流量', '领流量',
    ],
    from: ['marketing@', 'news@', 'promo@', 'edm@', 'media@', 'ad-', 'ads@', 'fj10086@139.com', 'fj.10086@139.com'],
  },
  {
    id: 'platform',
    subject: [
      'run failed', 'run cancelled', 'workflow', 'pull request', 'merged #', 'review requested',
      'discussion', 'issue', 'successfully published', 'npm', 'github', 'ci ', 'build',
      '新回复', '评论', '提及了你', 'mentioned you',
      // 中国移动 / 139 的系统提醒：不是人写的，别塞进「人类来信」
      '中国移动', '139邮箱', '服务提醒', '积分通知', '业务查询', '业务订购', '轻量版',
      '回复a', '话费余额', '流量使用情况', '套餐', '邮件通知',
    ],
    from: ['notifications@github.com', 'noreply@github.com', 'support@npmjs.com', 'notifications@', 'no-reply@', 'noreply@', 'youjianplus@139.com'],
  },
];

function haystack(subject, from) {
  return `${String(subject ?? '')}\u0000${String(from ?? '')}`.toLowerCase();
}

function matches(rule, subjectLower, fromLower) {
  for (const needle of rule.subject ?? []) {
    if (subjectLower.includes(String(needle).toLowerCase())) return true;
  }
  for (const needle of rule.from ?? []) {
    if (fromLower.includes(String(needle).toLowerCase())) return true;
  }
  return false;
}

/**
 * Classify one message: `{ subject, from }` in, category id out.
 * Unknown mail is treated as a person: a digest that hides a real letter is
 * worse than one that shows a stray notification.
 */
export function classify(message = {}) {
  const subjectLower = String(message.subject ?? '').toLowerCase();
  const fromLower = String(message.from ?? '').toLowerCase();
  for (const rule of RULES) {
    if (matches(rule, subjectLower, fromLower)) return rule.id;
  }
  return 'person';
}

/** Count categories for a list of messages, in a stable order. */
export function summarize(messages = []) {
  const counts = Object.fromEntries(CATEGORY_ORDER.map((id) => [id, 0]));
  for (const message of messages) {
    counts[classify(message)] += 1;
  }
  return counts;
}

/** One-line counts, skipping zeros: 人类 1 · 平台 2 · 广告 1 */
export function formatCounts(counts = {}) {
  return CATEGORY_ORDER.filter((id) => counts[id])
    .map((id) => `${CATEGORIES[id].label} ${counts[id]}`)
    .join(' · ') || '无';
}

/** Messages that deserve human attention in a digest. */
export function isImportant(categoryId) {
  return ['person', 'bill', 'security', 'suspicious'].includes(categoryId);
}
