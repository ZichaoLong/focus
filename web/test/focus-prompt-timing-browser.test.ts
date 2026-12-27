import { afterAll, beforeAll, expect, it } from 'vitest';
import { chromium, type Browser, type WebSocketRoute } from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { meta, registration } from './focus-api-test-support';
import { snapshot, thread } from './focus_client/support';
import type { PromptFirstOutput } from '../src/focus/promptTimingTypes';
let server: ViteDevServer, browser: Browser, url: string;
const cacheDir = mkdtempSync(join(tmpdir(), 'focus-timing-browser-'));
const id = '11111111-1111-4111-8111-111111111111';
const missingId = '22222222-2222-4222-8222-222222222222';
const steeredId = '33333333-3333-4333-8333-333333333333';
beforeAll(async () => {
  server = await createServer({ cacheDir, logLevel: 'error', optimizeDeps: { noDiscovery: true, include: ['vue', 'vue-i18n'] }, server: { host: '127.0.0.1', port: 0 } });
  await server.listen();
  const address = server.httpServer!.address();
  if (!address || typeof address === 'string') throw new Error('Missing local address');
  url = `http://127.0.0.1:${address.port}/?thread=thread-1`;
  browser = await chromium.launch({ headless: true, ...(process.env.FOCUS_TEST_CHROMIUM_EXECUTABLE ? { executablePath: process.env.FOCUS_TEST_CHROMIUM_EXECUTABLE } : {}) });
}, 60_000);
afterAll(async () => { await browser?.close(); await server?.close(); rmSync(cacheDir, { recursive: true, force: true }); });

it.each([1280, 390])('defers diagnostic reads, displays cross-device and uncertain evidence, fits width %s', async width => {
  const page = await browser.newPage({ locale: 'en-US', viewport: { width, height: 900 } });
  page.setDefaultTimeout(15_000);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: {
      writeText: async (text: string) => { Reflect.set(window, 'timingDiagnostic', text); },
    } });
  });
  const errors: string[] = [], requests: string[] = [], posts: string[] = [];
  const time = 1_790_000_000_123;
  const source = { ...thread(), source: 'cli', ephemeral: false, session_id: '', parent_thread_id: '', can_accept_direct_input: true, thread_source: '', agent_nickname: '', agent_role: '', subagent_kind: '' };
  const record = { submission_id: id, thread_id: 'thread-1', turn_id: 'turn', item_id: 'item',
    submitted_at_ms: time, received_at_ms: time + 100, result: 'succeeded', reason_code: 'upstream_acknowledged', epoch: 'epoch-1',
    first_output: { status: 'pending', reason_code: '' } as PromptFirstOutput,
    updated_at_ms: time + 400, stages: [{ name: 'service_received', at_ms: time + 100, elapsed_ms: 0 },
      { name: 'settled', at_ms: time + 400, elapsed_ms: 300 }], browser: { result: 'succeeded', elapsed_ms: 500 } };
  const steeredRecord = { ...record, submission_id: steeredId, item_id: 'steered-item',
    submitted_at_ms: time + 30_000, received_at_ms: time + 30_100,
    first_output: { status: 'unassociated', reason_code: width === 390 ? 'additional_turn_input' : 'steered_input' } };
  let unavailable = false;
  let events!: WebSocketRoute;
  page.on('pageerror', error => errors.push(error.message));
  await page.routeWebSocket('**/api/events?*', socket => {
    events = socket;
    socket.onMessage(message => { if (message === 'ping') socket.send('pong'); });
    setTimeout(() => socket.send(JSON.stringify({ type: 'hello', runtime_epoch: 'epoch-1', revision: 1 })), 20);
  });
  await page.route('**/api/**', async route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    requests.push(path); if (request.method() !== 'GET') posts.push(path);
    let payload: unknown;
    if (path === '/api/client/register') payload = registration();
    else if (path === '/api/meta') payload = { ...meta, revision: 1,
      writer_profile: { selected_thread_id: 'thread-1', working_dir: '/work', scope_generation: 1 } };
    else if (path === '/api/settings/next-turn') payload = { runtime_epoch: 'epoch-1', revision: 1, next_turn_settings: meta.next_turn_settings };
    else if (path === '/api/operator-status') payload = { status: 'ok', observed_at: 1, poll_after_seconds: 60, warnings: [], runtime_loop: {} };
    else if (path === '/api/threads') payload = { runtime_epoch: 'epoch-1', revision: 1, scope: new URL(request.url()).searchParams.get('scope') ?? 'global', archived: false, limit: 100, truncated: false, threads: [source] };
    else if (path.endsWith('/transcript')) payload = { runtime_epoch: 'epoch-1', revision: 1, thread_id: 'thread-1', turn_id: null, view: 'transcript', target_pending: false,
      turns: [{ id: 'row', rawTurnId: 'turn', itemId: 'item', role: 'user', no: 1, text: 'Cross-device prompt',
        promptTiming: { submissionId: id, submittedAtMs: time }, codexRecordedAtMs: time + 250 },
      { id: 'native', rawTurnId: 'turn', itemId: 'native-item', role: 'user', no: 2, text: 'Native prompt', codexRecordedAtMs: time + 10_000 },
      { id: 'steered', rawTurnId: 'turn', itemId: 'steered-item', role: 'user', no: 3, text: 'Additional prompt',
        promptTiming: { submissionId: steeredId, submittedAtMs: time + 30_000 }, codexRecordedAtMs: time + 30_250 }],
      older_cursor: null, newer_cursor: null, full_text: null };
    else if (path === `/api/prompt-timings/${id}`) {
      if (unavailable) { await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'prompt_timing_unavailable', message: 'unavailable' } }) }); return; }
      payload = { record };
    } else if (path === `/api/prompt-timings/${steeredId}`) payload = { record: steeredRecord };
    else if (path === `/api/prompt-timings/${missingId}`) payload = { record: null };
    else if (path.endsWith('/prompt-timings')) payload = { records: [record, { ...record, submission_id: missingId,
      submitted_at_ms: time + 20_000, item_id: '', turn_id: '', result: 'outcome_unknown', stages: [] }] };
    else if (path === '/api/threads/thread-1' || path === '/api/threads/thread-1/open') payload = { ...snapshot('none', 'thread-1', 1), revision: 1, active_turn_context: null, thread: source };
    else { await route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: { code: 'unavailable', message: path } }) }); return; }
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify(payload) });
  });
  try {
    await page.goto(url);
    await page.locator('.gload').waitFor({ state: 'hidden' });
    const submitted = page.locator('.u-meta .prompt-time-label').first();
    await submitted.waitFor();
    if (width === 390) {
      const history = (await page.locator('.conversation-toolbar .toc-compact-trigger').boundingBox())!;
      const body = (await page.locator('.panes').boundingBox())!;
      expect(history.y + history.height).toBeLessThanOrEqual(body.y);
      expect(history.x + history.width).toBeLessThanOrEqual(width);
    }
    expect(await submitted.innerText()).not.toMatch(/Browser submitted|Codex recorded/);
    expect(requests.filter(path => path.includes('prompt-timings'))).toEqual([]);
    await submitted.click();
    await page.getByText('Focus received first output: Not yet observed', { exact: true }).waitFor();
    expect(requests.filter(path => path === `/api/prompt-timings/${id}`)).toHaveLength(1);
    const detail = page.locator('.prompt-time-detail').first();
    expect(await detail.innerText()).not.toMatch(/upstream_acknowledged|Codex accepted input|\d+ ms|Collection not integrated/);
    const lines = (await detail.innerText()).split('\n');
    expect(lines.slice(0, 5).map(line => line.split(': ')[0])).toEqual([
      'Browser submitted', 'Focus received submission', 'Codex recorded input', 'Focus received first output', 'Submission ID',
    ]);
    expect(await detail.evaluate(el => el.clientWidth)).toBeGreaterThan(width === 390 ? 300 : 400);
    expect((await detail.boundingBox())!.y).toBeGreaterThan((await submitted.boundingBox())!.y);
    expect(await page.locator('body').evaluate(el => el.scrollWidth <= window.innerWidth)).toBe(true);
    if (width === 390) await page.screenshot({ path: join(tmpdir(), 'focus-prompt-timing-mobile.png'), fullPage: true });
    await detail.getByRole('button', { name: 'Copy diagnostic details', exact: true }).click();
    await detail.getByRole('button', { name: 'Diagnostic details copied', exact: true }).waitFor();
    expect(JSON.parse(await page.evaluate(() => Reflect.get(window, 'timingDiagnostic')))).toEqual({
      server: record, browser: null, codex_recorded_at_ms: time + 250,
      durations_ms: { browser_submit: 500, focus_submit: 300 }, model_upstream: { collection: 'not_integrated' },
    });

    await page.locator('summary').filter({ hasText: 'Submission history' }).click();
    await page.getByText('Delivery outcome unknown', { exact: true }).waitFor();
    expect(requests.filter(path => path.endsWith('/thread-1/prompt-timings'))).toHaveLength(1);
    record.first_output = { status: 'observed', at_ms: time + 1800, elapsed_ms: 1700, turn_id: 'turn', item_id: 'output', kind: 'thinking' };
    const listRefreshed = page.waitForResponse(response => new URL(response.url()).pathname === '/api/threads/thread-1/prompt-timings');
    events.send(JSON.stringify({ type: 'prompt_timing_changed', runtime_epoch: 'epoch-1', revision: 2,
      thread_id: 'thread-1', detail: { submission_id: id } }));
    await listRefreshed;
    expect(requests.filter(path => path === `/api/prompt-timings/${id}`)).toHaveLength(1);
    await detail.getByText('Focus received first output: Not yet observed', { exact: true }).waitFor();
    await detail.getByRole('button', { name: 'Refresh', exact: true }).click();
    await detail.getByText(/Focus received first output:.*2026/).waitFor();
    expect(requests.filter(path => path === `/api/prompt-timings/${id}`)).toHaveLength(2);
    await detail.getByRole('button', { name: 'Copy diagnostic details', exact: true }).click();
    await detail.getByRole('button', { name: 'Diagnostic details copied', exact: true }).waitFor();
    expect(JSON.parse(await page.evaluate(() => Reflect.get(window, 'timingDiagnostic')))).toEqual({
      server: record, browser: null, codex_recorded_at_ms: time + 250,
      durations_ms: { browser_submit: 500, focus_submit: 300, focus_first_output: 1700 },
      model_upstream: { collection: 'not_integrated' },
    });

    unavailable = true;
    await detail.getByRole('button', { name: 'Refresh', exact: true }).click();
    await detail.getByText('Refresh failed; showing previous record', { exact: true }).waitFor();
    await detail.getByText(/Focus received first output:.*2026/).waitFor();
    await submitted.click();
    const native = page.locator('.u-meta .prompt-time-label').nth(1);
    expect(await native.innerText()).not.toMatch(/Browser submitted|Codex recorded/);
    await native.click();
    expect(requests.filter(path => path === `/api/prompt-timings/${id}`)).toHaveLength(3);
    expect(requests.filter(path => path.endsWith('/thread-1/prompt-timings'))).toHaveLength(2);
    await native.click();
    await page.locator('.u-meta .prompt-time-label').nth(2).click();
    const steeredDetail = page.locator('.u-meta .prompt-time-detail');
    await steeredDetail.getByText('Focus received first output: Additional input; no separate timing', { exact: true }).waitFor();
    expect(await steeredDetail.innerText()).not.toMatch(/Cannot associate|Insufficient association evidence/);
    await steeredDetail.getByRole('button', { name: 'Copy diagnostic details', exact: true }).click();
    await steeredDetail.getByRole('button', { name: 'Diagnostic details copied', exact: true }).waitFor();
    expect(JSON.parse(await page.evaluate(() => Reflect.get(window, 'timingDiagnostic'))).server.first_output).toEqual(steeredRecord.first_output);
    if (width === 390) await page.screenshot({ path: join(tmpdir(), 'focus-steered-timing-mobile.png'), fullPage: true });
    expect(posts.filter(path => path.endsWith('/prompt') || path === '/api/threads/start')).toEqual([]);
    expect(errors).toEqual([]);
  } catch (error) {
    throw new Error(`${String(error)}\nBrowser errors: ${JSON.stringify(errors)}\nRequests: ${JSON.stringify(requests)}\nPage: ${(await page.locator('body').innerText()).slice(0, 4000)}`);
  } finally { await page.close(); }
}, 45_000);

it.each([1280, 390].flatMap(width => ['prompt', 'scroll'].map(navigate => ({ width, navigate }))))(
  'keeps old prompts without submission times interactive after $navigate navigation at width $width', async ({ width, navigate }) => {
    const page = await browser.newPage({ locale: 'en-US', viewport: { width, height: 900 } });
    page.setDefaultTimeout(10_000);
    const errors: string[] = [], timingReads: string[] = [], historyReads: string[] = [];
    const time = 1_790_000_000_123;
    const source = { ...thread(), source: 'cli', ephemeral: false, session_id: '', parent_thread_id: '', can_accept_direct_input: true, thread_source: '', agent_nickname: '', agent_role: '', subagent_kind: '' };
    const oldPrompts = [id, missingId].map((submissionId, index) => ({
      id: `old-${index}`, rawTurnId: `old-turn-${index}`, itemId: `old-item-${index}`, role: 'user', no: index + 1,
      text: `Old prompt ${index + 1}`, clientUserMessageId: `focus-web:${submissionId}`, codexRecordedAtMs: time + index * 1000,
    }));
    const latestPrompt = { id: 'latest', rawTurnId: 'latest-turn', itemId: 'latest-item', role: 'user', no: 3,
      text: 'Latest prompt', promptTiming: { submissionId: steeredId, submittedAtMs: time + 2000 } };
    const reply = (id: string) => ({ id, rawTurnId: `${id}-turn`, itemId: `${id}-item`, role: 'assistant', no: 1,
      text: Array.from({ length: 40 }, (_, index) => `Reply paragraph ${index + 1}.`).join('\n\n') });
    page.on('pageerror', error => errors.push(error.message));
    await page.routeWebSocket('**/api/events?*', socket => {
      socket.onMessage(message => { if (message === 'ping') socket.send('pong'); });
      // Match the HTTP snapshot; a stale hello would start an unrelated
      // projection reload while this test is trying to navigate history.
      setTimeout(() => socket.send(JSON.stringify({ type: 'hello', runtime_epoch: 'epoch-1', revision: 1 })), 20);
    });
    await page.route('**/api/**', async route => {
      const request = route.request(), { pathname: path, searchParams: query } = new URL(request.url());
      let payload: unknown;
      if (path === '/api/client/register') payload = registration();
      else if (path === '/api/meta') payload = { ...meta, revision: 1,
        writer_profile: { selected_thread_id: 'thread-1', working_dir: '/work', scope_generation: 1 } };
      else if (path === '/api/settings/next-turn') payload = { runtime_epoch: 'epoch-1', revision: 1, next_turn_settings: meta.next_turn_settings };
      else if (path === '/api/operator-status') payload = { status: 'ok', observed_at: 1, poll_after_seconds: 60, warnings: [], runtime_loop: {} };
      else if (path === '/api/threads') payload = { runtime_epoch: 'epoch-1', revision: 1, scope: query.get('scope') ?? 'global', archived: false, limit: 100, truncated: false, threads: [source] };
      else if (path.endsWith('/transcript')) {
        const prompts = query.get('view') === 'prompts';
        const old = query.get('item_id')?.startsWith('old-item') || query.get('cursor') === 'older';
        if (!prompts) historyReads.push(old ? 'old' : 'latest');
        payload = { runtime_epoch: 'epoch-1', revision: 1, thread_id: 'thread-1', turn_id: query.get('turn_id'),
          view: prompts ? 'prompts' : 'transcript', target_pending: false,
          turns: prompts ? [...oldPrompts, latestPrompt] : old ? [...oldPrompts, reply('old-reply')] : [latestPrompt, reply('latest-reply')],
          older_cursor: prompts || old ? null : 'older', newer_cursor: old ? 'newer' : null, full_text: null };
      } else if (path.startsWith('/api/prompt-timings/')) { timingReads.push(path); payload = { record: null }; }
      else if (path === '/api/threads/thread-1' || path === '/api/threads/thread-1/open') payload = {
        ...snapshot('none', 'thread-1', 1), revision: 1, active_turn_context: null, thread: source,
      };
      else { await route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: { code: 'unavailable', message: path } }) }); return; }
      await route.fulfill({ contentType: 'application/json', body: JSON.stringify(payload) });
    });
    try {
      await page.goto(url);
      // Initial selection can still replace the transcript under the loading
      // overlay; start user navigation only once that visible boundary clears.
      await page.locator('.gload').waitFor({ state: 'hidden' });
      const pane = page.locator('.panes');
      await page.locator('.transcript-row[data-turn-id="latest-reply"] .md').getByText('Reply paragraph 40.', { exact: true }).waitFor();
      await page.locator('textarea:visible').first().fill('Draft survives history navigation');
      if (navigate === 'prompt') {
        await page.getByRole('button', { name: 'Prompt history', exact: true }).click();
        await page.getByRole('menuitem', { name: /Old prompt 1/ }).click();
      } else {
        // Markdown layout and initial tail-follow can finish after the loading
        // overlay. Start the upward gesture from a settled, scrollable tail so
        // an older initialization scroll cannot consume its navigation intent.
        await expect.poll(() => pane.evaluate(el => el.scrollTop), { timeout: 10_000 }).toBeGreaterThan(300);
        await expect.poll(() => pane.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop), { timeout: 10_000 }).toBeLessThan(2);
        await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
        await pane.hover();
        await page.mouse.wheel(0, -10_000);
        await expect.poll(() => historyReads.includes('old'), { timeout: 10_000 }).toBe(true);
        await page.locator('.transcript-row[data-turn-id="old-0"]').waitFor({ state: 'attached' });
        // The page first installs estimated row heights, then preserves the
        // current reading anchor as Markdown mounts. Finish that layout before
        // the next gesture so this test actually reaches the old prompt.
        await page.locator('.transcript-row[data-turn-id="old-reply"] .md').getByText('Reply paragraph 40.', { exact: true }).waitFor();
        await expect.poll(() => pane.evaluate(el => el.classList.contains('history-loading'))).toBe(false);
        await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
        await page.mouse.wheel(0, -10_000);
        await expect.poll(() => pane.evaluate(el => el.scrollTop), { timeout: 10_000 }).toBeLessThan(2);
      }
      const first = page.locator('.transcript-row[data-turn-id="old-0"] .prompt-time-label');
      await first.waitFor();
      await page.locator('.transcript-row[data-turn-id="old-1"] .prompt-time-label').waitFor();
      expect(historyReads).toContain('old');
      expect(timingReads).toEqual([]);
      await first.click();
      const detail = page.locator('.prompt-time-detail');
      await detail.getByText(/Codex recorded input:/).waitFor();
      await expect.poll(() => timingReads).toEqual([`/api/prompt-timings/${id}`]);
      expect(await detail.innerText()).not.toContain('Browser submitted:');
      await first.click();
      await pane.hover();
      const top = await pane.evaluate(element => element.scrollTop);
      await page.mouse.wheel(0, 160);
      await expect.poll(() => pane.evaluate(element => element.scrollTop)).toBeGreaterThan(top);
      await page.getByRole('button', { name: 'Prompt history', exact: true }).click();
      await page.getByRole('menuitem', { name: /Latest prompt/ }).click();
      await page.locator('.transcript-row[data-turn-id="latest"] .prompt-time-label').waitFor();
      expect(await page.locator('textarea:visible').first().inputValue()).toBe('Draft survives history navigation');
      expect(errors).toEqual([]);
    } catch (error) {
      const layout = await page.locator('.panes').evaluate(pane => ({
        top: pane.scrollTop, height: pane.clientHeight, total: pane.scrollHeight, classes: pane.className,
        rows: [...pane.querySelectorAll<HTMLElement>('.transcript-row')].map(row => ({
          id: row.dataset.turnId, top: row.getBoundingClientRect().top, height: row.getBoundingClientRect().height,
          style: row.getAttribute('style'), children: row.childElementCount,
        })),
      }));
      throw new Error(`${String(error)}\nBrowser errors: ${JSON.stringify(errors)}\nHistory reads: ${JSON.stringify(historyReads)}\nLayout: ${JSON.stringify(layout)}\nPage: ${(await page.locator('body').innerText()).slice(-4000)}`);
    } finally { await page.close(); }
  }, 45_000,
);
