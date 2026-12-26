<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import Dialog from '../components/ui/Dialog.vue';
import Button from '../components/ui/Button.vue';
import Icon from '../components/ui/Icon.vue';
import type { ArchivedBatchActions } from './mutations/archived-batch';
import type { ArchivedBatchOperation, FocusThreadSummary } from './types';

const props = defineProps<{
  connection: string;
  archivedThreads: FocusThreadSummary[];
  archivedLoading: boolean;
  archivedTruncated: boolean;
  archivedLimit: number;
  lifecycleBusyByThread: Record<string, true>;
  archivedBatch: ArchivedBatchActions;
}>();
const emit = defineEmits<{
  refreshArchived: [];
  unarchive: [threadId: string];
  deleteThread: [threadId: string, confirmation: string];
}>();
const { t } = useI18n();
const deleteTarget = ref('');
const deleteConfirmation = ref('');
const { progress, busy, selected } = props.archivedBatch;
const panel = ref<HTMLElement>();
const batchConfirmation = ref('');
const confirming = computed(() => progress.value?.phase === 'confirming');
const phrase = computed(() => t('focus.batchPhrase', { count: progress.value?.items.length ?? 0 }));
const selectable = computed(() => props.archivedThreads.filter(canSelect));
const selection = computed(() => selectable.value.filter(thread => selected.value.has(thread.id)));
const allSelected = computed(() => selection.value.length > 0 && selection.value.length === selectable.value.length);
const counts = computed(() => {
  const values = { pending: 0, success: 0, failed: 0, blocked: 0, skipped: 0, unknown: 0 };
  for (const item of progress.value?.items ?? []) values[item.status]++;
  return values;
});
const runningTitle = computed(() => progress.value?.items.find(i => i.id === progress.value?.current)?.title);
const cleanupWarning = computed(() => progress.value?.items.some(item => item.cleanupWarning));

function canSelect(thread: FocusThreadSummary): boolean {
  return !thread.ephemeral && props.archivedBatch.available(thread.id) && (canUnarchive(thread) || canDelete(thread));
}

function toggleAll(): void {
  if (busy.value || props.archivedLoading) return;
  cancelDelete();
  selected.value = new Set(allSelected.value ? [] : selectable.value.map(t => t.id));
}

function clearSelection(): void {
  cancelDelete();
  selected.value.clear();
}

function begin(operation: ArchivedBatchOperation): void {
  const targets = selection.value;
  if (busy.value || props.archivedLoading || !targets.length) return;
  cancelDelete();
  if (operation === 'delete' && targets.length === 1) {
    requestDelete(targets[0]!);
    return;
  }
  void props.archivedBatch.start(operation, targets);
}

function confirmBatch(): void {
  if (confirming.value && batchConfirmation.value.trim() === phrase.value) {
    void props.archivedBatch.confirm(batchConfirmation.value.trim());
  }
}

function stopActiveBatch(): void {
  if (busy.value) props.archivedBatch.stop();
}

onBeforeUnmount(() => {
  stopActiveBatch();
  if (!progress.value) clearSelection();
});
watch(() => props.connection, value => {
  if (value !== 'connected') {
    cancelDelete();
    stopActiveBatch();
  }
}, { flush: 'sync' });
watch(confirming, () => { batchConfirmation.value = ''; });
watch(() => props.archivedThreads, threads => {
  const visible = new Set(threads.map(t => t.id));
  for (const id of selected.value) if (!visible.has(id)) selected.value.delete(id);
  if (!visible.has(deleteTarget.value)) cancelDelete();
}, { immediate: true });
watch([confirming, selection], () => {
  if (!confirming.value) return;
  const allowed = new Set(selection.value.filter(canDelete).map(t => t.id));
  if (progress.value?.items.some(item => !allowed.has(item.id))) props.archivedBatch.stop();
});

function canUnarchive(thread: FocusThreadSummary): boolean {
  return props.connection === 'connected' && thread.action_capabilities?.unarchive === true;
}

function canDelete(thread: FocusThreadSummary): boolean {
  return props.connection === 'connected' && thread.action_capabilities?.delete === true;
}

function requestDelete(thread: FocusThreadSummary): void {
  if (busy.value || !canDelete(thread) || !props.archivedBatch.available(thread.id)) return;
  deleteTarget.value = thread.id;
  deleteConfirmation.value = '';
  void nextTick(() => panel.value?.querySelector<HTMLInputElement>('.delete-confirm input')?.focus());
}

function cancelDelete(): void {
  deleteTarget.value = '';
  deleteConfirmation.value = '';
}

function confirmDelete(): void {
  if (!deleteTarget.value || deleteConfirmation.value.trim() !== deleteTarget.value) return;
  const target = props.archivedThreads.find((thread) => thread.id === deleteTarget.value);
  if (busy.value || !target || !canDelete(target) || !props.archivedBatch.available(target.id)) return;
  emit('deleteThread', deleteTarget.value, deleteConfirmation.value.trim());
}

</script>

<template>
  <section ref="panel" class="archived-panel">
    <div class="archived-heading">
      <div>
        <div class="settings-label">{{ t('focus.archived') }}</div>
        <div class="settings-description">
          {{ archivedTruncated
            ? t('focus.archivedRecentDescription', { count: archivedLimit })
            : t('focus.archivedDescription') }}
        </div>
      </div>
      <Button size="sm" variant="secondary" :loading="archivedLoading" :disabled="busy" @click="emit('refreshArchived')">
        <Icon name="refresh" size="sm" />
        {{ t('focus.archivedRefresh') }}
      </Button>
    </div>
    <div v-if="progress && !confirming" class="batch-summary" role="status">
      <div class="batch-line">
        <strong>{{ t('focus.batchPhase.' + progress.phase) }}</strong>
        <Button size="sm" variant="secondary" :disabled="progress.phase === 'stopping'" @click="archivedBatch.stop">
          {{ t(busy ? 'focus.batchStop' : 'focus.batchDismiss') }}
        </Button>
      </div>
      <template v-if="progress.phase !== 'preparing'">
        <progress :max="progress.items.length" :value="progress.items.length - counts.pending - (busy ? counts.blocked : 0)" />
        <div v-if="runningTitle" class="batch-current">{{ runningTitle }}</div>
        <div class="batch-counts">
          <span v-for="(count, status) in counts" v-show="count" :key="status">
            {{ t('focus.batchStatus.' + status) }} {{ count }}
          </span>
        </div>
        <div v-if="counts.unknown" class="batch-warning">{{ t('focus.batchUnknown') }}</div>
        <div v-if="cleanupWarning" class="batch-warning">{{ t('focus.batchCleanup') }}</div>
        <div v-if="!busy && counts.blocked" class="batch-warning">{{ t('focus.batchBlocked') }}</div>
        <details v-if="!busy">
          <summary>{{ t('focus.batchDetails') }}</summary>
          <div class="batch-items">
            <div v-for="item in progress.items" :key="item.id">
              <strong>{{ item.title }}</strong> · {{ t('focus.batchStatus.' + item.status) }}
              <code>{{ item.id }}</code>
              <span v-if="item.cleanupWarning" class="batch-warning">{{ t('focus.batchCleanup') }}</span>
              <span v-if="item.detail">{{ item.detail }}</span>
            </div>
          </div>
        </details>
      </template>
      <div v-if="progress.error" class="batch-warning">{{ progress.error }}</div>
    </div>
    <div v-if="archivedThreads.length && !busy" class="batch-toolbar">
      <div class="batch-line">
        <label>
          <input type="checkbox" :checked="allSelected" :indeterminate="!!selection.length && !allSelected"
            :disabled="archivedLoading || !selectable.length" @change="toggleAll" />
          {{ t('focus.batchAll') }}
        </label>
        <span>{{ t('focus.batchSelected', { count: selection.length }) }}</span>
        <Button v-if="selected.size" size="sm" variant="ghost" @click="clearSelection">
          {{ t('focus.batchClear') }}
        </Button>
      </div>
      <div v-if="selection.length" class="archived-actions">
        <Button size="sm" variant="secondary" :disabled="archivedLoading || !selection.every(canUnarchive)"
          @click="begin('unarchive')">{{ t('focus.batchRestore') }}</Button>
        <Button size="sm" variant="danger-soft" :disabled="archivedLoading || !selection.every(canDelete)"
          @click="begin('delete')">{{ t('focus.batchDelete', { count: selection.length }) }}</Button>
      </div>
    </div>
    <div v-if="!archivedLoading && archivedThreads.length === 0" class="archived-empty">
      {{ t('focus.archivedEmpty') }}
    </div>
    <div v-else class="archived-list">
      <article v-for="thread in archivedThreads" :key="thread.id" class="archived-row">
        <div class="archived-identity">
          <input :id="'archive-select-' + thread.id" v-model="selected" type="checkbox" :value="thread.id"
            :aria-label="t('focus.batchSelect', { title: thread.title })"
            :disabled="busy || archivedLoading || !canSelect(thread)" @change="cancelDelete" />
          <div class="archived-meta">
            <label :for="'archive-select-' + thread.id" :title="thread.title"><strong>{{ thread.title }}</strong></label>
            <span>{{ thread.cwd }}</span>
            <code class="archived-thread-id">{{ thread.id }}</code>
          </div>
        </div>
        <div
          v-if="!busy && !selected.size && deleteTarget !== thread.id && (canSelect(thread) || lifecycleBusyByThread[thread.id])"
          class="archived-actions"
        >
          <Button
            size="sm"
            variant="secondary"
            :loading="!!lifecycleBusyByThread[thread.id]"
            v-if="canUnarchive(thread)"
            @click="emit('unarchive', thread.id)"
          >
            {{ t('focus.unarchive') }}
          </Button>
          <Button v-if="canDelete(thread)" size="sm" variant="danger-soft" :disabled="!canSelect(thread)" @click="requestDelete(thread)">
            {{ t('focus.deletePermanently') }}
          </Button>
        </div>
        <form v-else-if="!busy && deleteTarget === thread.id && canDelete(thread)" class="delete-confirm" @submit.prevent="confirmDelete">
          <label>
            <span>{{ t('focus.deleteConfirmLabel') }}</span>
            <input v-model="deleteConfirmation" type="text" autocomplete="off" />
          </label>
          <div>
            <Button type="button" size="sm" variant="secondary" @click="cancelDelete">
              {{ t('focus.cancel') }}
            </Button>
            <Button
              type="submit"
              size="sm"
              variant="danger"
              :loading="!!lifecycleBusyByThread[thread.id]"
              :disabled="deleteConfirmation.trim() !== thread.id"
            >
              {{ t('focus.deleteConfirm') }}
            </Button>
          </div>
        </form>
      </article>
    </div>
  </section>

  <Dialog :open="confirming" :title="t('focus.batchDeleteTitle', { count: progress?.items.length ?? 0 })"
    :description="t('focus.batchDeleteWarning')" initial-focus=".batch-cancel" @close="archivedBatch.stop">
    <div class="batch-items">
      <div v-for="item in progress?.items" :key="item.id">
        <strong>{{ item.title }}</strong>
        <code>{{ item.id }}</code>
      </div>
    </div>
    <form class="delete-confirm" @submit.prevent="confirmBatch">
      <label>
        <span>{{ t('focus.batchConfirmLabel', { phrase }) }}</span>
        <input v-model="batchConfirmation" type="text" autocomplete="off" spellcheck="false" />
      </label>
      <div>
        <Button class="batch-cancel" size="sm" variant="secondary" @click="archivedBatch.stop">
          {{ t('focus.cancel') }}
        </Button>
        <Button type="submit" size="sm" variant="danger" :disabled="batchConfirmation.trim() !== phrase">
          {{ t('focus.deletePermanently') }}
        </Button>
      </div>
    </form>
  </Dialog>
</template>

<style scoped>
.settings-label { font-weight: 500; }
.settings-description { font-size: var(--text-sm); line-height: var(--leading-normal); color: var(--color-text-muted); }
.batch-toolbar, .batch-summary { display: grid; gap: var(--space-2); font-size: var(--text-sm); }
.batch-summary { padding: var(--space-3); background: var(--color-accent-soft); border-radius: var(--radius-md); overflow-wrap: anywhere; }
.batch-line, .batch-counts, .batch-line label, .archived-identity {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}
.batch-line, .batch-counts { flex-wrap: wrap; }
.batch-line > :first-child { margin-right: auto; }
.batch-line label, .batch-summary summary { cursor: pointer; }
.batch-summary progress { width: 100%; accent-color: var(--color-accent); }
.batch-current { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.batch-warning { color: var(--color-danger); }
.batch-items { max-height: min(32vh, 300px); overflow: auto; font-size: var(--text-sm); margin-bottom: var(--space-3); }
.batch-items > div { padding: var(--space-2) 0; overflow-wrap: anywhere; border-bottom: 1px solid var(--color-line); }
.batch-items code, .batch-items span { display: block; font-size: var(--text-xs); }
.batch-items code { color: var(--color-text-muted); user-select: text; }
.archived-identity { min-width: 0; flex: 1; }
input[type=checkbox] { width: 16px; height: 16px; flex: none; margin: 0; accent-color: var(--color-accent); cursor: pointer; }
input[type=checkbox]:disabled { cursor: default; }
.archived-panel,
.archived-list,
.archived-meta,
.delete-confirm,
.delete-confirm label {
  display: flex;
  flex-direction: column;
}
.archived-panel,
.archived-list { gap: var(--space-3); }
.archived-panel { container-type: inline-size; }
.archived-heading,
.archived-row,
.archived-actions,
.delete-confirm > div {
  display: flex;
  align-items: center;
}
.archived-heading,
.archived-row { justify-content: space-between; gap: var(--space-4); }
.archived-list {
  max-height: min(52vh, 520px);
  overflow-y: auto;
}
.archived-row {
  padding: var(--space-3) 0;
  border-top: 1px solid var(--color-line);
}
.archived-meta { min-width: 0; flex: 1; gap: 2px; }
.archived-identity:has(input:enabled) label { cursor: pointer; }
.archived-meta label,
.archived-meta span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.archived-thread-id {
  display: block;
  max-width: 100%;
  overflow-wrap: anywhere;
  white-space: normal;
  cursor: text;
  user-select: text;
  -webkit-user-select: text;
}
.archived-meta span,
.archived-meta code,
.delete-confirm label {
  color: var(--color-text-muted);
  font-size: var(--text-xs);
}
.archived-actions,
.delete-confirm > div { gap: var(--space-2); }
.archived-actions { flex: none; flex-wrap: wrap; }
.delete-confirm { flex: 1; max-width: 420px; gap: var(--space-2); }
.delete-confirm label { gap: var(--space-1); }
.delete-confirm input {
  width: 100%;
  padding: var(--space-2);
  border: 1px solid var(--color-line);
  border-radius: var(--radius-sm);
  outline: none;
  background: var(--color-surface-raised);
  color: var(--color-text);
  font-family: var(--font-mono);
}
.delete-confirm input:focus {
  border-color: var(--color-accent);
  box-shadow: var(--p-focus-ring);
}
.archived-empty {
  padding: var(--space-6) var(--space-3);
  border-top: 1px solid var(--color-line);
  color: var(--color-text-muted);
  text-align: center;
}
@container (max-width: 480px) {
  .archived-heading,
  .archived-row {
    align-items: stretch;
    flex-direction: column;
  }
  .archived-actions,
  .delete-confirm > div {
    justify-content: flex-end;
  }
  .delete-confirm {
    width: 100%;
    max-width: none;
  }
}
</style>
