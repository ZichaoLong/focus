import { ref, shallowRef } from 'vue';
import type { ChatTurn } from '../types';
import { FOCUS_HISTORY_PROMPT_LIMIT, normalizedPromptTitle } from './focusHistoryNavigation';
import type { MessageAccess, MessageRef } from './messageAccess';

export function createNearbyPrompts() {
  const rows = shallowRef<ChatTurn[]>([]);
  const active = ref('');
  const older = ref(false);
  const newer = ref(false);
  const loading = ref(false);
  const error = ref(false);
  let request: AbortController | undefined;
  function reset() {
    request?.abort();
    request = undefined;
    rows.value = [];
    active.value = '';
    older.value = newer.value = error.value = loading.value = false;
  }
  async function load(access: MessageAccess, origin: MessageRef, side?: 'older' | 'newer') {
    request?.abort();
    const controller = new AbortController();
    request = controller;
    loading.value = true;
    error.value = false;
    try {
      const read = (direction: 'asc' | 'desc', count: number) =>
        access.scan(origin, 'nearby_prompts', direction, controller.signal, count);
      // Descending is inclusive, so an older extension reads one extra anchor.
      const before = side === 'newer' ? undefined : await read('desc', side ? 21 : 11);
      if (controller.signal.aborted) return;
      const after = side === 'older' ? undefined : await read('asc', side ? 20 : 10);
      if (controller.signal.aborted) return;
      if (!side) active.value = before?.rows[0]?.id ?? '';
      if (before) older.value = before.more;
      if (after) newer.value = after.more;
      const combined = [...(before?.rows ?? []).reverse(), ...(side ? rows.value : []), ...(after?.rows ?? [])];
      const unique = [...new Map(combined.map(row => [row.id, row])).values()];
      if (unique.length > FOCUS_HISTORY_PROMPT_LIMIT) {
        if (side === 'older') newer.value = true;
        else older.value = true;
      }
      rows.value = side === 'older' ? unique.slice(0, FOCUS_HISTORY_PROMPT_LIMIT) : unique.slice(-FOCUS_HISTORY_PROMPT_LIMIT);
    } catch {
      if (!controller.signal.aborted) error.value = true;
    } finally {
      if (request === controller) { request = undefined; loading.value = false; }
    }
  }
  function items() {
    return rows.value.map((row, i) => ({
      id: row.id, no: i + 1, title: normalizedPromptTitle(row.text).title, role: row.role,
      at: row.promptTiming?.submittedAtMs ?? row.codexRecordedAtMs,
    }));
  }
  return { rows, active, older, newer, loading, error, items, load, reset };
}
