import { afterAll, beforeAll, expect, it } from 'vitest';
import { chromium, type Browser } from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { meta, registration, updateStatus } from './focus-api-test-support';
import { thread } from './focus_client/support';

let server: ViteDevServer, browser: Browser, url: string;
const cacheDir = mkdtempSync(join(tmpdir(), 'focus-archive-browser-'));
beforeAll(async () => {
  server = await createServer({ cacheDir, logLevel: 'error', optimizeDeps: { noDiscovery: true, include: ['vue', 'vue-i18n'] }, server: { host: '127.0.0.1', port: 0 } });
  await server.listen();
  const address = server.httpServer!.address();
  if (!address || typeof address === 'string') throw new Error('Missing local address');
  url = `http://127.0.0.1:${address.port}/`;
  browser = await chromium.launch({ headless: true, ...(process.env.FOCUS_TEST_CHROMIUM_EXECUTABLE ? { executablePath: process.env.FOCUS_TEST_CHROMIUM_EXECUTABLE } : {}) });
}, 60_000);
afterAll(async () => { await browser?.close(); await server?.close(); rmSync(cacheDir, { recursive: true, force: true }); });

it.each([1280, 390])('checks the exact selection, follows fork order and stops between restores at %s', async width => {
  const zh = width === 390;
  const page = await browser.newPage({ locale: zh ? 'zh-CN' : 'en-US', viewport: { width, height: 900 } });
  page.setDefaultTimeout(10_000);
  const errors: string[] = [];
  const steps: { thread_id: string; operation: string; confirmation: string; token: string }[] = [];
  const titles = ['Parent', 'Fork', 'Later', 'Locked', 'Direct', 'Checked'];
  const original = titles.map((title, index) => ({
    ...thread(), name: title, title, source: 'cli', ephemeral: false, session_id: '', parent_thread_id: '',
    can_accept_direct_input: true, thread_source: '', agent_nickname: '', agent_role: '', subagent_kind: '',
    id: '00000000-0000-4000-8000-00000000000' + index,
    action_capabilities: { ...thread().action_capabilities, delete: index !== 3, unarchive: index !== 3 },
  }));
  const [parent, fork, later] = original.map(row => row.id);
  let rows = [...original], queue: string[] = [];
  let archivedReads = 0, revision = 0;
  let notify!: (event: object) => void;
  let release!: () => void;
  const restore = new Promise<void>(resolve => { release = resolve; });
  page.on('pageerror', error => errors.push(error.message));
  await page.routeWebSocket('**/api/events?*', socket => {
    notify = event => socket.send(JSON.stringify({ runtime_epoch: 'epoch-1', revision: ++revision, ...event }));
    socket.onMessage(message => { if (message === 'ping') socket.send('pong'); });
    setTimeout(() => socket.send(JSON.stringify({ type: 'hello', runtime_epoch: 'epoch-1', revision: 0 })), 20);
  });
  await page.route('**/api/**', async route => {
    const request = route.request(), { pathname: path, searchParams } = new URL(request.url());
    let payload: unknown;
    if (path === '/api/client/register') payload = registration();
    else if (path === '/api/meta') payload = { ...meta, writer_profile: { selected_thread_id: '', working_dir: '/work', scope_generation: 1 } };
    else if (path === '/api/settings/next-turn') payload = { runtime_epoch: 'epoch-1', revision: 0, next_turn_settings: meta.next_turn_settings };
    else if (path === '/api/operator-status') payload = { status: 'ok', observed_at: 1, poll_after_seconds: 60, warnings: [], runtime_loop: {} };
    else if (path === '/api/settings/data-retention') payload = { records_days: 30, attachments_days: 30 };
    else if (path === '/api/settings/open-threads') payload = { enabled: true, warning: 'none' };
    else if (path === '/api/update') payload = updateStatus('idle');
    else if (path === '/api/backend-reset') payload = {
      instance: 'default', status: 'unavailable', reason_code: '', reason_text: '', expected_connection_generation: 0,
      pending_request_count: 0, running_binding_count: 0, attached_binding_count: 0, active_loaded_thread_count: 0,
      loaded_thread_count: 0, runtime_verification_failed: false,
    };
    else if (path === '/api/threads') {
      const archived = searchParams.get('archived') === 'true';
      if (archived) archivedReads++;
      payload = { runtime_epoch: 'epoch-1', revision, scope: searchParams.get('scope') ?? 'global',
        archived, limit: 100, truncated: true, threads: archived ? rows : [] };
    } else if (path === '/api/archived-batch') {
      const { operation, thread_ids } = request.postDataJSON();
      queue = operation === 'delete' ? [...thread_ids].reverse() : [...thread_ids];
      payload = { operation, thread_ids: queue, token: 'a'.repeat(48) };
    } else if (path === '/api/archived-batch/step') {
      const body = request.postDataJSON();
      steps.push(body);
      const { operation, thread_id } = body;
      if (operation === 'unarchive') await restore;
      if (queue.shift() !== thread_id) errors.push('Out of order');
      const blocked = operation === 'delete' && thread_id === parent;
      if (!blocked) rows = rows.filter(t => t.id !== thread_id);
      payload = { operation, thread_id, status: blocked ? 'blocked' : 'success', message: '',
        result: { thread_id, upstream_outcome: blocked ? 'error' : 'success', focus_cleanup: blocked ? 'skipped' : 'complete',
          cleanup_errors: [], ...(blocked ? { upstream_error: 'external fork' } : {}) },
        next_thread_id: queue[0] ?? '', next_token: queue.length ? 'b'.repeat(48) : '' };
    } else { await route.fulfill({ status: 404, json: { error: { code: 'unavailable', message: path } } }); return; }
    await route.fulfill({ json: payload });
  });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const panel = page.locator('.archived-panel');
  const select = (name: string) => panel.getByRole('checkbox', { name: new RegExp(name) });
  const checkWidth = async () => {
    for (const element of await page.locator('.archived-panel, .batch-items, .delete-confirm').all()) {
      const bounds = await element.boundingBox();
      if (!bounds) continue;
      expect(bounds.x).toBeGreaterThanOrEqual(0);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(width + 1);
      expect(await element.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    }
  };
  try {
    await page.goto(url, { timeout: 30_000 });
    await page.getByRole('button', { name: zh ? /设置/ : /settings/i }).first().click({ timeout: 30_000 });
    const settings = page.getByRole('dialog', { name: 'Focus Web', exact: true });
    const tabs = settings.locator('.settings-sections');
    await tabs.waitFor();
    await settings.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)));
    const geometry = () => settings.evaluate(el => {
      const { x, y, width } = el.getBoundingClientRect();
      const nav = el.querySelector('.settings-sections')!.getBoundingClientRect();
      return { x, y, width, tabX: nav.x, tabY: nav.y, tabWidth: nav.width };
    });
    const initial = await geometry();
    expect(initial.width).toBe(Math.min(640, width - 48));
    for (const index of [2, 3, 0, 1]) {
      await tabs.getByRole('tab').nth(index).click();
      expect(await geometry()).toEqual(initial);
    }
    await select('Parent').waitFor();
    expect(await select('Locked').isDisabled()).toBe(true);
    const dialog = page.getByRole('dialog').filter({ has: page.locator('.batch-cancel') });
    const removeLabel = zh ? '永久删除' : 'Delete permanently';
    const confirm = dialog.getByRole('button', { name: removeLabel, exact: true });
    const entry = dialog.getByRole('textbox');
    const one = zh ? '删除 1 项' : 'Delete 1 thread';
    const finished = panel.getByText(zh ? '操作已结束' : 'Operation finished');
    const direct = panel.locator('.archived-row').filter({ hasText: 'Direct' }).getByRole('button', { name: removeLabel });
    await direct.click();
    await entry.fill(one);
    rows = rows.map(row => row.title === 'Direct' ? { ...row, cwd: '/work/changed' } : row);
    notify({ type: 'thread_invalidated', reason: 'thread/archived', thread_id: original[4]!.id });
    await dialog.waitFor({ state: 'detached' });
    expect(steps).toHaveLength(0);
    expect(await select('Direct').isChecked()).toBe(false);

    for (const row of rows.slice(4)) {
      if (row.title === 'Direct') await direct.click();
      else {
        await panel.getByText(row.title, { exact: true }).click();
        expect(await select(row.title).isChecked()).toBe(true);
        await button(zh ? '永久删除 1 项' : 'Delete selected (1)').click();
      }
      await confirm.waitFor();
      expect(await dialog.getAttribute('aria-label')).toBe(zh ? '永久删除这 1 条线程？' : 'Permanently delete 1 thread?');
      expect(await dialog.locator('.batch-cancel').evaluate(el => el === document.activeElement)).toBe(true);
      expect(await dialog.locator('strong').textContent()).toBe(row.title);
      expect(await dialog.locator('.batch-cwd').textContent()).toBe(row.cwd);
      expect(await dialog.locator('code').allTextContents()).toEqual([row.id]);
      expect(await entry.inputValue()).toBe('');
      await entry.fill(row.id);
      expect(await confirm.isDisabled()).toBe(true);
      await entry.fill(zh ? '删除 2 项' : 'Delete 2 threads');
      expect(await confirm.isDisabled()).toBe(true);
      await entry.fill(one);
      expect(await confirm.isEnabled()).toBe(true);
      await checkWidth();
      if (process.env.FOCUS_ARCHIVE_SCREENSHOT_DIR) await page.screenshot({ path: process.env.FOCUS_ARCHIVE_SCREENSHOT_DIR + '/single-' + width + '.png' });
      await confirm.click();
      await finished.waitFor();
      await select(row.title).waitFor({ state: 'detached' });
      expect(steps.splice(0)).toEqual([{ operation: 'delete', thread_id: row.id, token: 'a'.repeat(48), confirmation: one }]);
    }
    await select(zh ? '全选' : 'Select all').check();
    expect(await select('Locked').isChecked()).toBe(false);
    await select('Later').uncheck();
    const remove = button(zh ? '永久删除 2 项' : 'Delete selected (2)');
    await remove.click();
    await page.locator('.batch-cancel').click();
    expect(steps).toHaveLength(0);
    await remove.click();
    await confirm.waitFor();
    expect(await dialog.locator('code').allTextContents()).toEqual([parent, fork]);
    await entry.fill(zh ? '删除 3 项' : 'Delete 3 threads');
    expect(await confirm.isDisabled()).toBe(true);
    const phrase = zh ? '删除 2 项' : 'Delete 2 threads';
    await entry.fill(phrase);
    await checkWidth();
    if (process.env.FOCUS_ARCHIVE_SCREENSHOT_DIR) await page.screenshot({ path: process.env.FOCUS_ARCHIVE_SCREENSHOT_DIR + '/confirm-' + width + '.png' });
    await confirm.click();
    await finished.waitFor();
    expect(steps).toEqual([
      { operation: 'delete', thread_id: fork, token: 'a'.repeat(48), confirmation: phrase },
      { operation: 'delete', thread_id: parent, token: 'b'.repeat(48), confirmation: '' },
    ]);
    await panel.locator('summary').click();
    await panel.getByText('external fork').waitFor();
    expect(await select('Parent').isChecked()).toBe(true);
    expect(await select('Later').isChecked()).toBe(false);
    await checkWidth();
    if (process.env.FOCUS_ARCHIVE_SCREENSHOT_DIR) await page.screenshot({ path: process.env.FOCUS_ARCHIVE_SCREENSHOT_DIR + '/results-' + width + '.png' });
    await select('Later').check();
    await button(zh ? '取消归档所选项' : 'Unarchive selected').click();
    await expect.poll(() => steps.length).toBe(3);
    const beforeEvent = archivedReads;
    notify({ type: 'thread_invalidated', reason: 'thread/unarchived', thread_id: parent });
    await select('Parent').waitFor({ state: 'detached' });
    expect(archivedReads).toBe(beforeEvent);
    await button(zh ? '停止' : 'Stop').click();
    release();
    await panel.getByText(zh ? '操作已停止' : 'Operation stopped').waitFor();
    await expect.poll(() => archivedReads).toBe(beforeEvent + 1);
    expect(steps.slice(2)).toEqual([{ operation: 'unarchive', thread_id: parent, token: 'a'.repeat(48), confirmation: '' }]);
    expect(await select('Later').isChecked()).toBe(true);
    expect(rows.map(t => t.id)).toEqual([later, original[3]!.id]);
    expect(errors).toEqual([]);
  } finally { release(); await page.close(); }
}, 60_000);
