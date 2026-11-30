import { computed, reactive, ref, shallowRef } from 'vue';
import { cancelMobileFile, MobileFileBusy, saveMobileFile } from '../lib/mobileHost';
import type { FocusWebApiPort } from './api';
import { chooseFileDestination, saveFileResponse, type FileDestination } from './browserFileSave';
import { fileDownloadErrorKey, fileResponseSize } from './fileTransfer';

export type FileSaveTasks = ReturnType<typeof createFileSaveTasks>;
type Destination = Exclude<FileDestination, { kind: 'download' }>;
export interface FileSaveTask {
  id: number;
  path: string;
  filename: string;
  phase: 'saving' | 'finishing' | 'cancelling' | 'saved' | 'failed';
  received: number;
  total: number | null;
  errorKey: string;
  errorFilename: string;
}

class FileSaveIssue extends Error {
  constructor(readonly key: string, readonly filename = '') { super(key); }
}

export function fileSaveIssue(error: unknown): FileSaveIssue {
  if (error instanceof FileSaveIssue) return error;
  if (error instanceof DOMException) {
    if (error.name === 'NoModificationAllowedError') return new FileSaveIssue('focus.fileDestinationBusy');
    if (error.name === 'QuotaExceededError') return new FileSaveIssue('focus.fileSaveDiskFull');
    if (error.name === 'NotAllowedError') return new FileSaveIssue('focus.fileSavePermission');
  }
  if (error instanceof TypeError) return new FileSaveIssue('focus.fileSaveReadFailed');
  if (error instanceof MobileFileBusy) return new FileSaveIssue('focus.fileMobileBusy', error.filename);
  return new FileSaveIssue(fileDownloadErrorKey(error));
}

export function createFileSaveTasks(api: Pick<FocusWebApiPort, 'fileContent'>) {
  const tasks = shallowRef<FileSaveTask[]>([]);
  const selecting = ref(false);
  const active = computed(() => selecting.value || tasks.value.some(task => task.phase !== 'saved' && task.phase !== 'failed'));
  const writes = new Map<number, { destination: Destination; controller: AbortController }>();
  const timers = new Map<number, ReturnType<typeof setTimeout>>();
  let sequence = 0;
  let disposed = false;

  function remove(task: FileSaveTask): void {
    clearTimeout(timers.get(task.id));
    timers.delete(task.id);
    tasks.value = tasks.value.filter(item => item.id !== task.id);
  }

  async function claimFile(handle: FileSystemFileHandle): Promise<void> {
    for (const [id, { destination }] of writes) {
      if (destination.kind !== 'file') continue;
      const same = handle === destination.handle || await handle.isSameEntry(destination.handle);
      if (same && writes.has(id)) throw new FileSaveIssue('focus.fileDestinationBusy');
    }
  }

  async function write(task: FileSaveTask, destination: Destination, signal: AbortSignal): Promise<void> {
    const response = await api.fileContent(task.path, signal);
    task.total = fileResponseSize(response);
    const progress = (bytes: number) => { task.received = bytes; };
    const finishing = () => {
      if (task.total !== null && task.total !== task.received) throw new FileSaveIssue('focus.fileSaveIncomplete');
      task.phase = 'finishing';
    };
    if (destination.kind === 'mobile') await saveMobileFile(destination, response, signal, progress, finishing);
    else await saveFileResponse(destination.handle, response, signal, progress, finishing);
  }

  async function start(path: string, filename: string, options: {
    signal?: AbortSignal; accepted?: (task: FileSaveTask) => void; retry?: FileSaveTask;
  } = {}): Promise<FileSaveTask | null> {
    if (disposed || options.signal?.aborted) return null;
    if (selecting.value) throw new FileSaveIssue('focus.filePickerBusy');
    selecting.value = true;
    let destination: FileDestination | null = null;
    let task: FileSaveTask;
    const controller = new AbortController();
    try {
      // Call the picker in the original user gesture. Serialize only selection
      // and identity checks, keeping transfers to distinct handles independent.
      destination = await chooseFileDestination(filename);
      if (!destination || disposed || options.signal?.aborted) return null;
      if (destination.kind === 'download') throw new FileSaveIssue('focus.fileDirectSaveUnavailable');
      if (destination.kind === 'file') await claimFile(destination.handle);
      if (disposed || options.signal?.aborted) return null;
      task = reactive<FileSaveTask>({
        id: ++sequence, path, filename: destination.kind === 'file' ? destination.handle.name : filename,
        phase: 'saving', received: 0, total: null, errorKey: '', errorFilename: '',
      });
      writes.set(task.id, { controller, destination });
      if (options.retry) remove(options.retry);
      tasks.value = [...tasks.value, task];
    } finally {
      selecting.value = false;
      if (destination?.kind === 'mobile' && (disposed || options.signal?.aborted)) cancelMobileFile(destination);
    }
    try {
      options.accepted?.(task);
      await write(task, destination, controller.signal);
      task.phase = 'saved';
      if (!disposed) timers.set(task.id, setTimeout(() => remove(task), 5500));
    } catch (error) {
      if (controller.signal.aborted) remove(task);
      else {
        const issue = fileSaveIssue(error);
        task.errorKey = task.phase === 'finishing' && issue.key === 'focus.fileDownloadFailed' ? 'focus.fileSaveCommitFailed' : issue.key;
        task.errorFilename = issue.filename;
        task.phase = 'failed';
      }
    } finally {
      if (destination.kind === 'mobile') cancelMobileFile(destination);
      writes.delete(task.id);
    }
    return task;
  }

  function cancel(task: FileSaveTask): void {
    if (task.phase !== 'saving') return;
    task.phase = 'cancelling';
    writes.get(task.id)?.controller.abort();
  }

  async function retry(task: FileSaveTask): Promise<void> {
    if (task.phase !== 'failed') return;
    try { await start(task.path, task.filename, { retry: task }); }
    catch (error) {
      const issue = fileSaveIssue(error);
      task.errorKey = issue.key;
      task.errorFilename = issue.filename;
    }
  }

  function dispose(): void {
    disposed = true;
    for (const { controller } of writes.values()) controller.abort();
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
    tasks.value = [];
  }

  return { tasks, selecting, active, start, cancel, retry, remove, dispose };
}
