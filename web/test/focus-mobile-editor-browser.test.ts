import { afterAll, beforeAll, expect, it } from 'vitest';
import { chromium, type Browser, type Page, type WebSocketRoute } from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { meta, registration } from './focus-api-test-support';
import { snapshot, thread } from './focus_client/support';

let server: ViteDevServer, browser: Browser, url: string;
const cacheDir = mkdtempSync(join(tmpdir(), 'focus-mobile-editor-'));
beforeAll(async () => {
  server = await createServer({ cacheDir, logLevel: 'error', optimizeDeps: { noDiscovery: true, include: ['vue', 'vue-i18n'] },
    server: { host: '127.0.0.1', port: 0 } });
  await server.listen();
  const address = server.httpServer!.address();
  if (!address || typeof address === 'string') throw new Error('Missing local address');
  url = `http://127.0.0.1:${address.port}/`;
  browser = await chromium.launch({ headless: true,
    ...(process.env.FOCUS_TEST_CHROMIUM_EXECUTABLE ? { executablePath: process.env.FOCUS_TEST_CHROMIUM_EXECUTABLE } : {}) });
}, 60_000);
afterAll(async () => { await browser?.close(); await server?.close(); rmSync(cacheDir, { recursive: true, force: true }); });

const proseTable = [
  '| First column | Second column | Third column |',
  '| --- | --- | --- |',
  ...Array.from({ length: 5 }, () => `| ${'Wide table cell '.repeat(8)} | ${'More columns '.repeat(8)} | Last cell |`),
].join('\n');

async function openPage(width = 390, empty = false, markdown = proseTable) {
  const page = await browser.newPage({ locale: 'en-US', viewport: { width, height: 844 } });
  page.setDefaultTimeout(15_000);
  const errors: string[] = [], submitted: string[] = [];
  let succeed = false, revision = 1, approval = false, socket: WebSocketRoute;
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    let height: number | null = null, top = 0;
    const viewport = window.visualViewport!;
    Object.defineProperty(viewport, 'height', { get: () => height ?? window.innerHeight });
    Object.defineProperty(viewport, 'offsetTop', { get: () => top });
    Object.assign(window, { editorViewport: (nextHeight: number, nextTop = 0) => {
      height = nextHeight; top = nextTop; viewport.dispatchEvent(new Event('resize'));
    } });
  });
  const profile = { selected_thread_id: empty ? '' : 'thread-1', working_dir: '/work', scope_generation: 1 };
  const source = { ...thread(), name: 'Long draft', title: 'Long draft', source: 'cli', ephemeral: false,
    session_id: '', parent_thread_id: '', can_accept_direct_input: true, thread_source: '', agent_nickname: '', agent_role: '', subagent_kind: '' };
  const rows = Array.from({ length: 40 }, (_, i) => ({ id: `turn-1:item:item-${i}:0`, rawTurnId: 'turn-1', itemId: `item-${i}`,
    role: 'assistant', no: 0, text: `Message ${i}\n\n${'A paragraph for checking the reading position. '.repeat(12)}` }));
  Object.assign(rows[0]!, { role: 'user', text: 'Start the inspection' });
  Object.assign(rows[38]!, { role: 'user', text: 'Inspect the latest table' });
  rows[39]!.text = markdown;
  await page.routeWebSocket('**/api/events?*', route => {
    socket = route;
    socket.onMessage(message => { if (message === 'ping') socket.send('pong'); });
    setTimeout(() => socket.send(JSON.stringify({ type: 'hello', runtime_epoch: 'epoch-1', revision })), 20);
  });
  await page.route('**/api/**', async route => {
    const request = route.request(), parsed = new URL(request.url()), path = parsed.pathname, query = parsed.searchParams;
    let payload: unknown;
    if (path === '/api/client/register') payload = registration();
    else if (path === '/api/meta') payload = { ...meta, revision, writer_profile: profile };
    else if (path === '/api/settings/next-turn') payload = { runtime_epoch: 'epoch-1', revision, next_turn_settings: meta.next_turn_settings };
    else if (path === '/api/operator-status') payload = { status: 'ok', observed_at: 1, poll_after_seconds: 60, warnings: [], runtime_loop: {} };
    else if (path === '/api/threads') payload = { runtime_epoch: 'epoch-1', revision, scope: query.get('scope') ?? 'global', archived: false, limit: 100, truncated: false, threads: empty ? [] : [source] };
    else if (path.endsWith('/transcript')) payload = { runtime_epoch: 'epoch-1', revision, thread_id: 'thread-1', turn_id: query.get('turn_id'),
      view: query.get('view') ?? 'transcript', target_pending: false,
      turns: query.get('view') === 'prompts' ? rows.filter(row => row.role === 'user') : rows,
      older_cursor: null, newer_cursor: null, full_text: null };
    else if (path.endsWith('/prompt')) {
      const body = request.postDataJSON(); submitted.push(body.text);
      payload = { thread_id: 'thread-1', mutation_id: body.mutation_id, client_user_message_id: `focus-web:${body.mutation_id}`,
        status: succeed ? 'succeeded' : 'known_no_effect', mode: 'start', turn_id: succeed ? 'turn-new' : '',
        reason_code: succeed ? '' : 'test_rejection', observed_thread_status: null, diagnostic_stage: 'upstream', recorded_at: 1_790_550_000 };
    } else if (/^\/api\/threads\/thread-1(?:\/open)?$/.test(path)) {
      const base = snapshot('none', 'thread-1', 1);
      payload = { ...base, revision, thread: source, active_turn_context: null,
        pending_requests: approval ? [{ id: 'approval', connection_generation: 1, response_capability: 'cap-a', kind: 'approval',
          method: 'item/commandExecution/requestApproval', thread_id: 'thread-1', owner_thread_id: 'thread-1', turn_id: 'turn-1',
          status: 'pending', title: 'Command approval', params: { command: 'git status' }, agent_name: 'Codex',
          actions: [{ id: 'approve_once', label: 'Allow once', style: 'primary' }] }] : [],
        selection_scope: { ...base.selection_scope, writer_profile: profile, scope_changed: false,
          previous_attachment_scope: '', previous_scope_generation: 1, attachment_scope_disposition: 'unchanged' } };
    } else { await route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: { code: 'unavailable', message: path } }) }); return; }
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify(payload) });
  });
  await page.goto(url + (empty ? '' : '?thread=thread-1'));
  await page.locator('.gload').waitFor({ state: 'hidden' });
  await page.locator('textarea:visible').waitFor();
  await expect.poll(async () => page.locator('textarea:visible').isEnabled()).toBe(true);
  return { page, errors, submitted, succeed: () => { succeed = true; }, approval: (pending: boolean) => {
    approval = pending; revision++; socket.send(JSON.stringify({ type: 'hello', runtime_epoch: 'epoch-1', revision }));
  } };
}

async function viewport(page: Page, height: number, top = 0) {
  await page.evaluate(({ height, top }) => {
    (window as unknown as { editorViewport(height: number, top: number): void }).editorViewport(height, top);
  }, { height, top });
  await expect.poll(async () => (await page.locator('.focus-shell').boundingBox())!.height).toBe(height);
}
const draft = '中文输入与选区\n' + 'A longer draft to edit.\n'.repeat(35);

it.each([320, 390])('uses keyboard and full-page space without replacing input or moving history at %s px', async width => {
  const { page, errors, submitted } = await openPage(width);
  try {
    const input = page.locator('textarea:visible'), pane = page.locator('.panes');
    await input.fill(draft);
    const element = await input.elementHandle();
    const anchor = page.locator('[data-turn-id="turn-1:item:item-20:0"]');
    await anchor.waitFor({ state: 'attached' });
    await pane.hover();
    await page.mouse.wheel(0, await anchor.evaluate(el => el.getBoundingClientRect().top - document.querySelector('.panes')!.getBoundingClientRect().top - 8));
    await expect.poll(async () => Math.abs(await anchor.evaluate(el => el.getBoundingClientRect().top - document.querySelector('.panes')!.getBoundingClientRect().top - 8))).toBeLessThan(2);
    const before = await pane.evaluate(el => el.scrollTop);
    await input.evaluate(el => { el.focus({ preventScroll: true }); el.setSelectionRange(2, 7, 'backward'); });
    await page.locator('.expand-btn:visible').click();
    await expect.poll(async () => (await input.boundingBox())!.height).toBeGreaterThan(650);
    expect(await page.locator('.timing-history').isVisible()).toBe(false);
    expect(await pane.isVisible()).toBe(false);
    expect(await page.locator('.expanded-editor-title').innerText()).toBe('Long draft');
    expect(await element!.evaluate(el => el === document.querySelector('textarea:focus'))).toBe(true);
    expect(await input.evaluate(el => [el.selectionStart, el.selectionEnd, el.selectionDirection])).toEqual([2, 7, 'backward']);
    if (width === 390) await page.screenshot({ path: '/tmp/focus-mobile-editor-full.png' });
    await viewport(page, 420, 30);
    await expect.poll(async () => (await input.boundingBox())!.height).toBeGreaterThan(260);
    expect((await input.boundingBox())!.height).toBeLessThan(350);
    const send = await page.locator('.send').boundingBox();
    expect(send!.y + send!.height).toBeLessThanOrEqual(450);
    if (width === 390) await page.screenshot({ path: '/tmp/focus-mobile-editor-keyboard.png' });
    await input.dispatchEvent('compositionstart', { data: '中' });
    await input.dispatchEvent('keydown', { key: 'Enter', code: 'Enter', isComposing: true, bubbles: true, cancelable: true });
    expect(submitted).toEqual([]);
    await input.dispatchEvent('compositionend', { data: '中文' });
    await viewport(page, 844);
    await expect.poll(async () => (await input.boundingBox())!.height).toBeGreaterThan(650);
    await page.locator('.expanded-editor-collapse').click();
    await expect.poll(async () => Math.abs(await pane.evaluate(el => el.scrollTop) - before)).toBeLessThan(2);
    expect(await input.inputValue()).toBe(draft);
    expect(await element!.evaluate(el => el.isConnected)).toBe(true);
    expect(await page.locator('.timing-history').isVisible()).toBe(true);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 45_000);

it('keeps a failed submission expanded and collapses only after success', async () => {
  const h = await openPage();
  try {
    const input = h.page.locator('textarea:visible');
    await input.fill('Retain until sent');
    await h.page.locator('.expand-btn:visible').click();
    await h.page.locator('.send').click();
    await expect.poll(() => h.submitted.length).toBe(1);
    await expect.poll(async () => h.page.locator('.send').isEnabled()).toBe(true);
    expect(await h.page.locator('.expanded-editor-collapse').isVisible()).toBe(true);
    expect(await h.page.locator('.primary-notices').isVisible()).toBe(true);
    expect(await input.inputValue()).toBe('Retain until sent');
    h.succeed();
    await h.page.locator('.send').click();
    await expect.poll(async () => input.inputValue()).toBe('');
    expect(h.submitted).toEqual(['Retain until sent', 'Retain until sent']);
    expect(await h.page.locator('.expanded-editor-collapse').count()).toBe(0);
    expect(h.errors).toEqual([]);
  } finally { await h.page.close(); }
}, 45_000);

it('keeps the wide expanded editor and visible conversation layout', async () => {
  const { page, errors } = await openPage(1280);
  try {
    const input = page.locator('textarea:visible');
    await input.fill(draft);
    await page.locator('.expand-btn:visible').click();
    await expect.poll(async () => (await input.boundingBox())!.height).toBeGreaterThan(570);
    expect((await input.boundingBox())!.height).toBeLessThan(610);
    expect(await page.locator('.expanded-editor-collapse').count()).toBe(0);
    expect(await page.locator('.panes').isVisible()).toBe(true);
    expect(await input.inputValue()).toBe(draft);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 45_000);

it.each([1024, 1280, 1550])('keeps the sidebar stationary during native editor paging at %s px', async width => {
  const { page, errors, submitted } = await openPage(width);
  try {
    const input = page.locator('textarea:visible'), app = page.locator('.focus-app');
    const sidebar = page.locator('.side');
    const history = page.getByRole('button', { name: 'Prompt history', exact: true });
    await history.waitFor();
    for (const expanded of [false, true]) {
      const text = expanded ? draft : 'A short draft.\n第二行文字。';
      await input.fill(text);
      if (expanded) await page.locator('.expand-btn:visible').click();
      await input.evaluate(el => { el.focus({ preventScroll: true }); el.setSelectionRange(el.value.length, el.value.length); });
      const before = (await sidebar.boundingBox())!;
      await input.press('PageUp');
      await expect.poll(() => input.evaluate(el => el.selectionStart)).toBeLessThan(text.length);
      const pageUpCaret = await input.evaluate(el => el.selectionStart);
      // The browser owns caret scrolling; wait for its layout before checking
      // that the application frame and sidebar stayed in the viewport.
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      expect(await app.evaluate(el => el.scrollLeft)).toBe(0);
      expect((await sidebar.boundingBox())!.x).toBeCloseTo(before.x, 1);
      expect((await sidebar.boundingBox())!.width).toBeCloseTo(before.width, 1);
      expect(await input.inputValue()).toBe(text);
      expect(await app.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      await input.press('PageDown');
      await expect.poll(() => input.evaluate(el => el.selectionStart)).toBeGreaterThan(pageUpCaret);
      expect(await app.evaluate(el => el.scrollLeft)).toBe(0);
    }
    await page.setViewportSize({ width: 1920, height: 844 });
    expect(await history.isVisible()).toBe(true);
    await page.setViewportSize({ width: 1024, height: 844 });
    expect(await history.isVisible()).toBe(true);
    expect(await app.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    expect((await sidebar.boundingBox())!.x).toBe(0);
    expect(submitted).toEqual([]);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 45_000);

it('keeps the history button in place while loading and opens an empty history', async () => {
  const { page } = await openPage();
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  try {
    const transcript = /\/api\/threads\/thread-1\/transcript(?:\?|$)/;
    await page.route(transcript, async route => {
      await held;
      const view = new URL(route.request().url()).searchParams.get('view') ?? 'transcript';
      await route.fulfill({ json: { runtime_epoch: 'epoch-1', revision: 1, thread_id: 'thread-1', turn_id: null,
        view, target_pending: false, turns: [], older_cursor: null, newer_cursor: null, full_text: null } });
    });
    const requested = page.waitForRequest(transcript);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await requested;
    const history = page.getByRole('button', { name: 'Prompt history', exact: true });
    await history.waitFor();
    expect(await history.isDisabled()).toBe(true);
    release();
    await history.click();
    await page.getByRole('dialog', { name: 'Prompt history' }).getByText('No prompts to display.').waitFor();
  } finally { release(); await page.close(); }
}, 45_000);

it('defaults to fit, caps desktop tables and scrolls wide content locally across layouts and reading mode', async () => {
  const wideProse = [
    '| Item | Details | Notes | Status | History | Next step |',
    '| --- | --- | --- | --- | --- | --- |',
    `| ${Array(6).fill('Wide table cell '.repeat(8)).join(' | ')} |`,
  ].join('\n');
  const columns = Array.from({ length: 16 }, (_, i) => `Column ${i + 1}`);
  const quotedTable = [
    `> | ${columns.join(' | ')} |`,
    `> | ${columns.map(() => '---').join(' | ')} |`,
    `> | ${columns.map(() => 'Measured value').join(' | ')} |`,
  ].join('\n');
  const mixedTable = [
    '| Metric | Evaluation |',
    '| --- | --- |',
    String.raw`| Speed | Use \(v=s/t\). See [units](https://example.com/units). |`,
  ].join('\n');
  const formulaTable = [
    '| Formula | Result |',
    '| --- | --- |',
    String.raw`| \(\dfrac{w_1(x_1-\mu)^2+w_2(x_2-\mu)^2+w_3(x_3-\mu)^2+\cdots+w_n(x_n-\mu)^2}{w_1+w_2+w_3+\cdots+w_n}\) | End |`,
  ].join('\n');
  const { page, errors } = await openPage(1600, false, [wideProse, quotedTable, mixedTable, formulaTable].join('\n\n'));
  try {
    const prose = page.locator('.panes .table-node-wrapper').filter({ hasText: 'Next step' });
    const quoted = page.locator('.panes blockquote .table-node-wrapper');
    const mixed = page.locator('.panes .table-node-wrapper').filter({ hasText: 'Metric' });
    const formula = page.locator('.panes .table-node-wrapper').filter({ hasText: 'Formula' });
    const layout = page.getByRole('combobox', { name: 'Table layout' });
    // Initial sync can replace a Markdown node. Scroll and measure the
    // currently rendered table in the same browser turn.
    const proseOverflow = () => prose.evaluate(el => {
      el.scrollIntoView({ block: 'nearest' });
      return el.scrollWidth - el.clientWidth;
    });
    const proseWidth = () => prose.evaluate(el => el.getBoundingClientRect().width);

    const settings = page.getByRole('button', { name: 'Settings', exact: true });
    await expect.poll(proseOverflow).toBeLessThanOrEqual(1);
    await settings.click();
    expect(await layout.inputValue()).toBe('fit');
    await layout.selectOption('natural');
    await page.keyboard.press('Escape');
    await expect.poll(proseOverflow).toBeGreaterThan(1);
    await page.reload();
    await expect.poll(proseOverflow).toBeGreaterThan(1);
    await settings.click();
    expect(await layout.inputValue()).toBe('natural');
    await layout.selectOption('fit');
    await page.keyboard.press('Escape');
    const insidePane = () => quoted.evaluate(el => {
      el.scrollIntoView({ block: 'nearest' });
      const wrapper = el.getBoundingClientRect();
      const pane = el.closest('.panes')!.getBoundingClientRect();
      return wrapper.left >= pane.left && wrapper.right <= pane.right;
    });
    // At intermediate pane widths the blockquote's indentation limits its table.
    await page.setViewportSize({ width: 1200, height: 844 });
    await expect.poll(proseWidth).toBeLessThan(1040);
    expect(await quoted.evaluate(el => el.getBoundingClientRect().width)).toBeLessThan(await proseWidth());
    expect(await insidePane()).toBe(true);

    for (const reading of [false, true]) {
      if (reading) await page.locator('[data-reading-mode-toggle][aria-label="Enter reading mode"]:visible').click();
      await page.setViewportSize({ width: 1600, height: 844 });
      await expect.poll(proseOverflow).toBeLessThanOrEqual(1);
      await expect.poll(proseWidth).toBe(1040);
      expect(await mixed.evaluate(el => el.getBoundingClientRect().width)).toBeLessThan(1040);
      expect(await insidePane()).toBe(true);

      await page.setViewportSize({ width: 390, height: 844 });
      await expect.poll(proseOverflow).toBeLessThanOrEqual(1);
      expect(await prose.locator('tbody td .text-node').first().evaluate(el => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return range.getClientRects().length;
      })).toBeGreaterThan(1);
      await mixed.evaluate(el => el.scrollIntoView({ block: 'nearest' }));
      await mixed.locator('.katex').waitFor({ state: 'attached' });
      expect(await mixed.getByRole('link', { name: 'units' }).getAttribute('href')).toBe('https://example.com/units');
      expect(await mixed.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      await formula.evaluate(el => el.scrollIntoView({ block: 'nearest' }));
      await formula.locator('.katex').waitFor({ state: 'attached' });
      for (const table of [quoted, formula]) {
        const end = await table.evaluate(el => {
          el.scrollIntoView({ block: 'nearest' });
          el.scrollLeft = el.scrollWidth;
          const lastColumn = el.querySelector('th:last-child')!.getBoundingClientRect();
          const wrapper = el.getBoundingClientRect();
          return { offset: el.scrollLeft, left: lastColumn.left - wrapper.left, right: lastColumn.right - wrapper.right };
        });
        expect(end.offset).toBeGreaterThan(0);
        expect(end.left).toBeGreaterThanOrEqual(0);
        expect(end.right).toBeLessThanOrEqual(1);
      }
      expect(await insidePane()).toBe(true);
      expect(await page.locator('.panes').evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
    }

    await page.getByRole('button', { name: 'Exit reading mode', exact: true }).click();
    await page.reload();
    await expect.poll(proseOverflow).toBeLessThanOrEqual(1);
    await page.getByRole('button', { name: 'Session settings', exact: true }).click();
    expect(await layout.inputValue()).toBe('fit');
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 45_000);

it.each([0, 1])('shortens Chinese table rows at the same width with labels in column %i and preserves manual resizing', async labelColumn => {
  const long = '请查看本次操作记录并确认当前的运行状态';
  const note = '这项配置会在打开当前页面时自动生效';
  const markdown = [labelColumn === 0 ? '| 项目 | 现状 | 说明 |' : '| Status | 项目 | 说明 |', '| --- | --- | --- |',
    ...Array.from({ length: 12 }, (_, i) => {
      const status = i ? long : long.repeat(7);
      const fields = labelColumn === 0 ? ['服务实例更新结果', status] : [status + ' OK', '**服务实例更新结果**'];
      return `| ${fields.join(' | ')} | ${i ? note : note.repeat(7)} |`;
    })].join('\n');
  const { page, errors } = await openPage(390, false, markdown);
  try {
    // Measure auto layout under exactly the same fit-mode width, padding and fonts.
    const native = await page.addStyleTag({ content: '.panes .table-node th { width: auto !important; }' });
    // Resizing can move the reply offscreen. Its row stays mounted while
    // the table is virtualized, so bring the row back before measuring it.
    const row = page.locator('[data-turn-id="turn-1:item:item-39:0"]');
    const wrapper = row.locator('.table-node-wrapper');
    await row.scrollIntoViewIfNeeded();
    await wrapper.locator('th[style*="--focus-table-column-width"]').first().waitFor({ state: 'attached' });
    const geometry = () => wrapper.evaluate((el, c) => {
      const table = el.querySelector('table')!;
      const label = table.tBodies[0]!.rows[1]!.cells[c]!;
      label.scrollIntoView({ block: 'center' });
      const walker = document.createTreeWalker(label, NodeFilter.SHOW_TEXT, {
        acceptNode: node => node.textContent?.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT,
      });
      const text = document.createRange();
      text.selectNodeContents(walker.nextNode()!);
      return { width: table.offsetWidth, height: table.offsetHeight, label: label.offsetWidth,
        first: table.rows[0]!.cells[0]!.offsetWidth, lines: text.getClientRects().length, overflow: el.scrollWidth - el.clientWidth };
    }, labelColumn);
    const before = await geometry();
    await native.evaluate(el => el.remove());
    const after = await geometry();
    expect(after.width).toBe(before.width);
    expect(after.overflow).toBeLessThanOrEqual(1);
    expect(after.label).toBeGreaterThan(before.label);
    expect(after.lines).toBeLessThan(before.lines);
    expect(after.height).toBeLessThan(before.height * 0.9);

    await page.setViewportSize({ width: 1280, height: 844 });
    await row.scrollIntoViewIfNeeded();
    await expect.poll(async () => (await geometry()).width).toBeGreaterThan(after.width);
    await page.setViewportSize({ width: 390, height: 844 });
    await row.scrollIntoViewIfNeeded();
    await expect.poll(geometry).toEqual(after);

    const handle = wrapper.getByRole('button', { name: 'Resize columns 1 and 2' });
    await handle.scrollIntoViewIfNeeded();
    const bounds = (await handle.boundingBox())!;
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await page.mouse.down();
    await page.mouse.move(bounds.x + bounds.width / 2 + 24, bounds.y + bounds.height / 2);
    await page.mouse.up();
    await wrapper.locator('colgroup col').first().waitFor({ state: 'attached' });
    expect((await geometry()).first).toBeGreaterThan(after.first);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 45_000);

it('keeps one Prompt history button across wide tables, resizing, reading and full-page editing', async () => {
  const { page, errors, submitted } = await openPage(1900);
  try {
    const history = page.getByRole('button', { name: 'Prompt history', exact: true });
    const dialog = page.getByRole('dialog', { name: 'Prompt history' });
    const table = page.locator('.panes .table-node-wrapper');
    await table.scrollIntoViewIfNeeded();
    expect(await page.locator('.conversation-toc').count()).toBe(0);
    expect(await history.count()).toBe(1);
    await history.click();
    await dialog.getByRole('menuitem', { name: /Inspect the latest table/ }).waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    await dialog.getByRole('menuitem', { name: /Start the inspection/ }).click();
    await dialog.waitFor({ state: 'hidden' });
    const target = page.locator('[data-turn-id="turn-1:item:item-0:0"]');
    await expect.poll(() => target.evaluate(el => {
      const { top, bottom } = el.getBoundingClientRect();
      const pane = document.querySelector('.panes')!.getBoundingClientRect();
      return bottom > pane.top && top < pane.bottom;
    })).toBe(true);

    await page.locator('[data-reading-mode-toggle][aria-label="Enter reading mode"]:visible').click();
    expect(await history.count()).toBe(1);
    expect(await history.getAttribute('class')).toContain('reading-prompt-history');
    await history.click();
    await dialog.getByRole('menuitem', { name: 'Search conversation', exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Exit reading mode', exact: true }).click();

    const input = page.locator('textarea:visible');
    await input.fill('Keep this draft');
    await page.addStyleTag({ content: ':root { --safe-top: 24px; }' });
    await page.locator('.expand-btn:visible').click();
    await page.locator('.expanded-editor-collapse').waitFor();
    expect((await history.boundingBox())!.y).toBeGreaterThanOrEqual(24);
    await history.click();
    await page.keyboard.press('Escape');
    expect(await page.locator('.expanded-editor-collapse').isVisible()).toBe(true);
    await history.click();
    await dialog.getByRole('menuitem', { name: /Inspect the latest table/ }).click();
    await dialog.waitFor({ state: 'hidden' });
    expect(await page.locator('.expanded-editor-collapse').count()).toBe(0);
    expect(await input.inputValue()).toBe('Keep this draft');
    expect(submitted).toEqual([]);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 45_000);

it('yields to an approval and resumes the same expanded draft afterwards', async () => {
  const h = await openPage();
  try {
    const input = h.page.locator('textarea:visible');
    await input.fill('Draft while working');
    const element = await input.elementHandle();
    await h.page.locator('.expand-btn:visible').click();
    h.approval(true);
    await h.page.getByRole('button', { name: /^Allow once/ }).waitFor();
    expect(await h.page.locator('.expanded-editor-collapse').isVisible()).toBe(false);
    expect(await h.page.locator('.timing-history').isVisible()).toBe(true);
    h.approval(false);
    await h.page.locator('.expanded-editor-collapse').waitFor();
    expect(await input.inputValue()).toBe('Draft while working');
    expect(await element!.evaluate(el => el.isConnected)).toBe(true);
    expect(h.submitted).toEqual([]);
    expect(h.errors).toEqual([]);
  } catch (error) {
    await h.page.screenshot({ path: '/tmp/focus-mobile-editor-approval.png' });
    throw new Error(`${String(error)}\n${JSON.stringify(h.errors)}\n${(await h.page.locator('body').innerText()).slice(0, 2000)}`);
  } finally { await h.page.close(); }
}, 45_000);

it('expands a new-conversation draft and safely returns to compact after a width change', async () => {
  const { page, errors } = await openPage(390, true);
  try {
    const history = page.getByRole('button', { name: 'Prompt history', exact: true });
    expect(await history.isVisible()).toBe(true);
    expect(await history.isDisabled()).toBe(true);
    const input = page.locator('textarea:visible');
    await input.fill('A new draft');
    const element = await input.elementHandle();
    await page.locator('.expand-btn:visible').click();
    await expect.poll(async () => (await input.boundingBox())!.height).toBeGreaterThan(650);
    expect(await page.locator('.expanded-editor-title').innerText()).toBe('New conversation');
    expect(await input.inputValue(), 'after expansion').toBe('A new draft');
    await viewport(page, 420);
    await expect.poll(async () => (await input.boundingBox())!.height).toBeLessThan(350);
    expect(await input.inputValue(), 'after keyboard opens').toBe('A new draft');
    await page.setViewportSize({ width: 1280, height: 844 });
    await expect.poll(async () => page.locator('.expanded-editor-collapse').count()).toBe(0);
    expect(await element!.evaluate(el => el.isConnected)).toBe(true);
    expect(await input.inputValue()).toBe('A new draft');
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 45_000);

it('restores durable mobile presentation after stale Web Storage and honors deletion and instance isolation', async () => {
  const page = await browser.newPage();
  await page.route('**/storage-fixture', route => route.fulfill({ contentType: 'text/html', body: '<title>Storage</title>' }));
  try {
    await page.goto(url + 'storage-fixture');
    await page.addScriptTag({ type: 'module', content:
      "import * as store from '/src/lib/mobilePresentation.ts'; window.presentationFixture = store;" });
    await page.waitForFunction(() => 'presentationFixture' in window);
    const result = await page.evaluate(async () => {
      const store = (window as Window & { presentationFixture: typeof import('../src/lib/mobilePresentation') }).presentationFixture;
      const first = '11111111-1111-4111-8111-111111111111', second = '22222222-2222-4222-8222-222222222222';
      const draft = 'kimi-web.draft.mobile:' + first + ':thread:A';
      const mode = 'focus-mobile.' + first + '.focus-web.thread-reading.v1';
      const readings = JSON.stringify([{ thread: 'A', reading: true, bookmark: null }]);
      const receipt = 'focus-mobile.' + first + '.receipt';
      const other = 'kimi-web.draft.mobile:' + second + ':thread:A';
      localStorage.setItem(draft, 'before migration');
      localStorage.setItem(other, 'second site');
      await store.openMobilePresentation(first);
      store.persistMobilePresentation(draft, 'last edit');
      store.persistMobilePresentation(mode, readings);
      store.persistMobilePresentation(receipt, 'must stay outside presentation');
      localStorage.setItem(receipt, 'writer-owned');
      // Opening another transaction on the same store waits for previous writes.
      await store.openMobilePresentation(first);
      const afterRestore = [draft, mode, receipt, other].map(key => localStorage.getItem(key));
      store.persistMobilePresentation(draft, null);
      store.persistMobilePresentation(mode, null);
      await store.openMobilePresentation(first);
      const afterClear = [localStorage.getItem(draft), localStorage.getItem(mode)];
      await store.openMobilePresentation(second);
      store.persistMobilePresentation(draft, 'another instance cannot write A');
      await store.openMobilePresentation(first);
      return { afterRestore, afterClear, isolated: localStorage.getItem(draft) };
    });
    expect(result).toEqual({ afterRestore: ['last edit', JSON.stringify([{ thread: 'A', reading: true, bookmark: null }]), 'writer-owned', 'second site'],
      afterClear: [null, null], isolated: null });
  } finally { await page.close(); }
});
