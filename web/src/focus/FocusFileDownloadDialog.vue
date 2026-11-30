<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import Button from '../components/ui/Button.vue';
import Dialog from '../components/ui/Dialog.vue';
import Input from '../components/ui/Input.vue';
import { useNarrowViewport } from '../composables/useNarrowViewport';
import { createFileDownload } from './fileDownload';
import { formatFileSize, type FileDownloadApi } from './fileTransfer';
import type { FileSaveTasks } from './fileSaveTasks';
import FocusFileSaveStatus from './FocusFileSaveStatus.vue';
import { createFilePreview, filePreviewKind, filePreviewLimit } from './filePreview';
import { createFilePreviewNavigation } from './filePreviewNavigation';
import FocusFilePreview from './FocusFilePreview.vue';

const props = defineProps<{ api: FileDownloadApi; saves: FileSaveTasks }>();
const { t } = useI18n();
const download = createFileDownload(props.api, props.saves);
const preview = createFilePreview(props.api);
const navigation = createFilePreviewNavigation(download, preview);
const narrow = useNarrowViewport();
const maximized = ref(false);
const viewer = ref<InstanceType<typeof FocusFilePreview> | null>(null);
const fillsViewport = computed(() => narrow.value || maximized.value);
const previewKind = computed(() => filePreviewKind(download.info.value?.name ?? ''));
const previewLimit = computed(() => filePreviewLimit(previewKind.value ?? 'text'));
const activityOpen = ref(false);
const tasks = computed(() => props.saves.tasks.value);
const activityLabel = computed(() => {
  const only = tasks.value.length === 1 ? tasks.value[0] : undefined;
  if (only?.phase === 'saving') return t('focus.fileSavingName', { filename: only.filename });
  if (only?.phase === 'finishing') return t('focus.fileSaveFinishing');
  if (only?.phase === 'saved') return t('focus.fileSavedName', { filename: only.filename });
  if (only?.phase === 'failed') return t('focus.fileSaveFailedName', { filename: only.filename });
  return t('focus.fileSaveCount', { count: tasks.value.length });
});
watch(() => tasks.value.length, count => { if (!count) activityOpen.value = false; });
watch(download.busy, async busy => {
  if (busy) {
    await nextTick();
    if (download.opened.value && !activityOpen.value) document.querySelector<HTMLElement>('.file-save-hide')?.focus({ preventScroll: true });
  }
});
watch([download.opened, preview.opened], async ([isOpen, previewOpen]) => {
  if (!isOpen && !previewOpen) maximized.value = false;
  await nextTick();
  if (activityOpen.value) {
    const list = document.querySelector('.file-save-list')?.closest<HTMLElement>('[role=dialog]');
    if (list && !list.contains(document.activeElement)) list.focus({ preventScroll: true });
    return;
  }
  if (!previewOpen) return;
  document.querySelector<HTMLElement>(isOpen ? '.file-download-form input, .file-download-actions button' : '.file-preview-toolbar button')?.focus({ preventScroll: true });
});

function open(path: string, cwd: string, line?: number, anchor?: string): Promise<void> {
  maximized.value = false;
  return navigation.open(path, cwd, line, anchor);
}

function showPreview(): void {
  void navigation.showPreview();
}

function systemBack(): void {
  if (download.opened.value && preview.opened.value) navigation.close();
  else if (!download.opened.value && viewer.value?.closeInfo()) return;
  else if (navigation.canGoBack.value) void navigation.back();
  else navigation.close();
}

onBeforeUnmount(navigation.closeAll);
defineExpose({ open });
</script>

<template>
  <Dialog :open="download.opened.value || preview.opened.value" :title="t(download.opened.value ? 'focus.fileDownloadTitle' : 'focus.filePreviewTitle')"
    :size="download.opened.value ? 'md' : fillsViewport ? 'full' : 'wide'" :height="download.opened.value || fillsViewport ? 'auto' : 'viewport'"
    :padded="download.opened.value" :show-header="download.opened.value" :system-back="systemBack" @update:open="!$event && navigation.close()">
    <form v-if="download.opened.value" class="file-download-form" @submit.prevent="download.save">
      <p class="file-download-path">{{ download.path.value }}</p>
      <p v-if="download.loading.value" role="status">{{ t('focus.fileInfoLoading') }}</p>
      <template v-if="download.info.value">
        <p>{{ t('focus.fileSize', { size: formatFileSize(download.info.value.size) }) }}</p>
        <label class="file-download-label">
          <span>{{ t('focus.exportFilename') }}</span>
          <Input v-model="download.name.value" :disabled="download.busy.value" autocomplete="off" :spellcheck="false" />
        </label>
        <p class="file-download-help">{{ download.filename.value ? t('focus.exportFilenamePreview', { filename: download.filename.value }) : t('focus.exportFilenameRequired') }}</p>
        <p class="file-download-help">{{ t(download.nativePicker.value ? 'focus.fileSavePickerHelp' : 'focus.fileDirectSaveUnavailable') }}</p>
        <p v-if="!previewKind" class="file-download-help">{{ t('focus.filePreviewUnsupported') }}</p>
        <p v-else-if="download.info.value.size > previewLimit" class="file-download-help">{{ t('focus.filePreviewTooLarge', { limit: formatFileSize(previewLimit) }) }}</p>
      </template>
      <FocusFileSaveStatus v-if="download.task.value && tasks.includes(download.task.value)" :task="download.task.value" />
      <p v-if="download.errorKey.value" role="alert">{{ t(download.errorKey.value, { filename: download.errorFilename.value }) }}</p>
      <div class="file-download-actions">
        <Button class="file-save-hide" type="button" variant="secondary" @click="navigation.canGoBack.value && !preview.opened.value ? navigation.back() : navigation.close()">
          {{ t(download.busy.value ? 'focus.fileSaveHide' : 'focus.cancel') }}
        </Button>
        <Button v-if="download.task.value?.phase === 'saving'" type="button" variant="danger-soft" @click="saves.cancel(download.task.value)">{{ t('focus.fileSaveCancel') }}</Button>
        <Button v-if="download.info.value && !preview.opened.value" type="button" variant="secondary" :disabled="!previewKind || download.info.value.size > previewLimit" @click="showPreview">{{ t('focus.filePreviewAction') }}</Button>
        <Button v-if="download.info.value && !download.busy.value" type="submit" variant="primary" :disabled="!download.nativePicker.value || !download.filename.value">
          {{ t('focus.fileSaveAs') }}
        </Button>
      </div>
    </form>
    <FocusFilePreview ref="viewer" v-if="preview.opened.value" v-show="!download.opened.value" :preview="preview"
      :can-go-back="navigation.canGoBack.value" :restore-view="navigation.restoreView.value"
      :can-maximize="!narrow" :maximized="maximized" @toggle-maximized="maximized = !maximized"
      @close="navigation.close()" @back="navigation.back()" @download="navigation.showDownload()"
      @open-file="navigation.openLinkedFile" @restored="navigation.restored()" />
    <template v-if="tasks.length" #foot>
      <Button variant="secondary" size="sm" class="file-save-indicator" @click="activityOpen = true">{{ activityLabel }}</Button>
    </template>
  </Dialog>
  <Teleport to="body">
    <div v-if="tasks.length && !download.opened.value && !preview.opened.value" class="file-save-notice" role="status">
      <Button variant="secondary" size="sm" class="file-save-indicator" @click="activityOpen = true">{{ activityLabel }}</Button>
    </div>
  </Teleport>
  <Dialog :open="activityOpen" :title="t('focus.fileSaveActivity')" @update:open="activityOpen = $event">
    <ul class="file-save-list">
      <li v-for="task in tasks" :key="task.id">
        <strong>{{ task.filename }}</strong>
        <FocusFileSaveStatus :task="task" />
        <div class="file-download-actions">
          <Button v-if="task.phase === 'saving'" variant="danger-soft" size="sm" @click="saves.cancel(task)">{{ t('focus.fileSaveCancel') }}</Button>
          <template v-if="task.phase === 'failed'">
            <Button variant="secondary" size="sm" @click="saves.remove(task)">{{ t('focus.fileSaveDismiss') }}</Button>
            <Button size="sm" :disabled="saves.selecting.value" @click="saves.retry(task)">{{ t('focus.fileSaveRetry') }}</Button>
          </template>
        </div>
      </li>
    </ul>
  </Dialog>
</template>

<style scoped>
.file-download-form, .file-download-label { display: flex; flex-direction: column; gap: var(--space-2); }
.file-download-form { gap: var(--space-4); }
.file-download-form p { margin: 0; overflow-wrap: anywhere; }
.file-download-path { font-family: var(--font-mono); }
.file-download-help { color: var(--color-text-muted); font-size: var(--text-sm); }
.file-download-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: var(--space-2); }
.file-save-notice { position: fixed; inset-block-start: calc(var(--app-top, 0px) + 3.5rem); inset-inline-end: var(--space-4);
  z-index: var(--z-overlay); max-width: calc(100% - var(--space-6)); }
.file-save-indicator { max-width: 100%; }
.file-save-indicator :deep(.ui-button__content) { display: block; overflow: hidden; text-overflow: ellipsis; }
.file-save-list { list-style: none; margin: 0; padding: 0; }
.file-save-list li { overflow-wrap: anywhere; padding: var(--space-3) 0; }
.file-save-list li + li { border-top: 1px solid var(--color-line); }
.file-save-list p { margin: var(--space-1) 0; }
</style>
