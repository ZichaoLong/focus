import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFileDownload } from '../src/focus/fileDownload';
import type { FileDownloadApi } from '../src/focus/fileTransfer';
import { createFileSaveTasks } from '../src/focus/fileSaveTasks';
import { normalizeDownloadFilename } from '../src/focus/exportFilename';
import { parseLocalFileHref } from '../src/lib/filePathLinks';
import { FocusApiError } from '../src/focus/types';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function setup(picker = true) {
  const stream = { write: vi.fn(async (_value: Uint8Array) => {}), close: vi.fn(async () => {}), abort: vi.fn(async () => {}) };
  const handle = { name: 'selected.txt', createWritable: vi.fn(async () => stream), isSameEntry: vi.fn(async () => false) };
  const showSaveFilePicker = vi.fn(async () => handle);
  vi.stubGlobal('window', { isSecureContext: true, ...(picker ? { showSaveFilePicker } : {}) });
  const anchor = vi.fn();
  vi.stubGlobal('document', { createElement: anchor });
  const api = {
    fileInfo: vi.fn<FileDownloadApi['fileInfo']>(async path => ({ path: '/work/' + path, name: path, size: 9876 })),
    fileContent: vi.fn<FileDownloadApi['fileContent']>(async () => new Response('hello', { headers: { 'Content-Length': '5' } })),
  };
  const saves = createFileSaveTasks(api);
  return { stream, handle, showSaveFilePicker, anchor, api, saves, state: createFileDownload(api, saves) };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(r => { resolve = r; });
  return { promise, resolve };
}

describe('page-owned file saves', () => {
  it('selects before fetching and reports completion only after final close, using the chosen name and transfer length', async () => {
    const { api, state, saves, showSaveFilePicker, stream } = setup();
    await state.open('report.txt', '/work');
    expect(api.fileContent).not.toHaveBeenCalled();
    state.name.value = '自定.txt';
    const close = deferred<void>();
    stream.close.mockReturnValueOnce(close.promise);
    const saving = state.save();
    expect(showSaveFilePicker).toHaveBeenCalledExactlyOnceWith({ suggestedName: '自定.txt' });
    await vi.waitFor(() => expect(saves.tasks.value[0]?.phase).toBe('finishing'));
    expect(api.fileContent.mock.calls[0]?.[0]).toBe('/work/report.txt');
    expect(stream.write).toHaveBeenCalledExactlyOnceWith(new TextEncoder().encode('hello'));
    expect(state.opened.value && saves.active.value).toBe(true);
    expect(saves.tasks.value[0]).toMatchObject({ filename: 'selected.txt', received: 5, total: 5 });
    close.resolve(); await saving;
    expect(saves.active.value || state.opened.value).toBe(false);
    expect(saves.tasks.value[0]?.phase).toBe('saved');
  });

  it.each(['AbortError', 'SecurityError', 'NotSupportedError'])('never hands off or reads after %s', async reason => {
    const { api, anchor, state, showSaveFilePicker } = setup();
    await state.open('report', '');
    showSaveFilePicker.mockRejectedValueOnce(new DOMException('picker', reason));
    await state.save();
    expect(state.nativePicker.value).toBe(reason === 'AbortError');
    if (reason !== 'AbortError') await state.save();
    expect(api.fileContent).not.toHaveBeenCalled();
    expect(anchor).not.toHaveBeenCalled();
    expect(state.opened.value).toBe(true);
  });

  it('leaves metadata available when there is no destination picker', async () => {
    const { state, api, anchor } = setup(false);
    await state.open('report.txt', ''); await state.save();
    expect(state.nativePicker.value).toBe(false);
    expect(state.info.value?.name).toBe('report.txt');
    expect(api.fileContent).not.toHaveBeenCalled();
    expect(anchor).not.toHaveBeenCalled();
  });

  it('drops late metadata and picker results after closing the originating form', async () => {
    const { state, api, saves, handle, showSaveFilePicker } = setup();
    const meta = deferred<Awaited<ReturnType<FileDownloadApi['fileInfo']>>>();
    api.fileInfo.mockReturnValueOnce(meta.promise);
    const first = state.open('old', '');
    await state.open('current', '');
    meta.resolve({ path: '/old', name: 'old', size: 0 }); await first;
    expect(state.info.value?.name).toBe('current');
    const picker = deferred<typeof handle>();
    showSaveFilePicker.mockReturnValueOnce(picker.promise);
    const saving = state.save();
    expect(saves.active.value).toBe(true);
    state.close(); picker.resolve(handle); await saving;
    expect(api.fileContent).not.toHaveBeenCalled();
    expect(saves.active.value).toBe(false);
  });

  it('keeps reading after dismissal and never closes the next form', async () => {
    const { state, api, saves, stream } = setup();
    const content = deferred<Response>();
    api.fileContent.mockReturnValueOnce(content.promise);
    await state.open('first', '');
    const saving = state.save();
    await vi.waitFor(() => expect(api.fileContent).toHaveBeenCalledOnce());
    state.close(); await state.open('next', '/elsewhere');
    expect(api.fileContent.mock.calls[0]?.[1].aborted).toBe(false);
    content.resolve(new Response('first')); await saving;
    expect(stream.close).toHaveBeenCalledOnce();
    expect(state.opened.value && state.info.value?.name).toBe('next');
    expect(saves.tasks.value[0]?.phase).toBe('saved');
  });

  it('serializes destination claims, rejects aliased handles, and cancels only the chosen job during a stalled read', async () => {
    const { api, saves, stream, handle, showSaveFilePicker } = setup();
    const readerCancelled = vi.fn();
    api.fileContent.mockResolvedValueOnce(new Response(new ReadableStream({ cancel: readerCancelled })));
    const first = saves.start('/one', 'one.txt');
    await vi.waitFor(() => expect(handle.createWritable).toHaveBeenCalledOnce());
    const alias = { ...handle, isSameEntry: vi.fn(async () => true) };
    showSaveFilePicker.mockResolvedValueOnce(alias);
    await expect(saves.start('/two', 'alias.txt')).rejects.toMatchObject({ key: 'focus.fileDestinationBusy' });
    expect(api.fileContent).toHaveBeenCalledTimes(1);
    const secondStream = { ...stream, abort: vi.fn(), close: vi.fn() };
    showSaveFilePicker.mockResolvedValueOnce({ ...handle, createWritable: vi.fn(async () => secondStream) });
    const next = deferred<Response>();
    api.fileContent.mockReturnValueOnce(next.promise);
    const second = saves.start('/two', 'two.txt');
    await vi.waitFor(() => expect(saves.tasks.value.length).toBe(2));
    saves.cancel(saves.tasks.value[0]!);
    await first;
    expect(readerCancelled).toHaveBeenCalledOnce();
    expect(stream.abort).toHaveBeenCalledOnce();
    expect(saves.active.value).toBe(true);
    next.resolve(new Response('two')); await second;
    expect(secondStream.close).toHaveBeenCalledOnce();
    expect(secondStream.abort).not.toHaveBeenCalled();
  });

  it.each([
    ['read', 'focus.fileNotFound'], ['network', 'focus.fileSaveReadFailed'],
    ['write', 'focus.fileSaveDiskFull'], ['denied', 'focus.fileSavePermission'],
    ['close', 'focus.fileSaveCommitFailed'], ['length', 'focus.fileSaveIncomplete'],
  ])('retains a retryable %s failure after dismissal; retry selects afresh', async (failure, key) => {
    const { state, api, saves, stream, showSaveFilePicker } = setup();
    if (failure === 'read') api.fileContent.mockRejectedValueOnce(new FocusApiError('missing', { status: 404, code: 'file_not_found' }));
    if (failure === 'network') api.fileContent.mockResolvedValueOnce(new Response(new ReadableStream({ start(controller) { controller.error(new TypeError('network')); } })));
    if (failure === 'write') stream.write.mockRejectedValueOnce(new DOMException('full', 'QuotaExceededError'));
    if (failure === 'denied') stream.write.mockRejectedValueOnce(new DOMException('read only', 'NotAllowedError'));
    if (failure === 'close') stream.close.mockRejectedValueOnce(new Error('commit failed'));
    if (failure === 'length') api.fileContent.mockResolvedValueOnce(new Response('cut', { headers: { 'Content-Length': '8' } }));
    await state.open('report', ''); await state.save(); state.close();
    const failed = saves.tasks.value[0]!;
    expect(failed.phase).toBe('failed');
    expect(failed.errorKey).toBe(key);
    if (failure !== 'read') expect(stream.abort).toHaveBeenCalledOnce();
    showSaveFilePicker.mockRejectedValueOnce(new DOMException('cancel', 'AbortError'));
    await saves.retry(failed); expect(saves.tasks.value).toEqual([failed]);
    expect(api.fileContent).toHaveBeenCalledOnce();
    await saves.retry(failed);
    expect(showSaveFilePicker).toHaveBeenCalledTimes(3);
    expect(api.fileContent).toHaveBeenCalledTimes(2);
    expect(saves.tasks.value).toHaveLength(1);
    expect(saves.tasks.value[0]?.phase).toBe('saved');
  });

  it.each([{}, { 'Content-Length': '400', 'Content-Encoding': 'gzip' }, { 'Content-Length': '9007199254740999' }])(
    'displays only accepted bytes when the response length is unknown or encoded', async headers => {
      const { api, saves } = setup();
      api.fileContent.mockResolvedValueOnce(new Response('hello', { headers: headers as HeadersInit }));
      const task = await saves.start('/one', 'one');
      expect(task).toMatchObject({ received: 5, total: null, phase: 'saved' });
    },
  );
});

describe('file references and names', () => {
  it('preserves section anchors instead of treating numbered headings as line references', () => {
    expect(parseLocalFileHref('../../note.md#2-使用说明')).toEqual({ path: '../../note.md', anchor: '2-使用说明' });
    expect(parseLocalFileHref('report.html#9.2')).toEqual({ path: 'report.html', anchor: '9.2' });
    expect(parseLocalFileHref('note.md#%E7%AB%A0%E8%8A%82')).toEqual({ path: 'note.md', anchor: '章节' });
    expect(parseLocalFileHref('a.py#L2-L8')).toEqual({ path: 'a.py', line: 2 });
  });
  it.each([
    ['/home/me/report.pdf', '/home/me/report.pdf', undefined],
    ['../report%20%E4%B8%AD%E6%96%87.pdf#L12', '../report 中文.pdf', 12],
    ['/tmp/a.py:12:4', '/tmp/a.py', 12],
    ['report.py:12', 'report.py', 12],
    ['file:///C:/work/a.txt#L2', 'C:/work/a.txt', 2],
    ['C:\\work\\a.txt:10', 'C:\\work\\a.txt', 10],
    ['./a%23b%3Fc.txt', './a#b?c.txt', undefined],
  ])('resolves %s without treating a line reference as part of the file', (href, path, line) => {
    expect(parseLocalFileHref(href)).toEqual({ path, ...(line ? { line } : {}) });
  });
  it.each(['https://example.com/a', '//example.com/a', '#anchor', 'mailto:user@example.com', 'javascript:alert(1)', 'file://other-host/share'])('leaves nonlocal destinations alone: %s', href => {
    expect(parseLocalFileHref(href)).toBeNull();
  });
  it('bounds Unicode names while retaining extensions and protecting Windows names', () => {
    const value = normalizeDownloadFilename('报告'.repeat(200) + '.zip');
    expect(new TextEncoder().encode(value).length).toBeLessThanOrEqual(200);
    expect(value.endsWith('.zip')).toBe(true);
    expect(normalizeDownloadFilename('NUL.txt')).toBe('_NUL.txt');
    expect(normalizeDownloadFilename('archive.tar.gz')).toBe('archive.tar.gz');
    expect(normalizeDownloadFilename(' ../test.txt ')).toBe('-test.txt');
  });
});
