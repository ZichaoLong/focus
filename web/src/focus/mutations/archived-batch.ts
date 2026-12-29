import { computed, ref } from 'vue';
import {
  FocusApiError, type ArchivedBatchOperation, type FocusArchivedBatch,
  type FocusArchivedBatchStep, type FocusThreadSummary,
} from '../types';

interface BatchItem {
  id: string;
  title: string;
  cwd: string;
  status: FocusArchivedBatchStep['status'] | 'pending';
  detail: string;
  cleanupWarning: boolean;
}

interface BatchProgress {
  operation: ArchivedBatchOperation;
  phase: 'preparing' | 'confirming' | 'running' | 'stopping' | 'stopped' | 'finished';
  items: BatchItem[];
  current: string;
  error: string;
}

interface BatchPorts {
  available(id: string): boolean;
  prepare(operation: ArchivedBatchOperation, ids: string[]): Promise<FocusArchivedBatch>;
  step(operation: ArchivedBatchOperation, id: string, token: string, confirmation: string): Promise<FocusArchivedBatchStep>;
  refresh(): Promise<void>;
  reportError(error: unknown): void;
}

export type ArchivedBatchActions = ReturnType<typeof createArchivedBatch>;

/** The server chooses exactly one next target. Never continue from a lost reply. */
export function createArchivedBatch(ports: BatchPorts) {
  const progress = ref<BatchProgress | null>(null);
  const selected = ref(new Set<string>());
  const busy = computed(() => {
    const phase = progress.value?.phase;
    return !!phase && phase !== 'stopped' && phase !== 'finished';
  });
  let plan: FocusArchivedBatch | null = null;

  function stop(): void {
    plan = null;
    const state = progress.value;
    if (state?.phase === 'running') state.phase = 'stopping';
    else if (state?.phase !== 'stopping') progress.value = null;
  }

  async function start(operation: ArchivedBatchOperation, threads: FocusThreadSummary[]): Promise<void> {
    if (busy.value || !threads.length
      || threads.some(t => t.ephemeral || !t.action_capabilities?.[operation] || !ports.available(t.id))) return;
    const ids = threads.map(t => t.id);
    const expected = new Set(ids);
    if (expected.size !== ids.length) return;
    progress.value = {
      operation, phase: 'preparing', current: '', error: '',
      items: threads.map(({ id, title, cwd }) => ({ id, title, cwd, status: 'pending', detail: '', cleanupWarning: false })),
    };
    const state = progress.value;
    try {
      const prepared = await ports.prepare(operation, ids);
      if (state !== progress.value) return;
      if (prepared.operation !== operation || prepared.thread_ids.length !== expected.size
        || prepared.thread_ids.some(id => !expected.delete(id)) || expected.size) {
        throw new Error('Focus returned a different archive selection.');
      }
      plan = prepared;
      if (operation === 'delete') state.phase = 'confirming';
      else await run('');
    } catch (error) {
      if (state !== progress.value) return;
      state.phase = 'stopped';
      state.error = String(error instanceof Error ? error.message : error);
      ports.reportError(error);
    }
  }

  async function run(confirmation: string): Promise<void> {
    const state = progress.value;
    if (!plan || !state || state.phase !== (plan.operation === 'delete' ? 'confirming' : 'preparing')) return;
    const { operation, thread_ids: ids } = plan;
    let { token } = plan;
    plan = null;
    state.phase = 'running';
    const items = new Map(state.items.map(item => [item.id, item]));
    let next = ids[0]!;
    let pendingIndex = 0;
    let successes = 0;
    const blockedAt = new Map<string, number>();
    while (state.phase === 'running' && next) {
      const item = items.get(next);
      // Follow the reviewed order first. A retry requires a later success,
      // even if a faulty response supplies another apparently valid token.
      const admissible = pendingIndex < ids.length ? ids[pendingIndex] === next
        : (blockedAt.get(next) ?? successes) < successes;
      if (!item || !admissible) {
        state.error = 'Focus returned an unexpected archive step.';
        break;
      }
      if (!ports.available(next)) break;
      if (item.status === 'pending') pendingIndex++;
      blockedAt.delete(next);
      state.current = next;
      try {
        const response = await ports.step(operation, next, token, confirmation);
        confirmation = '';
        item.status = response.status;
        const result = response.result;
        item.detail = response.message || result?.upstream_error || result?.outcome_detail || '';
        item.cleanupWarning = result?.focus_cleanup === 'incomplete';
        if (result && item.cleanupWarning) item.detail = result.cleanup_errors.join(' · ');
        if (item.status === 'blocked') blockedAt.set(item.id, successes);
        if (item.status === 'success') successes++;
        if (['unknown', 'success', 'skipped'].includes(item.status)) selected.value.delete(item.id);
        if (item.status === 'unknown') break;
        if (response.next_token === token || (!response.next_thread_id && pendingIndex < ids.length)) {
          state.error = 'Focus returned an invalid archive continuation.';
          break;
        }
        next = response.next_thread_id;
        token = response.next_token;
      } catch (error) {
        if (!(error instanceof FocusApiError && error.effectEvidence === 'pre_effect')) {
          item.status = 'unknown';
          selected.value.delete(item.id);
        }
        state.error = String(error instanceof Error ? error.message : error);
        ports.reportError(error);
        break;
      }
    }
    state.current = '';
    state.phase = next ? 'stopped' : 'finished';
    await ports.refresh();
  }

  return { progress, busy, selected, start, confirm: run, stop, available: ports.available };
}
