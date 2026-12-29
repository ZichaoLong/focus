import { describe, expect, it, vi } from 'vitest';
import { FocusWebApi } from '../src/focus/api';
import { installFocusApiTestHooks, meta, registration } from './focus-api-test-support';

installFocusApiTestHooks();

describe('Focus update API', () => {
  it.each(['cancelling', 'cancelled'] as const)('decodes %s and sends only the exact cancellation ID', async (state) => {
    const operationId = 'b'.repeat(32);
    const fetchMock = vi.fn(async (path: string) => {
      const payload = path === '/api/client/register' ? registration()
        : path === '/api/meta' ? meta : {
          source: { url: 'https://example.com/focus.git', branch: 'main' },
          operation_source: null, operation_id: operationId, target: 'stable', state,
          requested_commit: '', resolved_commit: '', message: '', error: '', preflight: {}, check_result: null, staging_bytes: null,
          updated_at: 1, restart_required: false, installation_started: false,
          phase: state, phase_started_at: 1, last_progress_at: 1, progress: null,
        };
      return new Response(JSON.stringify(payload), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    window.location.hash = '';
    vi.stubGlobal('fetch', fetchMock);
    const api = new FocusWebApi();
    await api.initialize();
    await expect(api.cancelUpdate(operationId)).resolves.toMatchObject({ state, operation_id: operationId });
    expect(fetchMock).toHaveBeenLastCalledWith('/api/update/cancel', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ operation_id: operationId }),
    }));
  });

  it('classifies an update admission refusal as pre-effect', async () => {
    window.location.hash = '';
    const fetchMock = vi.fn(async (path: string) => {
      const payload = path === '/api/client/register'
        ? registration()
        : path === '/api/meta'
          ? meta
          : { error: { code: 'update_rejected', message: 'operation is no longer ready' } };
      return new Response(JSON.stringify(payload), {
        status: path.startsWith('/api/update') ? 409 : 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    const api = new FocusWebApi();
    await api.initialize();

    await expect(api.applyUpdate('a'.repeat(32), 'a'.repeat(32))).rejects.toMatchObject({
      code: 'update_rejected', effectEvidence: 'pre_effect',
    });
  });
});

describe('Mobile server update agent', () => {
  const operation_id = 'b'.repeat(32), installation_id = 'a'.repeat(32);
  const target = { operation_id, installation_id, state: 'checking' };
  const operation = { operation_id, target: 'main', state: 'checking', phase: 'source_checkout',
    requested_commit: 'a'.repeat(40), resolved_commit: '', progress: null, error: '', message: '', last_progress_at: 20 };
  const status = { installation_id, installed: null, request_id: '', operation };
  it('rechecks the operation, submits only its ID and reads back the server journal', async () => {
    const { runMobileServerUpdate } = await import('../src/focus/mobileUpdateAgent');
    const cancelling = { ...operation, state: 'cancelling', phase: 'cancelling' };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json(registration()))
      .mockResolvedValueOnce(Response.json(status))
      .mockResolvedValueOnce(Response.json({
        ...cancelling, source: { url: 'https://example.com/focus.git', branch: 'main' },
        operation_source: { url: 'https://example.com/focus.git', branch: 'main' },
        preflight: {}, check_result: null, staging_bytes: null, updated_at: 20, restart_required: false,
        installation_started: false, phase_started_at: 20,
      }))
      .mockResolvedValueOnce(Response.json({ ...status, operation: cancelling }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(runMobileServerUpdate('cancel', target)).resolves.toMatchObject({ operation: cancelling });
    expect(fetchMock.mock.calls.map(args => args[0])).toEqual(['/api/client/register','/api/update/installation',
      '/api/update/cancel','/api/update/installation']);
    expect(fetchMock.mock.calls[2]![1]).toMatchObject({
      method: 'POST', body: JSON.stringify({ operation_id }),
      headers: { 'X-Focus-Web-Csrf': 'csrf-1', 'X-Focus-Web-Document': 'document-token-1' },
    });
  });
  it.each([
    { ...status, installation_id: 'c'.repeat(32) },
    { ...status, operation: { ...operation, operation_id: 'c'.repeat(32) } },
    { ...status, operation: { ...operation, state: 'ready', resolved_commit: 'a'.repeat(40) } },
    { ...status, operation: { ...operation, state: 'applying' } },
    { ...status, operation: { ...operation, last_progress_at: -1 } },
  ])('does not cancel when installation or state has changed (%#)', async snapshot => {
    const { runMobileServerUpdate } = await import('../src/focus/mobileUpdateAgent');
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json(registration()))
      .mockResolvedValueOnce(Response.json(snapshot));
    vi.stubGlobal('fetch', fetchMock);
    await expect(runMobileServerUpdate('cancel', target)).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
