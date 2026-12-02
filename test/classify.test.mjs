import assert from 'node:assert/strict';

import { classify, formatCounts, summarize } from '../lib/classify.mjs';

const cases = [
  [{ subject: '【业务受理单】您的业务受理单已送达', from: '10086@139.com' }, 'bill'],
  [{ subject: '中国人民财产保险股份有限公司电子保单', from: 'epolicy@picc.com.cn' }, 'bill'],
  [{ subject: '[GitHub] Run failed: release - main', from: 'notifications@github.com' }, 'platform'],
  [{ subject: 'Successfully published dsh-qqmail@0.1.4', from: 'npm <support@npmjs.com>' }, 'platform'],
  [{ subject: '【验证码】您的登录验证码是 123456', from: 'service@bank.com' }, 'security'],
  [{ subject: 'Confirm your email for Agensi', from: 'Agensi <noreply@agensi.io>' }, 'security'],
  [{ subject: '春季畅销款 限时优惠', from: 'SELECTED <selected@selected.com.cn>' }, 'ad'],
  [{ subject: '【通知】恭喜您初审通过，可申请白金卡', from: '信用卡推荐 <a@b.c>' }, 'suspicious'],
  [{ subject: '荷包：受理名额发送于您', from: 'liuqiao@neusoft.com' }, 'suspicious'],
  [{ subject: '午饭吃啥？', from: 'friend@example.com' }, 'person'],
  [{ subject: '写给你们的信', from: 'someone@gmail.com' }, 'person'],
];

for (const [message, expected] of cases) {
  const got = classify(message);
  assert.equal(got, expected, `${message.from} / ${message.subject} → 期望 ${expected}，实际 ${got}`);
}

// 未知邮件按「人类来信」处理：宁可多显示，不要漏掉真信。
assert.equal(classify({ subject: 'random', from: 'random@example.com' }), 'person');

const counts = summarize(cases.map(([message]) => message));
assert.equal(counts.bill, 2);
assert.equal(counts.platform, 2);
assert.equal(counts.security, 2);
assert.equal(counts.ad, 1);
assert.equal(counts.suspicious, 2);

const line = formatCounts({ person: 1, ad: 2, bill: 0 });
assert.equal(line, '人类来信 1 · 广告推广 2', 'formatCounts 应跳过 0 并保持固定顺序');

console.log('classify.test.mjs ok');
