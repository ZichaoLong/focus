import { downloadBlob } from '../lib/download';
import { hasMobileFeature, chooseMobileFile, saveMobileFile, type MobileFileDestination } from '../lib/mobileHost';
/** Shared native save-picker policy; callers own content and fallback UX. */
export type FileDestination = MobileFileDestination | { kind: 'download' } | { kind: 'file'; handle: FileSystemFileHandle };
type FilePickerType = { description: string; accept: Record<string, string[]> };
type SavePickerWindow = Window & {
  showSaveFilePicker?: (options: {
    suggestedName: string;
    types?: FilePickerType[];
  }) => Promise<FileSystemFileHandle>;
};

export function canChooseFileDestination(): boolean {
  if (typeof window === 'undefined') return false;
  const browser = window as SavePickerWindow;
  return hasMobileFeature('save') || !!browser.isSecureContext && typeof browser.showSaveFilePicker === 'function';
}

export async function chooseFileDestination(
  filename: string, types?: FilePickerType[],
): Promise<FileDestination | null> {
  const browser = window as SavePickerWindow;
  if (hasMobileFeature('save')) return chooseMobileFile(filename);
  if (!canChooseFileDestination()) return { kind: 'download' };
  try {
    // Must run inside the confirmation gesture, before any network read.
    const handle = await browser.showSaveFilePicker!({ suggestedName: filename, ...(types ? { types } : {}) });
    return { kind: 'file', handle };
  } catch (error) {
    if (error instanceof DOMException) {
      if (error.name === 'AbortError') return null;
      if (error.name === 'SecurityError' || error.name === 'NotSupportedError') return { kind: 'download' };
    }
    throw error;
  }
}

/** Stream a response to staged disk writes, with cancellation and backpressure. */
export async function saveFileResponse(
  handle: FileSystemFileHandle, response: Response, signal: AbortSignal,
  progress: (bytes: number) => void, finishing?: () => void,
): Promise<void> {
  if (!response.body) throw new Error('Missing file content.');
  const reader = response.body.getReader();
  const stopReading = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', stopReading, { once: true });
  let stream: FileSystemWritableFileStream | undefined;
  try {
    signal.throwIfAborted();
    // Browsers supporting exclusive mode can also refuse a writer in another tab.
    const options = { keepExistingData: false, mode: 'exclusive' };
    stream = await handle.createWritable(options);
    signal.throwIfAborted();
    let received = 0;
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      await stream.write(value);
      received += value.byteLength;
      progress(received);
    }
    finishing?.();
    await stream.close();
  } catch (error) {
    await stream?.abort().catch(() => {});
    throw error;
  } finally {
    signal.removeEventListener('abort', stopReading);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function saveExportBlob(destination: FileDestination, blob: Blob, filename: string, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  if (destination.kind === 'mobile') return saveMobileFile(destination, new Response(blob), signal);
  if (destination.kind === 'download') {
    downloadBlob(blob, filename);
    return;
  }
  // Do not open a writable stream until the complete export is available.
  const stream = await destination.handle.createWritable();
  try {
    signal?.throwIfAborted();
    await stream.write(blob);
    signal?.throwIfAborted();
    await stream.close();
  } catch (error) {
    // Discard staged writes where possible, preserving the original failure.
    await stream.abort().catch(() => {});
    throw error;
  }
}
