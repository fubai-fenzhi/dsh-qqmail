/**
 * Mailbox counts must come from the actual message list (IMAP `UID SEARCH`),
 * never from `STATUS`. Providers such as 139 lag badly: a folder holding two
 * messages reported `STATUS MESSAGES 0` (2026-12-02 incident). These helpers
 * keep that boundary in one place and make it unit-testable.
 */
export function countsFromSearch(allUids = [], unseenUids = []) {
  return {
    messages: Array.isArray(allUids) ? allUids.length : 0,
    unseen: Array.isArray(unseenUids) ? unseenUids.length : 0,
    source: 'search',
  };
}

/** Render a count for the tool output; `null`/`undefined` means "not readable". */
export function formatCount(value) {
  return value === null || value === undefined ? '—' : String(value);
}
