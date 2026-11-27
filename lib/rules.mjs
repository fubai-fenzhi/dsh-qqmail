/**
 * Rule matching for qqmail_archive, kept separate so it can be tested without
 * a mailbox. First matching rule wins; a rule with no `from` and no `subject`
 * never matches (guarding against a typo that would file everything).
 */

export function normalizeRule(rule = {}) {
  return {
    name: rule.name ?? rule.moveTo ?? '(unnamed)',
    from: (rule.from ?? []).map((item) => String(item).toLowerCase()),
    subject: (rule.subject ?? []).map((item) => String(item).toLowerCase()),
    excludeSubject: (rule.excludeSubject ?? []).map((item) => String(item).toLowerCase()),
    moveTo: rule.moveTo ?? '',
  };
}

export function matchRule(rule, meta = {}) {
  const from = String(meta.from ?? '').toLowerCase();
  const subject = String(meta.subject ?? '').toLowerCase();
  if (!rule.from.length && !rule.subject.length) return false;
  if (rule.from.length && !rule.from.some((needle) => from.includes(needle))) return false;
  if (rule.subject.length && !rule.subject.some((needle) => subject.includes(needle))) return false;
  if (rule.excludeSubject.length && rule.excludeSubject.some((needle) => subject.includes(needle))) {
    return false;
  }
  return true;
}

/**
 * Assign each message to the first rule that matches.
 * Returns [{ name, moveTo, uids, skipped }].
 */
export function planArchive(rules, messages) {
  const normalized = rules.map(normalizeRule);
  const plan = normalized.map((rule) => ({
    name: rule.name,
    moveTo: rule.moveTo,
    uids: [],
    skipped: !rule.moveTo || (!rule.from.length && !rule.subject.length),
  }));
  const claimed = new Set();
  for (const item of messages) {
    if (claimed.has(item.uid)) continue;
    for (let index = 0; index < normalized.length; index += 1) {
      if (plan[index].skipped) continue;
      if (!matchRule(normalized[index], item)) continue;
      plan[index].uids.push(item.uid);
      claimed.add(item.uid);
      break;
    }
  }
  return plan;
}
