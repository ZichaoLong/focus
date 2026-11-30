import type { FocusWebApiPort } from './api';
import { FocusApiError } from './types';

export type FileDownloadApi = Pick<FocusWebApiPort, 'fileInfo' | 'fileContent'>;

export function formatFileSize(bytes: number): string {
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  let index = 0;
  while (bytes >= 1024 && index < units.length - 1) { bytes /= 1024; index += 1; }
  return `${index ? bytes.toFixed(1) : bytes} ${units[index]}`;
}

export function fileDownloadErrorKey(error: unknown): string {
  if (error instanceof FocusApiError) {
    if (error.status === 401) return 'focus.fileLoginRequired';
    const keys: Record<string, string> = {
      file_not_found: 'focus.fileNotFound',
      file_not_regular: 'focus.fileNotRegular',
      file_unreadable: 'focus.fileUnreadable',
      file_base_required: 'focus.fileBaseRequired',
      file_unavailable: 'focus.fileUnavailablePath',
      invalid_file_request: 'focus.fileUnavailablePath',
    };
    return keys[error.code] ?? 'focus.fileDownloadFailed';
  }
  return 'focus.fileDownloadFailed';
}

export function fileResponseSize(response: Response): number | null {
  const encoding = response.headers.get('Content-Encoding');
  const length = response.headers.get('Content-Length');
  if ((encoding && encoding.toLowerCase() !== 'identity') || !length || !/^\d+$/.test(length)) return null;
  const bytes = Number(length);
  return Number.isSafeInteger(bytes) ? bytes : null;
}
