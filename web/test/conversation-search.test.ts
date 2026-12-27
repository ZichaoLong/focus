import { expect, it } from 'vitest';
import { matchPosition } from '../src/components/chat/searchLanding';
import { emptySearchForm, searchFilters } from '../src/focus/conversationSearch';
import { decodeFocusThreadConversationSearchPage } from '../src/focus/httpResponseDecoder';

it('uses local calendar dates and an inclusive last minute without guessing missing endpoints', () => {
  const now = new Date(2026, 0, 4, 17, 30);
  const form = emptySearchForm();
  const midnight = (offset: number) => new Date(2026, 0, 4 + offset).getTime();
  for (const [period, start, end] of [['today', 0, 1], ['yesterday', -1, 0], ['week', -6, 1], ['month', -29, 1]] as const) {
    expect(searchFilters({ ...form, period }, now)).toEqual({ scope: 'all', after_ms: midnight(start), before_ms: midnight(end) });
  }
  form.period = 'custom';
  expect(searchFilters(form)).toBeNull();
  for (const end of ['2026-02-29', '10000-01-01', '2026-02-31']) {
    expect(searchFilters({ ...form, end })).toBeNull();
  }
  form.end = '2026-01-04';
  expect(searchFilters(form)).toEqual({ scope: 'all', before_ms: midnight(1) });
  form.to = '17:29';
  expect(searchFilters(form)?.before_ms).toBe(now.getTime());
  form.start = form.end;
  form.from = '17:30';
  expect(searchFilters(form)).toBeNull();
});

it('accepts time-only messages, checking role, time and excerpt boundaries against the request', () => {
  const match = { kind: 'reply', time_ms: 12, turn_id: 't', item_id: 'i', turn_cursor: null, snippet: 'hi',
    snippet_match_range: { start: 0, end: 0 } };
  const page = { runtime_epoch: 'e', revision: 1, thread_id: 't', query: '', cursor: null,
    next_cursor: null, occurrences: [match], scanned: 2 };
  const decode = (change: object) => decodeFocusThreadConversationSearchPage(
    { ...page, occurrences: [{ ...match, ...change }] }, 't', '', null, { scope: 'replies', before_ms: 13 });
  expect(decode({})).toEqual(page);
  for (const change of [{ kind: 'prompt' }, { kind: 'process' }, { time_ms: 13 }, { time_ms: null },
    { snippet_match_range: { start: 0, end: 2 } }, { unexpected: 'key' }]) expect(decode(change)).toBeNull();
});

it('uses unambiguous context for duplicate terms and declines ambiguous matches', () => {
  const match = { turn_id: 't', item_id: 'i', turn_cursor: null, snippet: 'B needle',
    snippet_match_range: { start: 2, end: 8 } };
  expect(matchPosition('A needle B needle', match)).toBe(11);
  expect(matchPosition('B needle B needle', match)).toBe(-1);
});
