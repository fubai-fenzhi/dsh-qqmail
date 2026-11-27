import assert from 'node:assert/strict';

import { matchRule, normalizeRule, planArchive } from '../lib/rules.mjs';

const npmRule = normalizeRule({ name: 'npm', from: ['npmjs.com'], subject: ['published'], moveTo: '其他文件夹/通知-npm' });
const ghRule = normalizeRule({
  name: 'github',
  from: ['@github.com'],
  excludeSubject: ['verify your device'],
  moveTo: '其他文件夹/通知-GitHub',
});

assert.equal(matchRule(npmRule, { from: 'npm <support@npmjs.com>', subject: 'Successfully published x@1.0.0' }), true);
assert.equal(matchRule(npmRule, { from: 'npm <support@npmjs.com>', subject: 'OTP for login' }), false);
assert.equal(matchRule(ghRule, { from: 'bot <notifications@github.com>', subject: 'Run failed' }), true);
assert.equal(matchRule(ghRule, { from: 'GitHub <noreply@github.com>', subject: '[GitHub] Please verify your device' }), false);

// A rule with neither from nor subject never matches — a typo must not file everything.
assert.equal(matchRule(normalizeRule({ moveTo: '其他文件夹/x' }), { from: 'a@b', subject: 'c' }), false);

// First matching rule claims the message; later rules do not see it.
const messages = [
  { uid: '1', from: 'npm <support@npmjs.com>', subject: 'Successfully published dsh-x@0.1.0' },
  { uid: '2', from: 'bot <notifications@github.com>', subject: '[repo] Run failed: ci' },
  { uid: '3', from: 'friend@example.com', subject: 'lunch?' },
];
const plan = planArchive(
  [
    { name: 'npm', from: ['npmjs.com'], subject: ['published'], moveTo: '其他文件夹/通知-npm' },
    { name: 'github', from: ['@github.com'], moveTo: '其他文件夹/通知-GitHub' },
  ],
  messages,
);
assert.deepEqual(plan[0].uids, ['1']);
assert.deepEqual(plan[1].uids, ['2']);
assert.equal(plan.length, 2);

// Incomplete rules are reported as skipped instead of consuming mail.
const skipped = planArchive([{ name: 'broken', moveTo: '' }], messages);
assert.equal(skipped[0].skipped, true);
assert.deepEqual(skipped[0].uids, []);

console.log('rules.test.mjs ok');
