import assert from 'node:assert/strict';
import test from 'node:test';

import { countsFromSearch, formatCount } from '../lib/counts.mjs';

test('counts come from the SEARCH result arrays, not STATUS numbers', () => {
  assert.deepEqual(countsFromSearch(['1', '2'], ['2']), { messages: 2, unseen: 1, source: 'search' });
  assert.deepEqual(countsFromSearch([], []), { messages: 0, unseen: 0, source: 'search' });
});

test('missing or non-array input never invents a count', () => {
  assert.deepEqual(countsFromSearch(undefined, undefined), { messages: 0, unseen: 0, source: 'search' });
  assert.deepEqual(countsFromSearch('12', null), { messages: 0, unseen: 0, source: 'search' });
});

test('formatCount shows a dash for an unreadable count', () => {
  assert.equal(formatCount(0), '0');
  assert.equal(formatCount(7), '7');
  assert.equal(formatCount(null), '—');
  assert.equal(formatCount(undefined), '—');
});
