import { describe, expect, it } from 'vitest';
import {
  decodeFocusArchivedBatch, decodeFocusArchivedBatchStep,
} from '../../../src/focus/httpResponseDecoder';
import { FocusApiError, type FocusArchivedBatchStep } from '../../../src/focus/types';
import { deferred, harness, installMutationActionsTestHooks, lifecycleResult, thread } from './mutation-actions-test-support';

installMutationActionsTestHooks();

const ids = ['parent', 'child'];
const rows = ids.map(id => ({
  ...thread(id), status: 'notLoaded',
  action_capabilities: {
    delete: true, unarchive: true, close: false, rename: false, archive: false,
    compact: false, fork: false, export: false, review: false, goal: false,
  },
}));
const plan = { operation: 'delete', thread_ids: ids, token: 'a'.repeat(48) };
const phrase = 'Delete 2 threads';

function step(id: string, status: FocusArchivedBatchStep['status'], next = ''): FocusArchivedBatchStep {
  const outcome = status === 'unknown' || status === 'success' ? status : 'error';
  return { thread_id: id, status, operation: 'delete', message: '', next_thread_id: next,
    next_token: next ? (id === 'parent' ? 'b' : 'c').repeat(48) : '',
    result: { ...lifecycleResult(outcome), thread_id: id } };
}

async function prepared() {
  const h = harness();
  h.api.prepareArchivedBatch.mockResolvedValue(plan);
  const batch = h.actions.archivedBatch;
  batch.selected.value = new Set(ids);
  await batch.start('delete', rows);
  expect(batch.progress.value?.phase).toBe('confirming');
  expect(h.api.stepArchivedBatch).not.toHaveBeenCalled();
  return { ...h, batch };
}

describe('archived thread batch actions', () => {
  it('only accepts a permutation of the exact eligible targets and retires a cancelled read', async () => {
    const h = harness();
    const batch = h.actions.archivedBatch;
    await batch.start('delete', []);
    await batch.start('delete', [{ ...rows[0]!, ephemeral: true }]);
    await batch.start('delete', [rows[0]!, rows[0]!]);
    await batch.start('delete', [rows[0]!, thread()]);
    expect(h.api.prepareArchivedBatch).not.toHaveBeenCalled();
    h.api.prepareArchivedBatch.mockResolvedValueOnce({ ...plan, thread_ids: ['child', 'extra'] });
    await batch.start('delete', rows);
    await batch.confirm(phrase);
    expect(batch.progress.value?.phase).toBe('stopped');
    const pending = deferred<typeof plan>();
    h.api.prepareArchivedBatch.mockReturnValueOnce(pending.promise);
    const preparing = batch.start('delete', rows);
    batch.stop();
    pending.resolve(plan);
    await preparing;
    await batch.confirm(phrase);
    expect(batch.progress.value).toBeNull();
    expect(h.api.stepArchivedBatch).not.toHaveBeenCalled();
  });

  it('prepares one exact target, waits for review and dispatches once', async () => {
    const h = harness();
    const batch = h.actions.archivedBatch;
    const row = { ...rows[0]!, cwd: '/work/review' };
    h.api.prepareArchivedBatch.mockResolvedValue({ ...plan, thread_ids: [row.id] });
    h.api.stepArchivedBatch.mockResolvedValue(step(row.id, 'success'));
    await batch.start('delete', [row]);
    expect(batch.progress.value).toMatchObject({
      phase: 'confirming', items: [{ id: row.id, title: row.title, cwd: row.cwd }],
    });
    expect(h.api.stepArchivedBatch).not.toHaveBeenCalled();
    await batch.confirm('Delete 1 thread');
    await batch.confirm('Delete 1 thread');
    expect(h.api.stepArchivedBatch.mock.calls).toEqual([['delete', row.id, plan.token, 'Delete 1 thread']]);
    expect(batch.progress.value?.phase).toBe('finished');
    expect(h.settleDeletedThread).toHaveBeenCalledOnce();
  });

  it('runs one request at a time, retries after progress and preserves cleanup warnings', async () => {
    const h = await prepared();
    const first = deferred<FocusArchivedBatchStep>();
    const child = step('child', 'success', 'parent');
    child.result = { ...child.result!, focus_cleanup: 'incomplete', cleanup_errors: ['attachment'] };
    h.api.stepArchivedBatch.mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce(child).mockResolvedValueOnce(step('parent', 'success'));
    const running = h.batch.confirm(phrase);
    await h.batch.confirm(phrase);
    await h.batch.start('delete', rows);
    expect(h.api.stepArchivedBatch).toHaveBeenCalledOnce();
    expect(h.batch.available('parent')).toBe(false);
    first.resolve(step('parent', 'blocked', 'child'));
    await running;
    expect(h.api.stepArchivedBatch.mock.calls).toEqual([
      ['delete', 'parent', plan.token, phrase],
      ['delete', 'child', 'b'.repeat(48), ''],
      ['delete', 'parent', 'c'.repeat(48), ''],
    ]);
    expect(h.batch.progress.value?.items[1]).toMatchObject({ status: 'success', cleanupWarning: true, detail: 'attachment' });
    expect(h.batch.selected.value.size).toBe(0);
    expect(h.batch.busy.value).toBe(false);
    expect(h.settleDeletedThread).toHaveBeenCalledTimes(2);
    expect(h.refreshThreads).toHaveBeenCalledOnce();
    expect(h.refreshArchivedThreads).toHaveBeenCalledOnce();
  });

  it.each(['stop', 'disconnect'])('waits for the in-flight response on %s and keeps pending selections', async mode => {
    const h = await prepared();
    const first = deferred<FocusArchivedBatchStep>();
    h.api.stepArchivedBatch.mockReturnValueOnce(first.promise);
    const running = h.batch.confirm(phrase);
    if (mode === 'stop') h.batch.stop();
    else h.connection.value = 'disconnected';
    first.resolve(step('parent', 'success', 'child'));
    await running;
    expect(h.api.stepArchivedBatch).toHaveBeenCalledOnce();
    expect(h.batch.progress.value?.phase).toBe('stopped');
    expect([...h.batch.selected.value]).toEqual(['child']);
  });

  it('keeps an unknown target locked and never sends the next request', async () => {
    const h = await prepared();
    h.api.stepArchivedBatch.mockResolvedValueOnce(step('parent', 'unknown'));
    await h.batch.confirm(phrase);
    expect(h.batch.progress.value?.phase).toBe('stopped');
    expect(h.batch.available('parent')).toBe(false);
    expect(h.actions.unknownLifecycleMutations.value[0]).toMatchObject({
      threadId: 'parent', operation: 'delete', mutationId: 'mutation-a',
    });
    expect([...h.batch.selected.value]).toEqual(['child']);
    expect(h.api.stepArchivedBatch).toHaveBeenCalledOnce();
  });

  it.each(['lost reply', 'wrong id', 'expired'])('stops without replay on %s', async mode => {
    const h = await prepared();
    if (mode === 'wrong id') h.api.stepArchivedBatch.mockResolvedValueOnce(step('other', 'success'));
    else h.api.stepArchivedBatch.mockRejectedValueOnce(mode === 'expired' ? new FocusApiError('expired', {
      code: 'stale_archived_batch', status: 409, effectEvidence: 'pre_effect',
    }) : new Error('lost reply'));
    await h.batch.confirm(phrase);
    expect(h.batch.progress.value?.items.map(item => item.status)).toEqual([mode === 'expired' ? 'pending' : 'unknown', 'pending']);
    expect(h.invalidateWireProjection).toHaveBeenCalledTimes(mode === 'expired' ? 0 : 1);
    expect(h.settleDeletedThread).not.toHaveBeenCalled();
    expect(h.api.stepArchivedBatch).toHaveBeenCalledOnce();
  });

  it('rejects a retry with no subsequent success, missing steps and unselected targets', async () => {
    for (const next of ['child', '', 'outside']) {
      const h = await prepared();
      h.api.stepArchivedBatch.mockResolvedValueOnce(step('parent', 'blocked', next))
        .mockResolvedValueOnce(step('child', 'failed', 'parent'));
      await h.batch.confirm(phrase);
      expect(h.batch.progress.value?.phase).toBe('stopped');
      expect(h.api.stepArchivedBatch).toHaveBeenCalledTimes(next === 'child' ? 2 : 1);
      expect([...h.batch.selected.value]).toEqual(ids);
    }
  });

  it('rejects inconsistent wire responses before settlement', () => {
    expect(decodeFocusArchivedBatch(plan)).toEqual(plan);
    const single = { ...plan, thread_ids: ['a'] };
    expect(decodeFocusArchivedBatch(single)).toEqual(single);
    for (const change of [{ thread_ids: [] }, { thread_ids: ['a', 'a'] }, { token: 'x' }, { extra: 1 }]) {
      expect(decodeFocusArchivedBatch({ ...plan, ...change })).toBeNull();
    }
    const first = step('parent', 'blocked', 'child');
    expect(decodeFocusArchivedBatchStep(first)).toEqual(first);
    for (const change of [{ status: 'success' }, { status: 'unknown' }, { result: null }, { operation: 'unarchive' },
      { thread_id: 'other' }, { next_token: '' }, { next_thread_id: 'parent' }, { extra: true }]) {
      expect(decodeFocusArchivedBatchStep({ ...first, ...change })).toBeNull();
    }
    expect(decodeFocusArchivedBatchStep(step('parent', 'unknown', 'child'))).toBeNull();
  });
});
