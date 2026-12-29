import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { chromium, type Browser, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { registration } from './focus-api-test-support';

const assets = new URL('../../mobile/harmony/entry/src/main/resources/rawfile/', import.meta.url);
const entries = ['A', 'Alias', 'C', 'Current', 'Offline'].map((name,i) => ({ name, id: 'site-' + i }));
type BatchCall = { site: string; action: string; body: Record<string, string> };
const ids = 'aacde';
const snapshot = (id:string) => ({
  installation_id: id.repeat(32), request_id: '', installed: {channel:'local',version:'1',build_id:'build-1',source_revision:'1'.repeat(40)},
  operation: {state:'idle',phase:'idle',operation_id:'',target:'',resolved_commit:'',requested_commit:'',message:'',error:''},
});
let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch({ headless: true,
    ...(process.env.FOCUS_TEST_CHROMIUM_EXECUTABLE ? { executablePath: process.env.FOCUS_TEST_CHROMIUM_EXECUTABLE } : {}) });
});
afterAll(async () => { await browser?.close(); });

async function openManager(page: Page, respond: (call: BatchCall) => unknown, sites = entries) {
  await page.route('http://manager.test/**', route => {
    const name = new URL(route.request().url()).pathname.slice(1);
    return route.fulfill({contentType:name.endsWith('.js') ? 'text/javascript' : 'text/html',
      body:readFileSync(new URL(name,assets))});
  });
  await page.exposeFunction('batchTestCall', respond);
  await page.addInitScript(({entries}) => {
    const w = window as any;
    w.prompt = (key:string,text:string) => {
      if (key.endsWith('/init')) return JSON.stringify({sites:entries,...JSON.parse(localStorage.getItem('batch') || '{}')});
      if (key.endsWith('/save')) { localStorage.setItem('batch',text); return 'ok'; }
      if (key.endsWith('/request')) {
        const req = JSON.parse(text);
        w.batchTestCall(req).then((result:unknown) => w.focusBatchResult(req.id,result));
        return 'ok';
      }
      return '';
    };
  },{entries:sites});
  await page.goto('http://manager.test/server-updates.html');
}

it('groups aliases, pins one confirmation per checked installation, and reconciles a lost reply after reopening', async () => {
  const page = await browser.newPage();
  const calls: BatchCall[] = [];
  const status = new Map([...ids].map(id => [id,snapshot(id)]));
  try {
    await openManager(page, call => {
      calls.push(call);
      const index = entries.findIndex(s => s.id === call.site);
      if (index === 4) return {error:'入口暂不可达'};
      const value = status.get(ids[index]!)!;
      if (call.action === 'prepare') {
        if (index === 3) return {data:{...value, outcome:'current',target:'main',revision:'1'.repeat(40)}};
        value.request_id = call.body.request_id!;
        Object.assign(value.operation,{operation_id:(index === 0 ? 'f' : 'e').repeat(32),state:'ready',target:'main',resolved_commit:'2'.repeat(40)});
        // The manager must recover the server-issued ID even without this response.
        if (index === 0) return {error:'连接中断'};
        return {data:{...value,outcome:'prepared',target:'main',revision:'2'.repeat(40)}};
      }
      if (call.action === 'apply') {
        expect(call.body.operation_id).toBe(value.operation.operation_id);
        value.operation.state = 'succeeded';
        return {error:'连接中断'};
      }
      return {data:value};
    });
    await page.getByText('检查并准备全部').click();
    await expect.poll(async () => await page.locator('#apply').textContent(), {timeout:12000})
      .toContain('2 套安装');
    expect(calls.filter(c => c.action === 'prepare').map(c => c.site)).toEqual(['site-0','site-2','site-3']);
    expect(await page.locator('.card').count()).toBe(4);
    expect(await page.getByText('已是最新').count()).toBe(1);
    await page.getByRole('checkbox',{name:'更新 C',exact:true}).uncheck();
    await page.getByRole('button',{name:'确认更新已就绪的 1 套安装'}).click();
    await expect.poll(() => calls.filter(c => c.action === 'apply').length).toBe(1);
    await page.reload();
    await expect.poll(async () => await page.getByText('更新成功').count()).toBe(1);
    expect(calls.filter(c => c.action === 'apply').map(c => c.site)).toEqual(['site-0']);
    expect(calls.filter(c => c.action === 'prepare').length).toBe(3);
  } finally { await page.close(); }
}, 25000);

it('checks only the marked entries on a first check and after a partial failure', async () => {
  const page = await browser.newPage({viewport:{width:390,height:844}});
  const status = new Map([...ids].map(id => [id,snapshot(id)]));
  const calls: string[] = [];
  let recovered = false;
  const all = page.getByRole('button',{name:'检查并准备全部'});
  const selected = page.getByRole('button',{name:/检查并准备所选/});
  const box = (action: string, name: string) => page.getByRole('checkbox',{name:action + ' ' + name,exact:true});
  const checkSelected = async () => {
    await selected.click();
    await expect.poll(() => all.isEnabled()).toBe(true);
    return calls.splice(0);
  };
  try {
    await openManager(page, ({site,action,body}) => {
      calls.push([site,action,body.target].filter(Boolean).join(' '));
      const id = ids[entries.findIndex(entry => entry.id === site)]!;
      const value = status.get(id)!;
      if (!recovered && site === 'site-1') return {error:'入口暂不可达'};
      if (action === 'status') return {data:value};
      if (action !== 'prepare') throw Error('Unexpected ' + action);
      if (!recovered && site === 'site-4') return {error:'查询 main 失败',rejected:true};
      if (site === 'site-3') return {data:{...value,outcome:'current',target:'main',revision:'1'.repeat(40)}};
      if (value.operation.state === 'idle') {
        value.request_id = body.request_id!;
        Object.assign(value.operation,{operation_id:id.repeat(32),state:'ready',target:'main',resolved_commit:'2'.repeat(40)});
      }
      return {data:{...value,outcome:'prepared',target:'main',revision:'2'.repeat(40)}};
    });
    expect(await selected.isDisabled()).toBe(true);
    await page.getByRole('combobox',{name:'更新渠道'}).selectOption('main');
    await box('检查','C').check();
    expect(await checkSelected()).toEqual(['site-2 status','site-2 prepare main']);
    await box('更新','C').uncheck();
    await all.click();
    await expect.poll(() => all.isEnabled()).toBe(true);
    expect(await page.getByText('查询 main 失败').count()).toBe(1);
    expect(await page.getByText('入口暂不可达').count()).toBe(1);
    calls.length = 0;

    recovered = true;
    await box('检查','C').uncheck();
    await box('检查','Offline').check();
    expect(await checkSelected()).toEqual(['site-4 status','site-4 prepare main']);
    expect(await box('更新','Offline').isChecked()).toBe(true);
    expect(await box('更新','C').isChecked()).toBe(false);
    expect(await box('更新','A').isChecked()).toBe(true);
    expect(await page.getByText('已是最新').count()).toBe(1);

    await box('检查','Offline').uncheck();
    await box('更新','A').uncheck();
    await box('检查','Alias').check();
    expect(await checkSelected()).toEqual(['site-1 status','site-1 prepare main']);
    expect(await box('更新','A、Alias').isChecked()).toBe(false);
    expect(await checkSelected()).toEqual(['site-0 status','site-1 status','site-0 prepare main']);
  } finally { await page.close(); }
});

const card = (page: Page, name: string) => page.locator('.card').filter({has:page.getByRole('heading',{name,exact:true})});
const revision = '2'.repeat(40);
function setOperation(value: ReturnType<typeof snapshot>, state: string, id: string, error = '') {
  Object.assign(value.operation, {state, phase:state === 'checking' ? 'source_clone' : state, operation_id:id, target:'main', requested_commit:revision,
    resolved_commit:state === 'ready' ? revision : '', message:'', error});
}
const prepared = (value: ReturnType<typeof snapshot>) => ({data:{...value, outcome:'prepared',target:'main',revision,version:''}});
const current = (value: ReturnType<typeof snapshot>) => ({data:{...value, outcome:'current',target:'main',
  revision:value.installed.source_revision,version:''}});

it('keeps an old failed worker inside one disclosure after a current check, status reads and cold starts', async () => {
  const page = await browser.newPage({viewport:{width:360,height:720}});
  const value = snapshot('a'), old = 'a'.repeat(32), error = 'dependency download: timed out';
  setOperation(value,'failed',old,error);
  const calls: string[] = [];
  const row = card(page,'A、Alias');
  const status = (text:string) => expect.poll(() => row.locator('.status').textContent()).toBe(text);
  const read = () => row.getByRole('button',{name:'查看状态'}).click();
  try {
    await openManager(page, ({action}) => {
      calls.push(action);
      return action === 'prepare' ? current(value) : {data:value};
    },entries.slice(0,2));
    await page.locator('#check').click();
    await status('已是最新');
    expect(await row.innerText()).not.toMatch(/目标 |失败|timed out|操作 ID|重新检查|打开实例/);
    expect(await row.locator('details').count()).toBe(1);
    await row.getByText('操作记录',{exact:true}).click();
    expect(await row.innerText()).toContain(error);
    expect(await row.locator('details code').allTextContents()).toEqual([old]);
    expect(await row.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await read();
    await status('上次检查时已是最新');
    expect(await row.locator('details[open]').count()).toBe(1);
    await page.reload();
    await status('上次检查时已是最新');
    expect(await row.innerText()).not.toContain(error);
    await page.evaluate(() => { (window as any).focusBatchActive(false); (window as any).focusBatchActive(true); });
    await expect.poll(() => calls.filter(a => a === 'status').length).toBe(6);
    await status('上次检查时已是最新');
    setOperation(value,'failed','b'.repeat(32),'new failure');
    await read();
    await status('更新失败');
    expect(await row.innerText()).toContain('new failure');
    expect(await row.getByRole('button',{name:'重新检查'}).isVisible()).toBe(true);
    expect(calls.filter(action => action !== 'status')).toEqual(['prepare']);
  } finally { await page.close(); }
},15000);

it('clears a saved failed operation when a later update succeeds but keeps a newer lookup failure', async () => {
  const page = await browser.newPage();
  const value = snapshot('a'), prior = 'b'.repeat(32);
  setOperation(value,'succeeded','c'.repeat(32));
  value.operation.resolved_commit = value.installed.source_revision;
  const row = card(page,'A');
  try {
    await openManager(page, ({action}) => action === 'prepare'
      ? {error:'查询 main 失败',rejected:true} : {data:value}, entries.slice(0,1));
    await page.evaluate(({install,prior}) => localStorage.setItem('batch', JSON.stringify({records:{
      'site-0':{install,op:prior,sent:false,failure:{op:prior,target:'main',message:'old failure'}},
    }})),{install:value.installation_id,prior});
    await page.reload();
    await row.getByText('更新成功',{exact:true}).waitFor();
    expect(await row.innerText()).not.toMatch(/操作 ID|目标 |old failure/);
    expect(await row.locator('code').allTextContents()).toEqual([value.operation.operation_id]);
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('batch')!).records['site-0'].failure)).toBeUndefined();
    await page.locator('#check').click();
    await row.getByText('检查失败',{exact:true}).waitFor();
    expect(await row.innerText()).toContain('查询 main 失败');
    await page.reload();
    await row.getByText('检查失败',{exact:true}).waitFor();
    expect(await row.innerText()).not.toContain('更新成功');
    expect(await row.getByRole('button',{name:'重新检查'}).isVisible()).toBe(true);
  } finally { await page.close(); }
});

it.each(['installation','channel','build','version','revision','selected channel','unknown','checking','ready'])(
  'invalidates the saved check when %s changes and never authorizes a retained operation', async change => {
    const page = await browser.newPage();
    const value = snapshot('a');
    setOperation(value,'failed','e'.repeat(32),'previous failure');
    const row = card(page,'A');
    const writes: string[] = [];
    try {
      await openManager(page, ({action}) => {
        if (action === 'status') return {data:value};
        writes.push(action); return current(value);
      },entries.slice(0,1));
      await page.locator('#check').click();
      await row.getByText('已是最新',{exact:true}).waitFor();
      if (change === 'installation') value.installation_id = 'c'.repeat(32);
      if (change === 'channel') value.installed.channel = 'stable';
      if (change === 'build') value.installed.build_id = 'build-2';
      if (change === 'version') value.installed.version = '2';
      if (change === 'revision') value.installed.source_revision = '1'.repeat(39)+'2';
      if (change === 'selected channel') await page.locator('#channel').selectOption('stable');
      if (['unknown','checking','ready'].includes(change)) setOperation(value,change,value.operation.operation_id);
      await page.reload();
      const expected: Record<string,string> = {unknown:'结果待核实',checking:'正在准备',ready:'已有准备，检查后可确认'};
      await row.getByText(expected[change] || '更新失败',{exact:true}).waitFor();
      expect(await row.innerText()).not.toContain('已是最新');
      expect(await page.locator('#apply').isDisabled()).toBe(true);
      expect(writes).toEqual(['prepare']);
    } finally { await page.close(); }
  },10000);

it('gives a later successful apply priority over a refusal while the same operation was ready', async () => {
  const page = await browser.newPage();
  const value = snapshot('a'), row = card(page,'A');
  setOperation(value,'ready','a'.repeat(32));
  try {
    await openManager(page, ({action}) => action === 'prepare'
      ? {error:'查询失败',rejected:true} : {data:value}, entries.slice(0,1));
    await page.locator('#check').click();
    await row.getByText('检查失败',{exact:true}).waitFor();
    expect(await page.locator('#apply').isDisabled()).toBe(true);
    value.operation.state = value.operation.phase = 'succeeded';
    value.installed.source_revision = revision;
    await row.getByRole('button',{name:'查看状态'}).click();
    await row.getByText('更新成功',{exact:true}).waitFor();
    expect(await row.textContent()).not.toContain('查询失败');
  } finally { await page.close(); }
});

it('remembers an up-to-date installation without a worker and prioritizes later unanswered requests', async () => {
  const page = await browser.newPage();
  const value = snapshot('a'), row = card(page,'A');
  let attempts = 0;
  try {
    await openManager(page, ({action}) => action === 'status' ? {data:value} :
      ++attempts === 1 ? current(value) : {error:'回执丢失'}, entries.slice(0,1));
    await page.locator('#check').click();
    await row.getByText('已是最新',{exact:true}).waitFor();
    await page.reload();
    await row.getByText('上次检查时已是最新',{exact:true}).waitFor();
    expect(await row.locator('details').count()).toBe(0);
    await page.locator('#check').click();
    await row.getByText('上次准备结果待核实',{exact:true}).waitFor();
    await page.reload();
    await row.getByText('上次准备结果待核实',{exact:true}).waitFor();
    expect(await row.innerText()).not.toContain('已是最新');
    expect(attempts).toBe(2);
  } finally { await page.close(); }
});

it('shows per-wheel bytes, transfer rate and percentage from an existing server check', async () => {
  const page = await browser.newPage({viewport:{width:390,height:844}});
  const value = snapshot('a');
  setOperation(value,'checking','a'.repeat(32));
  const message = 'nodejs-wheel-binaries · 35.7 KiB/s · 41.4 MiB / 57.8 MiB';
  Object.assign(value.operation, {phase:'dependency_download', message,
    progress:{current:43407360, total:60588256, unit:'bytes'}});
  try {
    await openManager(page, ({action}) => {
      expect(action).toBe('status');
      return {data:value};
    }, entries.slice(0,1));
    await page.getByText('检查并准备全部').click();
    await page.getByText(message + ' · 71%', {exact:true}).waitFor();
    expect(await page.locator('.card').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  } finally { await page.close(); }
});

it('retains a failed clone offline and retries just that installation and its aliases', async () => {
  const page = await browser.newPage();
  const a = snapshot('a'), c = snapshot('c');
  const calls: BatchCall[] = [];
  const error = 'git clone: command failed (exit 128); check host network, credentials and toolchain';
  let offline = false, attempts = 0;
  try {
    await openManager(page, call => {
      calls.push(call);
      const value = call.site === 'site-2' ? c : a;
      if (call.action === 'status') return offline && value === a ? {error:'入口暂不可达'} : {data:value};
      if (call.action === 'apply') { value.operation.state = 'succeeded'; return {data:value}; }
      if (value === a) attempts++;
      value.request_id = call.body.request_id!;
      setOperation(value, value === a && attempts === 1 ? 'checking' : 'ready',
        value === c ? 'c'.repeat(32) : attempts === 1 ? 'a'.repeat(32) : 'b'.repeat(32));
      return prepared(value);
    },entries.slice(0,3));
    await page.locator('#check').click();
    await expect.poll(() => page.locator('#apply').isEnabled()).toBe(true);
    setOperation(a,'failed','a'.repeat(32),error);
    await page.reload();
    const aliases = card(page,'A、Alias');
    await expect.poll(() => aliases.getByText(error,{exact:true}).count()).toBe(1);
    await page.locator('#apply').click();
    await expect.poll(() => card(page,'C').getByText('更新成功',{exact:true}).count()).toBe(1);
    expect(calls.filter(call => call.action === 'apply').map(call => call.site)).toEqual(['site-2']);

    offline = true;
    await page.reload();
    const first = card(page,'A');
    await expect.poll(() => first.getByText('入口暂不可达',{exact:true}).count()).toBe(1);
    expect(await first.innerText()).not.toContain(error);
    await first.getByText('操作记录',{exact:true}).click();
    expect(await first.innerText()).toContain(error);
    expect(await first.textContent()).toContain('上次记录');
    expect(await first.textContent()).toContain(error);
    expect(await first.textContent()).toContain('a'.repeat(32));
    offline = false;
    const before = calls.length;
    await first.getByRole('button',{name:'重新检查',exact:true}).click();
    await expect.poll(() => page.locator('#apply').isEnabled()).toBe(true);
    const writes = calls.slice(before).filter(call => call.action !== 'status');
    expect(writes.map(call => [call.site,call.action,call.body.previous_operation_id])).toEqual([['site-0','prepare','a'.repeat(32)]]);
    expect((await page.locator('#apply').textContent())).toContain('1 套安装');
  } finally { await page.close(); }
},15000);

it('observes current server operations independently of local confirmation and supports a first status-only read', async () => {
  const page = await browser.newPage();
  const a = snapshot('a'), c = snapshot('c');
  const old = 'a'.repeat(32), current = 'd'.repeat(32);
  setOperation(a,'checking',current);
  setOperation(c,'ready','e'.repeat(32));
  const calls: BatchCall[] = [];
  try {
    await openManager(page, call => {
      calls.push(call);
      if (call.action === 'prepare') return prepared(c);
      return {data:call.site === 'site-0' ? a : c};
    },[entries[0]!,entries[2]!]);
    await page.evaluate(({old,install}) => localStorage.setItem('batch',JSON.stringify({
      channel:'installed',records:{'site-0':{install,op:old,sent:true}},
    })),{old,install:a.installation_id});
    await page.clock.install();
    await page.reload();
    const row = card(page,'A');
    await expect.poll(() => row.getByText('正在准备',{exact:true}).count()).toBe(1);
    expect(await row.textContent()).toContain(current);
    expect(calls.map(call => call.site)).toEqual(['site-0']);
    setOperation(a,'failed',current,'external preparation failed');
    await page.clock.fastForward(6000);
    await expect.poll(() => row.getByText('external preparation failed',{exact:true}).count()).toBe(1);
    await card(page,'C').getByRole('button',{name:'查看状态',exact:true}).click();
    await expect.poll(() => card(page,'C').getByText('已有准备，检查后可确认').count()).toBe(1);
    expect(await page.locator('#apply').isDisabled()).toBe(true);
    setOperation(a,'ready',old);
    await page.reload();
    await expect.poll(() => row.getByText('服务端仍为已就绪，请重新检查后确认').count()).toBe(1);
    expect(await page.locator('#apply').isDisabled()).toBe(true);
    expect(calls.every(call => call.action === 'status')).toBe(true);
    await card(page,'C').getByRole('button',{name:'核对更新目标',exact:true}).click();
    await expect.poll(() => page.locator('#apply').isEnabled()).toBe(true);
    const writes = calls.filter(call => call.action !== 'status');
    expect(writes.map(call => [call.site,call.action,call.body.previous_operation_id])).toEqual([['site-2','prepare','e'.repeat(32)]]);
  } finally { await page.close(); }
},12000);

it('recovers an unanswered legacy request by ID on a status read, even after its polling window', async () => {
  const page = await browser.newPage();
  const value = snapshot('a'), request = 'c'.repeat(32);
  value.request_id = request;
  setOperation(value,'ready','d'.repeat(32));
  const actions: string[] = [];
  try {
    await openManager(page, call => { actions.push(call.action); return {data:value}; },entries.slice(0,1));
    await page.evaluate(({install,request}) => localStorage.setItem('batch',JSON.stringify({records:{
      'site-0':{install,op:'',request,until:1,sent:false},
    }})),{install:value.installation_id,request});
    await page.reload();
    await expect.poll(() => page.locator('#apply').isEnabled()).toBe(true);
    expect(await card(page,'A').textContent()).toContain('d'.repeat(32));
    expect(actions).toEqual(['status']);
  } finally { await page.close(); }
});

it('keeps a first check error across a cold opening before an installation ID is known', async () => {
  const page = await browser.newPage();
  const error = '首次读取安装状态失败';
  const value = snapshot('a');
  let reachable = false;
  try {
    await openManager(page, ({action}) => {
      expect(action).toBe('status');
      return reachable ? {data:value} : {error};
    },entries.slice(0,1));
    await page.locator('#check').click();
    await expect.poll(() => card(page,'A').getByRole('button',{name:'重新检查'}).count()).toBe(1);
    reachable = true;
    await page.reload();
    await expect.poll(() => card(page,'A').getByText(error,{exact:true}).count()).toBe(1);
    expect(await card(page,'A').getByRole('button',{name:'重新检查'}).count()).toBe(1);
    expect(await page.locator('#apply').isDisabled()).toBe(true);
  } finally { await page.close(); }
});

it('follows an admitted request when the agent reports a refusal but the journal matches', async () => {
  const page = await browser.newPage();
  const value = snapshot('a'), calls: string[] = [];
  try {
    await openManager(page, ({action,body}) => {
      calls.push(action);
      if (action === 'status') return {data:value};
      value.request_id = body.request_id!;
      setOperation(value,'ready','f'.repeat(32));
      return {error:'无法返回准备结果',rejected:true};
    },entries.slice(0,1));
    await page.locator('#check').click();
    await expect.poll(() => page.locator('#apply').isEnabled()).toBe(true);
    expect(calls).toEqual(['status','prepare','status']);
    expect(await card(page,'A').textContent()).toContain('f'.repeat(32));
    await page.reload();
    await expect.poll(() => page.locator('#apply').isEnabled()).toBe(true);
    expect(calls).toEqual(['status','prepare','status','status']);
  } finally { await page.close(); }
});

it.each([false,true])('retains a rejected discovery across reload and retry (legacy agent %s)', async legacy => {
  const page = await browser.newPage();
  const value = snapshot('a');
  const error = '查询 main: command failed';
  const calls: string[] = [];
  let recovered = false;
  const agent = {focusUpdateReply:'',focusUpdateAgent:(_id:string,_action:string,_body:object) => false};
  try {
    vi.stubGlobal('window',agent);
    vi.stubGlobal('fetch',async (path:string) => path === '/api/client/register' ? Response.json(registration())
      : Response.json({error:{code:'update_rejected',message:error}},{status:409}));
    vi.resetModules();
    await import('../src/focus/mobileUpdateAgent');
    await openManager(page, async ({action,body}) => {
      calls.push(action);
      if (action === 'status') return {data:value};
      if (recovered) {
        value.request_id = body.request_id!;
        setOperation(value,'ready','b'.repeat(32));
        return prepared(value);
      }
      if (legacy) return {error,rejected:false};
      agent.focusUpdateAgent('probe','prepare',body);
      await vi.waitFor(() => expect(agent.focusUpdateReply).not.toBe(''));
      return JSON.parse(agent.focusUpdateReply);
    },entries.slice(0,1));
    await page.locator('#check').click();
    await expect.poll(() => calls).toEqual(['status','prepare','status']);
    if (!legacy) expect(JSON.parse(agent.focusUpdateReply).rejected).toBe(true);
    await page.reload();
    const row = card(page,'A');
    await expect.poll(() => row.getByText(error,{exact:true}).count()).toBe(1);
    expect(calls.filter(action => action === 'prepare')).toHaveLength(1);
    expect(await row.textContent()).not.toContain('未找到上次操作');
    recovered = true;
    await row.getByRole('button',{name:'重新检查',exact:true}).click();
    await expect.poll(() => page.locator('#apply').isEnabled()).toBe(true);
    expect(calls.filter(action => action === 'prepare')).toHaveLength(2);
  } finally { vi.unstubAllGlobals(); await page.close(); }
},12000);

it('cancels one alias group while a third installation waits for a slot, without stopping the batch', async () => {
  const page = await browser.newPage({viewport:{width:360,height:720}});
  const values = new Map([...ids].map(id => [id,snapshot(id)]));
  const calls: BatchCall[] = [];
  const first = card(page,'A、Alias'), other = card(page,'C'), third = card(page,'Current');
  const a = values.get('a')!;
  try {
    await page.clock.install();
    await openManager(page, call => {
      calls.push(call);
      const id = ids[entries.findIndex(entry => entry.id === call.site)]!;
      const value = values.get(id)!;
      if (call.action === 'prepare') {
        setOperation(value,id === 'd' ? 'ready' : 'checking',id.repeat(32));
        value.request_id = call.body.request_id!;
        if (value === a) Object.assign(a.operation, {
          last_progress_at:Date.now()/1000-75, message:'Git · 1.0 MiB/s · 4.0 MiB',
          progress:{current:4194304,total:null,unit:'bytes'},
        });
        return {...prepared(value),supports_cancel:true};
      }
      if (call.action === 'cancel') setOperation(value,'cancelling',value.operation.operation_id);
      return {data:value,supports_cancel:true};
    },entries.slice(0,4));
    await page.locator('#check').click();
    await other.getByRole('button',{name:'取消准备'}).waitFor();
    expect(await page.locator('#check').isDisabled()).toBe(true);
    expect(await first.innerText()).toContain('1.0 MiB/s · 4.0 MiB');
    expect(await first.innerText()).not.toContain('%');
    expect(await first.innerText()).toContain('最近进展');
    expect(await first.innerText()).toContain('过去 1 分钟');
    await first.getByRole('button',{name:'取消准备'}).click();
    await first.getByText('正在取消',{exact:true}).waitFor();
    expect(await first.getByRole('button',{name:'取消准备'}).count()).toBe(0);
    expect(calls.filter(call => call.action === 'cancel')).toMatchObject([{
      site:'site-0',action:'cancel',body:{installation_id:a.installation_id,operation_id:'a'.repeat(32),state:'checking'},
    }]);
    setOperation(a,'cancelled',a.operation.operation_id);
    await page.clock.fastForward(4000);
    await third.getByText('已就绪',{exact:true}).waitFor();
    expect(await first.getByRole('button',{name:'重新检查'}).isEnabled()).toBe(true);
    expect(await other.getByRole('button',{name:'取消准备'}).isEnabled()).toBe(true);
    expect(calls.filter(c => c.action === 'prepare').map(c => c.site)).toEqual(['site-0','site-2','site-3']);
    expect(await first.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  } finally { await page.close(); }
},15000);

it('reconciles a lost cancellation once, allows an explicit retry and only observes on resume', async () => {
  const page = await browser.newPage(), value = snapshot('a');
  const calls: BatchCall[] = [];
  setOperation(value,'checking','d'.repeat(32));
  try {
    await openManager(page, call => {
      calls.push(call);
      if (call.action === 'cancel') {
        if (call.body.state === 'checking') {
          setOperation(value,'cancelling','d'.repeat(32),'停止请求超时');
          return {error:'回执丢失'};
        }
        setOperation(value,'cancelling','d'.repeat(32));
      }
      return {data:value,supports_cancel:true};
    },entries.slice(0,1));
    await page.getByText('查看状态').click();
    await page.getByText('取消准备',{exact:true}).click();
    await page.getByText('停止请求超时').waitFor();
    expect(calls.map(c => c.action)).toEqual(['status','cancel','status']);
    await page.reload();
    await page.getByText('重试取消',{exact:true}).click();
    await expect.poll(() => page.getByText('重试取消').count()).toBe(0);
    await page.evaluate(() => (window as any).focusBatchActive(false));
    setOperation(value,'cancelled','d'.repeat(32));
    await page.evaluate(() => (window as any).focusBatchActive(true));
    await page.getByText('已取消',{exact:true}).waitFor();
    expect(calls.filter(c => c.action !== 'status').map(c => [c.action,c.body.state]))
      .toEqual([['cancel','checking'],['cancel','cancelling']]);
    expect(await page.getByText('重新检查').isEnabled()).toBe(true);
  } finally { await page.close(); }
},15000);

it('requires explicit discard for ready and offers the instance settings for a legacy agent', async () => {
  const page = await browser.newPage({viewport:{width:360,height:720}});
  const a = snapshot('a'), c = snapshot('c');
  const writes: BatchCall[] = [];
  setOperation(a,'ready','b'.repeat(32));
  setOperation(c,'checking','c'.repeat(32));
  try {
    await openManager(page, call => {
      if (call.action !== 'status') writes.push(call);
      if (call.site === 'site-2') return {data:c};
      if (call.action === 'cancel') setOperation(a,'cancelled','b'.repeat(32));
      return {data:a,supports_cancel:true};
    },[entries[0]!,entries[2]!]);
    const first = card(page,'A'), second = card(page,'C');
    await first.getByText('查看状态').click();
    await second.getByText('查看状态').click();
    await second.getByText(/设置 → 服务端更新/).waitFor();
    expect(await second.getByText('取消准备').count()).toBe(0);
    expect(await second.getByRole('button',{name:'打开实例'}).isEnabled()).toBe(true);
    await first.getByText('放弃已准备的更新').click();
    const dialog = page.getByRole('dialog',{name:'放弃已准备的更新？'});
    expect(await dialog.innerText()).toContain('A · main · 2222222222');
    await dialog.getByText('保留').click();
    expect(writes).toEqual([]);
    await first.getByText('放弃已准备的更新').click();
    await dialog.getByText('确认放弃').click();
    await first.getByText('已取消',{exact:true}).waitFor();
    expect(writes).toMatchObject([{site:'site-0',action:'cancel',
      body:{installation_id:a.installation_id,operation_id:'b'.repeat(32),state:'ready'}}]);
    setOperation(a,'applying','b'.repeat(32));
    await first.getByText('查看状态').click();
    await first.getByText('正在更新',{exact:true}).waitFor();
    expect(await first.getByRole('button',{name:/取消|放弃/}).count()).toBe(0);
  } finally { await page.close(); }
},15000);
