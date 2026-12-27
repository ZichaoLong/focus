import type { SearchFilters, FocusConversationSearchOccurrence } from './types';

export const periods = ['any', 'today', 'yesterday', 'week', 'month', 'custom'] as const;
export type SearchForm = {
  query: string; scope: SearchFilters['scope']; period: typeof periods[number];
  process: boolean; unknown: boolean; start: string; end: string; from: string; to: string;
};

export interface SearchView {
  form?: SearchForm;
  selected: number;
  scanned: number;
  previous: boolean;
  paused: boolean;
}

export function emptySearchForm(): SearchForm {
  return { query: '', scope: 'all', period: 'any', process: false, unknown: false, start: '', end: '', from: '', to: '' };
}

/** Resolve local calendar boundaries once per search, preserving DST and inclusive end dates/minutes. */
export function searchFilters(form: SearchForm, now = new Date()): SearchFilters | null {
  const filters: SearchFilters = { scope: form.scope };
  if (form.process && (form.scope === 'all' || form.scope === 'replies')) filters.include_process = true;
  if (form.period === 'any') return filters;
  if (form.unknown) filters.include_unknown = true;
  if (form.period === 'custom') {
    if ((!form.start && !form.end) || (form.from && !form.start) || (form.to && !form.end)) return null;
    for (const date of [form.start, form.end]) {
      if (!date) continue;
      const parsed = new Date(date + 'T00:00:00Z');
      if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) return null;
    }
    if (form.start) filters.after_ms = new Date(form.start + 'T' + (form.from || '00:00')).getTime();
    if (form.end) {
      const end = new Date(form.end + 'T' + (form.to || '00:00'));
      if (form.to) end.setTime(end.getTime() + 60_000);
      else end.setDate(end.getDate() + 1);
      filters.before_ms = end.getTime();
    }
  } else {
    const midnight = (offset: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset).getTime();
    filters.after_ms = midnight({ today: 0, yesterday: -1, week: -6, month: -29 }[form.period]);
    filters.before_ms = midnight(form.period === 'yesterday' ? 0 : 1);
  }
  if ([filters.after_ms, filters.before_ms].some(ms => ms !== undefined && (!Number.isFinite(ms) || ms < 0))
    || (filters.after_ms !== undefined && filters.before_ms !== undefined && filters.after_ms >= filters.before_ms)) return null;
  return filters;
}

export interface ConversationSearchSnippetParts {
  before: string;
  match: string;
  after: string;
}

/** Slice an admitted upstream UTF-16 range without reparsing or HTML injection. */
export function splitConversationSearchSnippet(
  occurrence: FocusConversationSearchOccurrence,
): ConversationSearchSnippetParts {
  const { snippet, snippet_match_range: range } = occurrence;
  return {
    before: snippet.slice(0, range.start),
    match: snippet.slice(range.start, range.end),
    after: snippet.slice(range.end),
  };
}
