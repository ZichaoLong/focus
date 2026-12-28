import { afterAll, beforeAll, expect, it } from 'vitest';
import { chromium, type Browser, type Locator, type Page, type WebSocketRoute } from '@playwright/test';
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

async function openPage(width = 390, empty = false, markdown = proseTable, earlierReply?: string, mobileHost = false) {
  const page = await browser.newPage({ locale: 'en-US', viewport: { width, height: 844 } });
  page.setDefaultTimeout(15_000);
  const errors: string[] = [], submitted: string[] = [];
  let succeed = false, revision = 1, approval = false, socket: WebSocketRoute;
  page.on('pageerror', error => errors.push(error.message));
  if (mobileHost) await page.addInitScript(() => {
    window.__focusMobile = { version: 1, instance: '11111111-1111-4111-8111-111111111111',
      ticket: '22222222-2222-4222-8222-222222222222', features: ['navigation'] };
  });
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
  function installReply(index: number, text: string) {
    const row = rows[index]!, reply = { state: 'complete', completedAtMs: 1_790_550_000_000 };
    Object.assign(row, { text, reply, blocks: [{ kind: 'text', itemId: row.itemId, text, reply }] });
  }
  installReply(39, markdown);
  if (earlierReply) installReply(37, earlierReply);
  await page.routeWebSocket('**/api/events?*', route => {
    socket = route;
    socket.onMessage(message => { if (message === 'ping') socket.send('pong'); });
    setTimeout(() => socket.send(JSON.stringify({ type: 'hello', runtime_epoch: 'epoch-1', revision })), 20);
  });
  await page.route('**/api/**', async route => {
    const request = route.request(), parsed = new URL(request.url()), path = parsed.pathname, query = parsed.searchParams;
    let payload: unknown;
    if (path === '/api/client/register') payload = registration();
    else if (path === '/api/meta') payload = { ...meta, revision, writer_profile: profile,
      capabilities: { ...meta.capabilities, attachments: true, history_search: true } };
    else if (path === '/api/attachments') payload = { file_id: 'file-1', name: 'draft.txt', size: 3, media_type: 'text/plain', url: '' };
    else if (path === '/api/settings/next-turn') payload = { runtime_epoch: 'epoch-1', revision, next_turn_settings: meta.next_turn_settings };
    else if (path === '/api/operator-status') payload = { status: 'ok', observed_at: 1, poll_after_seconds: 60, warnings: [], runtime_loop: {} };
    else if (path === '/api/threads') payload = { runtime_epoch: 'epoch-1', revision, scope: query.get('scope') ?? 'global', archived: false, limit: 100, truncated: false, threads: empty ? [] : [source] };
    else if (path.endsWith('/message-navigation') && query.get('action') === 'nearby_prompts') {
      const index = rows.findIndex(row => row.itemId === query.get('item_id'));
      const window = query.get('direction') === 'asc' ? rows.slice(index + 1) : rows.slice(0, index + 1).reverse();
      payload = { runtime_epoch: 'epoch-1', revision, thread_id: 'thread-1', action: query.get('action'),
        turn_id: query.get('turn_id'), item_id: query.get('item_id'), cursor: null, next_cursor: null,
        scanned: window.length, turns: window.filter(row => row.role === 'user') };
    }
    else if (path.endsWith('/transcript')) payload = { runtime_epoch: 'epoch-1', revision, thread_id: 'thread-1', turn_id: query.get('turn_id'),
      view: query.get('view') ?? 'transcript', target_pending: false,
      turns: query.get('view') === 'prompts' ? rows.filter(row => row.role === 'user')
        : query.has('item_id') ? rows.slice(rows.findIndex(row => row.itemId === query.get('item_id'))) : rows,
      older_cursor: query.has('item_id') ? 'older-page' : null, newer_cursor: null, full_text: null };
    else if (path.endsWith('/prompt')) {
      const body = request.postDataJSON(); submitted.push(body.text);
      payload = { thread_id: 'thread-1', mutation_id: body.mutation_id, client_user_message_id: `focus-web:${body.mutation_id}`,
        status: succeed ? 'succeeded' : 'known_no_effect', mode: 'start', turn_id: succeed ? 'turn-new' : '',
        reason_code: succeed ? '' : 'test_rejection', observed_thread_status: null, diagnostic_stage: 'upstream', recorded_at: 1_790_550_000 };
    } else if (/^\/api\/threads\/thread-1(?:\/open)?$/.test(path)) {
      const base = snapshot('none', 'thread-1', 1);
      payload = { ...base, revision, thread: source, active_turn_context: null,
        token_usage_available: true, token_usage: { total: { totalTokens: 200 }, last: { totalTokens: 100 }, modelContextWindow: 1000 },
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
    const controls = page.locator('.toolbar-left, .toolbar-right');
    expect(await controls.evaluateAll(els => els.every(el => el.scrollWidth <= el.clientWidth))).toBe(true);
    expect(await page.locator('.model-pill b').evaluate(el => el.clientWidth)).toBeGreaterThan(20);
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
    await h.page.locator('.read-input-btn').click();
    await h.page.locator('.reading-edit').click();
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

it('keeps collapsed sidebar actions beside submission history and clear of the workspace', async () => {
  const { page, errors } = await openPage(960);
  try {
    const collapse = page.getByRole('button', { name: 'Collapse sidebar', exact: true });
    const expand = page.getByRole('button', { name: 'Expand sidebar', exact: true });
    const runtime = page.locator('.runtime-details-collapsed-trigger');
    const summary = page.locator('.timing-history summary');
    const workspace = page.locator('.ch-ws');
    const workspaceTop = (await workspace.boundingBox())!.y;
    await collapse.click();
    await expect.poll(async () => (await page.locator('.focus-main').boundingBox())!.x).toBe(0);
    expect((await workspace.boundingBox())!.y).toBeCloseTo(workspaceTop, 0);

    async function checkRow() {
      const left = (await expand.boundingBox())!, info = (await runtime.boundingBox())!;
      const history = (await summary.boundingBox())!;
      expect(left.x + left.width).toBeLessThanOrEqual(info.x);
      expect(info.x + info.width).toBeLessThanOrEqual(history.x);
      expect(left.y).toBeCloseTo(info.y, 0);
      expect(info.y + info.height / 2).toBeCloseTo(history.y + history.height / 2, 0);
      expect(info.y + info.height).toBeLessThanOrEqual((await workspace.boundingBox())!.y);
    }
    await checkRow();
    await summary.click();
    await page.locator('.timing-history[open] p').first().waitFor();
    await checkRow();
    await runtime.click();
    await page.locator('.runtime-details-panel .ui-panel-header__close').click();
    expect(await page.locator('.timing-history[open]').isVisible()).toBe(true);
    await summary.click();

    await page.setViewportSize({ width: 640, height: 844 });
    await page.locator('.runtime-details-narrow-trigger').waitFor();
    expect(await runtime.count()).toBe(0);
    expect(await expand.count()).toBe(0);
    await page.setViewportSize({ width: 641, height: 844 });
    await expand.waitFor();
    await checkRow();
    await expand.click();
    await collapse.waitFor();
    expect(await runtime.count()).toBe(0);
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

function tableLayoutSample() {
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
  return [wideProse, quotedTable, mixedTable, formulaTable].join('\n\n');
}

async function expectLocalTableScroll(table: Locator) {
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

it('keeps tables inside the transcript when docking, resizing and undocking the editor', async () => {
  const { page, errors } = await openPage(1600, false, tableLayoutSample());
  try {
    const tables = page.locator('.panes .table-node-wrapper');
    const prose = tables.filter({ hasText: 'Next step' });
    const toggle = page.locator('.dock-position-btn');
    const width = () => prose.evaluate(el => el.getBoundingClientRect().width);
    // A centred wrapper can be clipped on both sides even with zero scroll overflow.
    const insidePane = () => tables.evaluateAll(elements => elements.length === 4 && elements.every(el => {
      const pane = el.closest('.panes')!;
      const left = pane.getBoundingClientRect().left + pane.clientLeft;
      const box = el.getBoundingClientRect();
      return box.width > 0 && box.left >= left - 1 && box.right <= left + pane.clientWidth + 1;
    }));
    await expect.poll(width).toBe(1040);
    await toggle.click();
    const bar = (await page.locator('.chat-layout > [role=separator]').boundingBox())!;
    await expect.poll(insidePane).toBe(true);
    expect(await width()).toBeGreaterThan(760);
    const x = bar.x + bar.width / 2;
    await page.mouse.move(x, bar.y + 100);
    await page.mouse.down();
    await page.mouse.move(x - 400, bar.y + 100);
    await page.mouse.up();
    await expect.poll(width).toBeLessThan(760);
    expect(await insidePane()).toBe(true);
    expect(await prose.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);

    const formula = tables.filter({ hasText: 'Formula' });
    await formula.locator('.katex').waitFor({ state: 'attached' });
    await expectLocalTableScroll(page.locator('.panes blockquote .table-node-wrapper'));
    await expectLocalTableScroll(formula);
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('combobox', { name: 'Table layout' }).selectOption('natural');
    await page.keyboard.press('Escape');
    await expect.poll(() => prose.evaluate(el => el.scrollWidth - el.clientWidth)).toBeGreaterThan(1);
    expect(await insidePane()).toBe(true);
    await toggle.click();
    await expect.poll(width).toBe(1040);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 45_000);

it('defaults to fit, caps desktop tables and scrolls wide content locally across layouts and reading mode', async () => {
  const { page, errors } = await openPage(1600, false, tableLayoutSample());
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
      await expectLocalTableScroll(quoted);
      await expectLocalTableScroll(formula);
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
    expect(await page.locator('.read-input-btn, .reading-edit, .dock-position-btn').count()).toBe(0);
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

const latestReply = '[data-turn-id="turn-1:item:item-39:0"]';
function longDocument(prefix = 'Section') {
  return ['A short introduction.', ...Array.from({ length: 15 }, (_, i) => [
    `## ${prefix} ${i + 1}`, 'The same section introduction.', '### Details',
    ...Array.from({ length: 5 }, (_, n) => `Paragraph ${i}.${n} ${'说明 '.repeat(19)}`),
    '#### Example', '~~~text\n# Not a heading\nexample\n~~~', '### Results',
    '| A | B |\n| --- | --- |\n| First | Second |', 'See the [guide](https://example.com).',
  ].join('\n\n')), 'Last paragraph.'].join('\n\n');
}

async function visibleText(page: Page, selector: string, text: string) {
  return page.locator(selector).filter({ hasText: text }).evaluateAll(els => {
    const pane = document.querySelector('.panes')!.getBoundingClientRect();
    return els.some(el => {
      const box = el.getBoundingClientRect();
      return box.bottom > pane.top && box.top < pane.bottom && box.height > 0;
    });
  });
}

it.each([true, false])('restores a long reply from a cold mid-message bookmark (chunked=%s)', async chunked => {
  const count = chunked ? 260 : 185;
  const source = Array.from({ length: count }, (_, n) => `Paragraph ${n} ${'words '.repeat(10)}`).join('\n\n');
  const { page, errors } = await openPage(1440, false, source);
  try {
    await expect.poll(() => visibleText(page, latestReply + ' p', `Paragraph ${count - 1} `)).toBe(true);
    const mid = await page.evaluate((id) => {
      const row = document.querySelector<HTMLElement>('[data-turn-id="' + id + '"]')!;
      const chunks = row.querySelectorAll<HTMLElement>('.markdown-chunk');
      const chunk = chunks[Math.floor(chunks.length / 2)];
      const offset = chunk ? -100 : -Math.floor(row.offsetHeight * 0.45);
      return { id, chunk: chunk?.dataset.transcriptChunk, offset, scrollTop: 1 };
    }, 'turn-1:item:item-39:0');
    expect(!!mid.chunk).toBe(chunked);
    await page.addInitScript(anchor => {
      sessionStorage.setItem('focus-web.thread-reading.v1', JSON.stringify([{
        thread: 'thread-1', reading: false, bookmark: { turn: 'turn-1', item: 'item-39', anchor },
      }]));
    }, mid);
    await page.reload();
    await expect.poll(() => page.evaluate(({ id, chunk, offset }) => {
      const row = document.querySelector<HTMLElement>('[data-turn-id="' + id + '"]');
      const target = chunk ? row?.querySelector('[data-transcript-chunk="' + chunk + '"]') : row;
      const pane = document.querySelector('.panes')?.getBoundingClientRect();
      if (!target || !pane || Math.abs(target.getBoundingClientRect().top - pane.top - offset) > 2) return false;
      return [...target.querySelectorAll('p')].some(p => {
        const b = p.getBoundingClientRect();
        return b.top < pane.bottom && b.bottom > pane.top && p.textContent?.includes('Paragraph');
      });
    }, mid), { timeout: 8000 }).toBe(true);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 40_000);

it('scrolls tall text diagrams with the conversation and keeps wide lines inside each block', async () => {
  const diagram = ['  start ' + '─'.repeat(160) + '► end', ...Array(44).fill('    │'), '    └──► done'].join('\n');
  const source = ['python', 'text', 'TXT', 'plaintext', ''].map(lang =>
    '~~~' + lang + '\n' + diagram + '\n~~~').join('\n\n');
  const { page, errors } = await openPage(390, false, source);
  try {
    const pane = page.locator('.panes');
    const blocks = page.locator(latestReply + ' .md-code-block pre');
    await blocks.nth(4).waitFor();
    await page.evaluate(() => document.fonts.ready);
    for (const reading of [false, true]) {
      if (reading) await page.locator('[data-reading-mode-toggle][aria-label="Enter reading mode"]:visible').click();
      for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: 844 });
        const layout = await blocks.evaluateAll(items => items.map(el => {
          el.scrollLeft = el.scrollWidth;
          return {
            vertical: el.scrollHeight > el.clientHeight + 1,
            horizontal: el.scrollLeft > 0,
            source: el.querySelector('code')?.textContent,
          };
        }));
        expect(layout.map(block => block.vertical)).toEqual([true, false, false, false, false]);
        for (const block of layout.slice(1)) {
          expect(block.horizontal).toBe(true);
          expect(block.source).toBe(diagram);
        }
        expect(await pane.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      }
    }
    const last = blocks.last();
    await last.hover();
    const before = await pane.evaluate(el => el.scrollTop);
    await page.mouse.wheel(0, -180);
    await expect.poll(() => pane.evaluate(el => el.scrollTop)).toBeLessThan(before);
    expect(await last.evaluate(el => el.scrollTop)).toBe(0);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 40_000);

it('offers a start action for a short reply without turning a single heading into an outline', async () => {
  const { page, errors } = await openPage(320, false,
    'Opening words.\n\n## One title\n\n> ### In a quote\n\n- Item\n  ### In a list\n\n~~~text\n## In code\n~~~\n\n##\n\nDone.');
  try {
    const row = page.locator(latestReply);
    await row.locator('.md h2').first().waitFor();
    await row.getByRole('button', { name: 'Reply navigation' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Read from start' }).click();
    expect(await row.locator('.markdown-chunk').count()).toBe(0);
    expect(await row.getByRole('button', { name: 'Reply outline' }).count()).toBe(0);
    expect(await page.locator('.reply-outline-trigger').count()).toBe(0);
    expect(await page.locator('[data-turn-id="turn-1:item:item-38:0"] .reply-action').count()).toBe(0);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 35_000);

it('jumps between unchunked sections in both modes without losing diff lines or the introduction', async () => {
  const paragraphs = (label: string) => Array.from({ length: 28 }, (_, i) =>
    `${label} ${i} ${'说明 '.repeat(22)}`).join('\n\n');
  const source = ['Introductory paragraph.', '## **Details**', paragraphs('First'),
    '~~~diff\n-old\n+new\n~~~', 'Details\n-------', paragraphs('Second'), 'Last paragraph.'].join('\n\n');
  const { page, errors, submitted } = await openPage(390, false, source);
  try {
    const row = page.locator(latestReply);
    const dialog = page.getByRole('dialog', { name: 'Reply outline' });
    const trigger = page.locator('.reply-outline-trigger');
    const waitFor = (text: string) => expect.poll(() => visibleText(page, latestReply + ' p', text),
      { timeout: 8000 }).toBe(true);
    await waitFor('Last paragraph.');
    expect(await row.locator('.markdown-chunk').count()).toBe(0);
    expect(await row.locator('.diff-line').allTextContents()).toEqual(['-old', '+new']);
    for (const reading of [false, true]) {
      if (reading) await page.locator('[data-reading-mode-toggle][aria-label="Enter reading mode"]:visible').click();
      await row.getByRole('button', { name: 'Read from start' }).click();
      await waitFor('Introductory paragraph.');
      await trigger.click();
      expect(await dialog.locator('.section-title span').allTextContents()).toEqual(['Details', 'Details']);
      await dialog.locator('.section-title').nth(1).click();
      await waitFor('Second 0 ');
      await trigger.click();
      expect(await dialog.locator('.section-title').nth(1).getAttribute('aria-current')).toBe('location');
      await dialog.locator('.section-title').first().click();
      await waitFor('First 0 ');
      await page.locator('.panes.restoring-bookmark').waitFor({ state: 'hidden' });
      await row.locator('.diff-wrap').evaluate(el => el.scrollIntoView({ block: 'start' }));
      await trigger.click();
      expect(await dialog.locator('.section-title').first().getAttribute('aria-current')).toBe('location');
      await dialog.getByRole('button', { name: 'End of reply' }).click();
      await waitFor('Last paragraph.');
      await trigger.waitFor({ state: 'hidden' });
    }
    expect(submitted).toEqual([]);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 50_000);

it('keeps copying and outline navigation local to each reply, including prose without headings', async () => {
  const prose = Array.from({ length: 220 }, (_, n) => `Plain paragraph ${n} ${'words '.repeat(8)}end.`).join('\n\n');
  const { page, errors } = await openPage(390, false, prose, longDocument('Earlier'));
  try {
    const row = page.locator(latestReply);
    const earlier = '[data-turn-id="turn-1:item:item-37:0"]';
    const dialog = page.getByRole('dialog', { name: 'Reply outline' });
    const trigger = page.locator('.reply-outline-trigger');
    await expect.poll(() => visibleText(page, latestReply + ' p', 'Plain paragraph 219 ')).toBe(true);
    expect(await page.locator('.panes.is-following').count()).toBe(1);
    expect(await trigger.count()).toBe(0);
    expect(await row.locator('p').count()).toBeLessThan(220);
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', { value: {
        writeText: async (text: string) => { Object.assign(window, { copied: text }); },
      } });
    });
    await row.locator('button.a-cpbtn:not(.reply-action)').click();
    expect(await page.evaluate(() => (window as unknown as { copied: string }).copied)).toBe(prose);
    expect(await row.getByRole('button', { name: 'Reply outline' }).count()).toBe(0);
    await row.getByRole('button', { name: 'Read from start' }).click();
    await expect.poll(() => visibleText(page, latestReply + ' p', 'Plain paragraph 0 ')).toBe(true);
    await trigger.click();
    await page.getByRole('dialog', { name: 'Reply navigation' }).getByRole('button', { name: 'End of reply' }).click();
    await expect.poll(() => visibleText(page, latestReply + ' p', 'Plain paragraph 219 ')).toBe(true);
    await row.getByRole('button', { name: 'Read from start' }).click();
    await expect.poll(() => visibleText(page, latestReply + ' p', 'Plain paragraph 0 ')).toBe(true);
    await page.locator('.panes').hover();
    await page.mouse.wheel(0, -450);
    await expect.poll(() => visibleText(page, earlier + ' p', 'Last paragraph.')).toBe(true);
    await page.locator(earlier).getByRole('button', { name: 'Reply outline' }).click();
    await dialog.getByRole('button', { name: 'Earlier 5', exact: true }).click();
    await expect.poll(() => visibleText(page, earlier + ' h2', 'Earlier 5')).toBe(true);
    await trigger.click();
    expect(await dialog.locator('[aria-current=location]').textContent()).toContain('Earlier 5');
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 40_000);

it('navigates a long reply across widths and restores the selected section after reload', async () => {
  const documentText = longDocument();
  expect(documentText.length).toBeLessThan(16_384);
  const { page, errors, submitted } = await openPage(390, false, documentText);
  try {
    const row = page.locator(latestReply);
    const dialog = page.getByRole('dialog', { name: 'Reply outline' });
    const trigger = page.locator('.reply-outline-trigger');
    const start = row.getByRole('button', { name: 'Read from start' });
    const waitFor = (tag: string, label: string) => expect.poll(
      () => visibleText(page, latestReply + ' ' + tag, label), { timeout: 8000 },
    ).toBe(true);
    await waitFor('p', 'Last paragraph.');
    expect(await row.locator('.markdown-chunk').count()).toBeGreaterThan(5);
    expect(await row.locator('h2').count()).toBeLessThan(15);
    await start.click();
    await waitFor('p', 'A short introduction.');
    await trigger.click();
    expect(await dialog.getByText('Not a heading', { exact: false }).count()).toBe(0);
    expect(await dialog.locator('.section-title').count()).toBe(15);
    await dialog.getByRole('button', { name: 'Expand Section 8', exact: true }).click();
    await dialog.getByRole('button', { name: 'Details', exact: true }).click();
    await waitFor('p', 'Paragraph 7.0');
    await trigger.click();
    expect(await dialog.locator('[aria-current=location]').textContent()).toContain('Details');
    expect(await dialog.getByRole('button', { name: 'Collapse Section 8' }).isVisible()).toBe(true);
    await page.keyboard.press('Escape');
    await page.locator('.panes.restoring-bookmark').waitFor({ state: 'hidden' });
    await expect.poll(() => page.evaluate(() => JSON.parse(sessionStorage.getItem('focus-web.thread-reading.v1')!)
      ?.find((r: { thread: string }) => r.thread === 'thread-1')?.bookmark?.anchor?.node)).toBeTypeOf('number');
    await page.reload();
    await waitFor('p', 'Paragraph 7.0');

    for (const reading of [false, true]) {
      if (reading) await page.locator('[data-reading-mode-toggle][aria-label="Enter reading mode"]:visible').click();
      for (const width of [320, 390, 768, 1440, 1920]) {
        await page.setViewportSize({ width, height: 844 });
        await trigger.click();
        expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
        await dialog.getByRole('button', { name: 'Section 14', exact: true }).click();
        await waitFor('h2', 'Section 14');
        await trigger.click();
        await dialog.getByRole('button', { name: 'Read from start' }).click();
        await waitFor('p', 'A short introduction.');
      }
    }
    await trigger.click();
    await dialog.getByRole('button', { name: 'Section 15', exact: true }).click();
    await waitFor('h2', 'Section 15');
    await start.click();
    await waitFor('p', 'A short introduction.');
    await trigger.click();
    await dialog.getByRole('button', { name: 'End of reply' }).click();
    await waitFor('p', 'Last paragraph.');
    await trigger.waitFor({ state: 'hidden' });
    await row.getByRole('button', { name: 'Reply outline' }).click();
    await dialog.getByRole('button', { name: 'Section 9', exact: true }).click();
    await waitFor('p', 'Paragraph 8.0');
    await page.locator('.panes').hover();
    await page.mouse.wheel(0, -600);
    await expect.poll(() => page.locator('.panes.restoring-bookmark').count()).toBe(0);
    expect(submitted).toEqual([]);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 90_000);

it('switches between a reply section and the same full-page draft, respecting native Back', async () => {
  const { page, errors, submitted } = await openPage(390, false, longDocument(), undefined, true);
  try {
    const input = page.locator('#composer-input');
    const original = await input.elementHandle();
    const back = () => page.evaluate(() => window.__focusBack!());
    const edit = page.locator('.reading-edit');
    const read = page.locator('.read-input-btn:visible');
    await read.click();
    expect(await edit.getAttribute('aria-label')).toBe('Write');
    const actions = page.locator('.reading-actions');
    const start = page.locator(latestReply).getByRole('button', { name: 'Read from start' });
    await expect.poll(async () => {
      const row = await start.boundingBox(), buttons = await actions.boundingBox();
      return row && buttons && row.y + row.height <= buttons.y;
    }).toBe(true);
    await start.click();
    await page.locator('.reply-outline-trigger').click();
    await page.getByRole('button', { name: 'Section 9', exact: true }).click();
    const heading = page.locator(latestReply + ' h2').filter({ hasText: 'Section 9' });
    await expect.poll(() => visibleText(page, latestReply + ' h2', 'Section 9')).toBe(true);
    const position = await heading.evaluate(el => el.getBoundingClientRect().top);
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await page.locator('.newmsg-pill').waitFor();
      const left = (await page.locator('.reading-editor-actions').boundingBox())!;
      const center = (await page.locator('.newmsg-pill').boundingBox())!;
      const right = (await page.locator('.reply-outline-trigger').boundingBox())!;
      expect(left.x + left.width).toBeLessThanOrEqual(center.x);
      expect(center.x + center.width).toBeLessThanOrEqual(right.x);
    }
    await edit.click();
    await page.locator('.expanded-editor-collapse').waitFor();
    expect(await original!.evaluate(el => el === document.activeElement)).toBe(true);
    await viewport(page, 430);
    await page.locator('.file-input-hidden').setInputFiles({
      name: 'draft.txt', mimeType: 'text/plain', buffer: Buffer.from('abc'),
    });
    await page.locator('.att-strip').getByText('draft.txt').waitFor();
    await input.fill(draft + draft);
    await input.evaluate(el => { el.setSelectionRange(420, 426, 'backward'); el.scrollTop = 320; });
    await read.click();
    await viewport(page, 844);
    await expect.poll(() => heading.evaluate(el => el.getBoundingClientRect().top)).toBeCloseTo(position, 0);
    expect(await edit.getAttribute('aria-label')).toBe('Continue input');
    await edit.locator('.composer-draft-dot').waitFor();
    expect(await back()).toBe(false);
    await edit.click();
    await viewport(page, 430);
    expect(await original!.evaluate(el => el === document.activeElement)).toBe(true);
    expect(await input.inputValue()).toBe(draft + draft);
    expect(await page.locator('.att-strip').getByText('draft.txt').isVisible()).toBe(true);
    expect(await input.evaluate(el => [el.selectionStart, el.selectionEnd, el.selectionDirection, el.scrollTop]))
      .toEqual([420, 426, 'backward', 320]);
    await viewport(page, 844);
    await page.locator('.model-pill').click();
    await page.locator('.model-dropdown').waitFor();
    expect(await back()).toBe(true);
    await page.locator('.model-dropdown').waitFor({ state: 'hidden' });
    await page.locator('.toc-compact-trigger').click();
    const history = page.getByRole('dialog', { name: 'Prompt history' });
    await history.waitFor();
    expect(await back()).toBe(true);
    await history.waitFor({ state: 'hidden' });
    expect(await page.locator('.expanded-editor-collapse').isVisible()).toBe(true);
    expect(await back()).toBe(true);
    await edit.waitFor();
    await page.getByRole('button', { name: 'Exit reading mode', exact: true }).click();
    await page.locator('.expand-btn:visible').click();
    expect(await back()).toBe(true);
    await page.locator('.expand-btn:visible').waitFor();
    expect(await back()).toBe(false);
    expect(await input.inputValue()).toBe(draft + draft);
    expect(submitted).toEqual([]);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 60_000);

it('docks the same editor by available conversation width and remembers the requested width', async () => {
  const { page, errors, approval } = await openPage(1440);
  try {
    const input = page.locator('#composer-input'), pane = page.locator('.panes');
    const original = await input.elementHandle();
    const toggle = page.locator('.dock-position-btn');
    const side = page.locator('.chat-dock.side-editor');
    const width = async () => (await side.boundingBox())?.width;
    await input.fill(draft + draft);
    await toggle.click();
    await expect.poll(width).toBe(420);
    expect((await input.boundingBox())!.height).toBeGreaterThan(600);
    const bar = (await page.locator('.chat-layout > [role=separator]').boundingBox())!;
    await page.mouse.move(bar.x + 2, bar.y + 100);
    await page.mouse.down();
    await page.mouse.move(bar.x - 78, bar.y + 100);
    await page.mouse.up();
    await expect.poll(width).toBe(500);
    await input.evaluate(el => { el.focus(); el.setSelectionRange(0, 0); el.scrollTop = 0; });
    const before = await pane.evaluate(el => el.scrollTop);
    await input.press('PageDown');
    await expect.poll(() => input.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
    expect(await pane.evaluate(el => el.scrollTop)).toBe(before);
    approval(true);
    await side.getByRole('button', { name: /^Allow once/ }).waitFor();
    expect(await input.isVisible()).toBe(false);
    approval(false);
    await input.waitFor();
    const left = (await pane.boundingBox())!;
    const history = (await page.locator('.toc-compact-trigger').boundingBox())!;
    expect(history.x + history.width).toBeLessThanOrEqual(left.x + left.width);
    await page.locator('[data-reading-mode-toggle]:visible').click();
    await side.waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: 'Exit reading mode', exact: true }).click();
    await expect.poll(width).toBe(500);
    await page.setViewportSize({ width: 960, height: 844 });
    await side.waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: 'Collapse sidebar', exact: true }).click();
    await expect.poll(width).toBe(400);
    expect((await pane.boundingBox())!.width).toBe(560);
    await page.setViewportSize({ width: 919, height: 844 });
    await side.waitFor({ state: 'hidden' });
    await page.setViewportSize({ width: 920, height: 844 });
    await expect.poll(width).toBe(360);
    await page.locator('.model-pill').click();
    await page.locator('.model-dropdown').waitFor();
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 1280, height: 844 });
    await expect.poll(width).toBe(500);
    expect(await original!.evaluate(el => el === document.querySelector('#composer-input'))).toBe(true);
    expect(await input.inputValue()).toBe(draft + draft);
    await page.reload();
    await expect.poll(width).toBe(500);
    await toggle.click();
    await side.waitFor({ state: 'hidden' });
    expect(await input.inputValue()).toBe(draft + draft);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 60_000);

it('resolves cross-page jumps without leaving a return bar or changing a draft', async () => {
  const { page, errors, submitted } = await openPage(390, false, 'The newest answer.');
  const old = { id: 'old:item:q:0', role: 'user', no: 0, text: 'Far earlier question', rawTurnId: 'old', itemId: 'q' };
  const last = { id: 'turn-1:item:item-38:0', role: 'user', no: 0, text: 'Inspect the latest table', rawTurnId: 'turn-1', itemId: 'item-38' };
  const coords = { runtime_epoch: 'epoch-1', revision: 1, thread_id: 'thread-1' };
  try {
    await page.route('**/message-navigation?*', route => {
      const q = new URL(route.request().url()).searchParams;
      const action = q.get('action');
      const turns = action === 'nearby_prompts' ? q.get('direction') === 'asc' ? [last] : [old]
        : action === 'previous_prompt' ? [old] : action === 'final_answer' ? [] : [last];
      return route.fulfill({ json: { ...coords, action, turns, scanned: 41, next_cursor: null, cursor: null,
        turn_id: q.get('turn_id'), item_id: q.get('item_id') } });
    });
    await page.route('**/transcript?*', route => new URL(route.request().url()).searchParams.get('turn_id') === 'old'
      ? route.fulfill({ json: { ...coords, turn_id: 'old', view: 'transcript', target_pending: false,
        turns: [old], older_cursor: null, newer_cursor: 'newer', full_text: null } }) : route.fallback());
    await page.locator('textarea:visible').fill('keep this');
    const pane = page.locator('.panes');
    const height = await pane.evaluate(el => el.clientHeight);
    await page.locator(latestReply).getByRole('button', { name: 'Back to prompt' }).click();
    await page.locator('[data-turn-id="turn-1:item:item-38:0"]').getByRole('button', { name: 'Previous prompt' }).click();
    await page.getByText('Far earlier question').waitFor();
    expect(await page.getByRole('button', { name: 'Return to reading position' }).count()).toBe(0);
    await expect.poll(() => pane.evaluate(el => el.clientHeight)).toBe(height);
    await page.getByRole('button', { name: 'Prompt history', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Prompt history' });
    await dialog.locator('[aria-current=location]').waitFor();
    expect(await dialog.getByRole('button', { name: 'Near this position' }).getAttribute('aria-pressed')).toBe('true');
    await page.keyboard.press('Escape');
    const question = page.locator('[data-turn-id="old:item:q:0"]');
    await question.getByRole('button', { name: 'Final reply' }).click();
    const status = page.locator('.message-jump-status');
    await status.getByText('No confirmed final reply yet').waitFor();
    await status.getByRole('button', { name: 'Close' }).click();
    await status.waitFor({ state: 'detached' });
    await question.getByRole('button', { name: 'Next prompt' }).click();
    await page.getByText('The newest answer.').waitFor();
    await expect.poll(() => pane.evaluate(el => el.clientHeight)).toBe(height);
    expect(await page.locator('textarea:visible').inputValue()).toBe('keep this');
    expect(errors).toEqual([]);
    expect(submitted).toEqual([]);
  } finally { await page.close(); }
}, 40_000);

it('finds a virtualized paragraph and keeps search controls and results while reading', async () => {
  const markdown = Array.from({ length: 300 }, (_, i) =>
    'Paragraph ' + i + ' ' + 'extra words '.repeat(15) + (i === 40 ? 'fiveNeedle' : i === 270 ? 'sixNeedle' : '')).join('\n\n');
  const { page, errors } = await openPage(390, false, markdown);
  try {
    const queries: string[] = [];
    await page.route('**/conversation-search?*', route => {
      const params = new URL(route.request().url()).searchParams;
      queries.push(params.get('scope')!);
      return route.fulfill({ json: { runtime_epoch: 'epoch-1', revision: 1, thread_id: 'thread-1',
        cursor: null, next_cursor: null, scanned: 2, query: params.get('query'),
        occurrences: ['fiveNeedle', 'sixNeedle'].map(snippet => ({ turn_id: 'turn-1', item_id: 'item-39',
          kind: 'reply', time_ms: 1790550000000, turn_cursor: 'turn', snippet,
          snippet_match_range: { start: snippet.length - 6, end: snippet.length } })) } });
    });
    await page.getByRole('button', { name: 'Prompt history', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Search conversation', exact: true }).click();
    const panel = page.locator('.conversation-search-panel');
    await panel.getByLabel('Message type').selectOption('replies');
    await panel.getByRole('textbox').fill('Needle');
    await panel.getByRole('button', { name: 'Search', exact: true }).click();
    await panel.locator('.conversation-search-result').first().click();
    await expect.poll(() => visibleText(page, latestReply + ' p', 'fiveNeedle'), { timeout: 7000 }).toBe(true);
    expect(await page.getByRole('button', { name: 'Return to reading position' }).count()).toBe(0);
    await page.getByRole('button', { name: 'Next match' }).click();
    await expect.poll(() => visibleText(page, latestReply + ' p', 'sixNeedle'), { timeout: 7000 }).toBe(true);
    await expect.poll(() => page.evaluate(() => {
      const selection = CSS.highlights.get('focus-search-hit');
      return selection && [...selection].map(range => range.toString()).join('');
    })).toBe('Needle');
    await page.locator('.search-reading-bar .excerpt').click();
    expect(await panel.getByRole('textbox').inputValue()).toBe('Needle');
    expect(await panel.getByLabel('Message type').inputValue()).toBe('replies');
    expect(await panel.locator('[aria-current=location]').textContent()).toContain('sixNeedle');
    expect(queries).toEqual(['replies']);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 45_000);

it('keeps the latest message links in view when rapid width changes clamp the scroll position', async () => {
  const { page, errors } = await openPage(390, false, 'A short answer.');
  try {
    const pane = page.locator('.panes');
    const links = page.locator(latestReply + ' .message-links');
    await links.waitFor();
    await page.evaluate(() => document.fonts.ready);
    const sizes = await pane.evaluate(async el => {
      for (let i = 0; i < 8; i++) await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      const start = el.scrollTop;
      // Both width changes can land before the browser delivers the first scroll event.
      el.style.width = '1280px';
      const clamped = el.scrollTop;
      el.style.width = '320px';
      // Deliver scroll before ResizeObserver can schedule a follow frame.
      el.dispatchEvent(new Event('scroll'));
      return { start, clamped, end: el.scrollHeight - el.clientHeight };
    });
    expect(sizes.clamped).toBeLessThan(sizes.start - 1);
    expect(sizes.end).toBeGreaterThan(sizes.clamped + 1);
    await expect.poll(() => links.evaluate(el => {
      const scroller = el.closest('.panes')!;
      const viewport = scroller.getBoundingClientRect(), box = el.getBoundingClientRect();
      return scroller.classList.contains('is-following') && box.top >= viewport.top && box.bottom <= viewport.bottom
        && scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 1;
    })).toBe(true);
    await pane.hover();
    await page.mouse.wheel(0, -180);
    await page.locator('.panes:not(.is-following)').waitFor();
    await expect.poll(() => pane.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeGreaterThan(1);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 35_000);

it('fits bilingual prompt and reply controls in both reading modes and respects independent preferences', async () => {
  const { page, errors } = await openPage(390, false, 'A short answer.');
  try {
    for (const language of ['zh', 'en']) {
      await page.evaluate(locale => {
        localStorage.setItem('kimi-locale', locale);
        localStorage.setItem('kimi-web.ui-font-size', locale === 'zh' ? '20' : '14');
        sessionStorage.removeItem('focus-web.thread-reading.v1');
      }, language);
      await page.reload();
      const last = page.locator(latestReply);
      const prompt = page.locator('[data-turn-id="turn-1:item:item-38:0"]');
      await last.locator('.message-links').waitFor();
      for (const reading of [false, true]) {
        if (reading) await page.locator('[data-reading-mode-toggle]:visible').first().click();
        for (const width of [320, 360, 375, 390, 430, 768, 1280, 1440, 1920]) {
          await page.setViewportSize({ width, height: 844 });
          await expect.poll(() => page.locator('.panes').evaluate(pane => pane.scrollWidth <= pane.clientWidth + 1)).toBe(true);
          for (const row of [prompt, last]) {
            const buttons = row.locator('.message-links button:visible');
            await expect.poll(() => buttons.count()).toBeGreaterThan(0);
            if (width === 320) expect(await buttons.count()).toBe(1);
            if (width === 1920) expect(await buttons.count()).toBe(3);
            expect(await buttons.evaluateAll(items => items.every(button => button.getAttribute('aria-label')
              && button.getBoundingClientRect().right <= innerWidth))).toBe(true);
          }
        }
      }
    }
    await page.evaluate(() => {
      localStorage.setItem('focus-web.prompt-links', 'menu');
      localStorage.setItem('focus-web.reply-links', 'compact');
    });
    await page.setViewportSize({ width: 320, height: 760 });
    await page.reload();
    await page.locator(latestReply + ' .message-links.compact').waitFor();
    expect(await page.locator(latestReply + ' .message-links button:visible').count()).toBe(3);
    expect(await page.locator('.u-meta .message-links.menu button:visible').count()).toBeGreaterThan(0);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 65_000);

it('reaches either end of a long reply without headings and jumps between that reply and its prompt', async () => {
  const { page, errors } = await openPage(320, false, Array.from({ length: 90 }, (_, i) => 'Plain line ' + i + '.').join('\n\n'));
  try {
    await page.route('**/message-navigation?*', route => {
      const q = new URL(route.request().url()).searchParams;
      const action = q.get('action');
      const final = action === 'final_answer';
      const itemId = final ? 'item-39' : 'item-38';
      return route.fulfill({ json: { runtime_epoch: 'epoch-1', revision: 1, thread_id: 'thread-1', action,
        scanned: 2, next_cursor: null, cursor: null, turn_id: q.get('turn_id'), item_id: q.get('item_id'),
        turns: [{ rawTurnId: 'turn-1', itemId, no: 0, id: 'turn-1:item:' + itemId + ':0',
          role: final ? 'assistant' : 'user', text: '' }] } });
    });
    const tail = page.locator(latestReply + ' .jump-menu');
    const dialog = page.getByRole('dialog');
    await tail.click();
    await dialog.getByRole('button', { name: 'Back to prompt' }).click();
    const prompt = page.locator('[data-turn-id="turn-1:item:item-38:0"]');
    await expect.poll(() => visibleText(page, '.u-text', 'Inspect the latest table')).toBe(true);
    await prompt.locator('.jump-menu').click();
    await dialog.getByRole('button', { name: 'Final reply' }).click();
    await expect.poll(() => visibleText(page, latestReply + ' p', 'Plain line 0.')).toBe(true);
    await page.locator('.reply-outline-trigger').click();
    await dialog.getByRole('button', { name: 'End of reply' }).click();
    await expect.poll(() => visibleText(page, latestReply + ' p', 'Plain line 89.')).toBe(true);
    await tail.click();
    await dialog.getByRole('button', { name: 'Read from start' }).click();
    await expect.poll(() => visibleText(page, latestReply + ' p', 'Plain line 0.')).toBe(true);
    expect(await page.getByRole('button', { name: 'Return to reading position' }).count()).toBe(0);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 40_000);

it('cancels a pending time-only prompt search landing on exit', async () => {
  const { page, errors } = await openPage(320, false, 'Latest reply');
  const coords = { runtime_epoch: 'epoch-1', revision: 1, thread_id: 'thread-1' };
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  try {
    await page.route('**/conversation-search?*', route => route.fulfill({ json: {
      ...coords, query: '', cursor: null, next_cursor: null, scanned: 1,
      occurrences: [{ turn_id: 'old', item_id: 'q', kind: 'prompt', time_ms: Date.now(), turn_cursor: null,
        snippet: 'Past question', snippet_match_range: { start: 0, end: 0 } }],
    } }));
    await page.route('**/transcript?*', async route => {
      if (new URL(route.request().url()).searchParams.get('turn_id') !== 'old') return route.fallback();
      await delayed;
      return route.fulfill({ json: { ...coords, turn_id: 'old', view: 'transcript', target_pending: false,
        turns: [{ id: 'old:item:q:0', role: 'user', no: 0, text: 'Past question', rawTurnId: 'old', itemId: 'q' }],
        older_cursor: null, newer_cursor: 'newer', full_text: null } });
    });
    await page.getByRole('button', { name: 'Prompt history', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Search conversation', exact: true }).click();
    const panel = page.locator('.conversation-search-panel');
    await panel.getByLabel('Message type').selectOption('prompts');
    await panel.getByLabel('Date range').selectOption('today');
    const request = page.waitForRequest('**/conversation-search?*');
    await panel.getByRole('button', { name: 'Search', exact: true }).click();
    const params = new URL((await request).url()).searchParams;
    expect(params.get('query')).toBe('');
    expect(params.get('scope')).toBe('prompts');
    expect(Number(params.get('after_ms'))).toBeLessThanOrEqual(Date.now());
    expect(Number(params.get('before_ms'))).toBeGreaterThan(Date.now());
    const locate = page.waitForRequest('**/transcript?*turn_id=old*');
    await panel.locator('.conversation-search-result').click();
    const pending = await locate;
    await page.locator('.message-jump-status').getByRole('button', { name: 'Cancel' }).waitFor();
    const aborted = page.waitForEvent('requestfailed', req => req === pending);
    await page.getByRole('button', { name: 'Exit search' }).click();
    release();
    await aborted;
    await page.locator('.search-reading-bar, .message-jump-status').waitFor({ state: 'hidden' });
    expect(await page.locator('[data-turn-id="old:item:q:0"]').count()).toBe(0);
    expect(await page.locator(latestReply).isVisible()).toBe(true);
    expect(errors).toEqual([]);
  } finally { release(); await page.close(); }
}, 40_000);
