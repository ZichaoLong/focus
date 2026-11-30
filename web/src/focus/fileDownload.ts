import { computed, ref, shallowRef } from 'vue';
import { fileDownloadErrorKey, type FileDownloadApi } from './fileTransfer';
import { canChooseFileDestination } from './browserFileSave';
import { normalizeDownloadFilename } from './exportFilename';
import { fileSaveIssue, type FileSaveTask, type FileSaveTasks } from './fileSaveTasks';
import type { FocusFileInfo } from './types';

export function createFileDownload(api: FileDownloadApi, saves: FileSaveTasks) {
  const opened = ref(false);
  const path = ref('');
  const info = shallowRef<FocusFileInfo | null>(null);
  const name = ref('');
  const filename = computed(() => normalizeDownloadFilename(name.value));
  const loading = ref(false);
  const busy = ref(false);
  const errorKey = ref('');
  const errorFilename = ref('');
  const task = shallowRef<FileSaveTask | null>(null);
  const nativePicker = ref(canChooseFileDestination());
  let form: AbortController | null = null;

  function close(): void {
    form?.abort();
    form = null;
    opened.value = false;
    loading.value = false;
    busy.value = false;
    info.value = null;
    task.value = null;
    path.value = '';
    name.value = '';
    errorKey.value = '';
    errorFilename.value = '';
  }

  async function open(filePath: string, cwd: string): Promise<void> {
    close();
    const controller = new AbortController();
    form = controller;
    opened.value = true;
    path.value = filePath;
    loading.value = true;
    nativePicker.value = canChooseFileDestination();
    try {
      const result = await api.fileInfo(filePath, cwd, controller.signal);
      if (controller.signal.aborted) return;
      info.value = result;
      path.value = result.path;
      name.value = result.name;
    } catch (error) {
      if (!controller.signal.aborted) errorKey.value = fileDownloadErrorKey(error);
    } finally {
      if (!controller.signal.aborted) loading.value = false;
    }
  }

  async function save(): Promise<void> {
    const target = info.value, signal = form?.signal;
    if (!target || !signal || !filename.value || busy.value || !nativePicker.value) return;
    busy.value = true;
    errorKey.value = '';
    errorFilename.value = '';
    try {
      const result = await saves.start(target.path, filename.value, {
        signal, retry: task.value?.phase === 'failed' ? task.value : undefined,
        accepted: value => { task.value = value; },
      });
      if (!signal.aborted && result?.phase === 'saved') close();
    } catch (error) {
      if (signal.aborted) return;
      const issue = fileSaveIssue(error);
      if (issue.key === 'focus.fileDirectSaveUnavailable') nativePicker.value = false;
      else { errorKey.value = issue.key; errorFilename.value = issue.filename; }
    } finally {
      if (!signal.aborted) busy.value = false;
    }
  }
  return { opened, path, info, name, filename, loading, busy, errorKey, errorFilename, task, nativePicker, open, close, save };
}
