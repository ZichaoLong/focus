// Privileged only inside the offline, app-owned management page.
(() => {
  'use strict';
  const host = (name, value = '') => prompt('focus-updates/' + name, value);
  const config = JSON.parse(host('init'));
  const $ = id => document.getElementById(id);
  const rows = config.sites.map(site => ({site, note: '待检查', fresh: false, checkSelected: false, applySelected: true}));
  let saved = config.records || {};
  for (const item of Object.values(saved)) {
    // Earlier versions kept an unanswered preparation at the top level.
    if (item.request && !item.op) item.pending = {id:item.request, until:item.until};
    delete item.request;
    delete item.until;
  }
  $('channel').value = ['main', 'stable'].includes(config.channel) ? config.channel : 'installed';
  const activeStates = ['checking', 'cancelling', 'applying'];
  const labels = {idle:'待检查', checking:'正在准备', ready:'已就绪', applying:'正在更新', succeeded:'更新成功',
    failed:'更新失败', unknown:'结果待核实', cancelling:'正在取消', cancelled:'已取消'};
  let generation = 0, foreground = true, busy = false, request = null, timer = 0, backoff = 0;
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const live = n => foreground && n === generation;
  const token = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2,'0')).join('');
  const persist = (records = saved) => {
    if (host('save', JSON.stringify({records, channel:$('channel').value})) !== 'ok') throw Error('无法保存操作记录');
  };
  function rpc(row, action, body = {}) {
    return new Promise((resolve, reject) => {
      if (!foreground || request) { reject(Error('管理页面已暂停')); return; }
      const id = token();
      request = {id, resolve, reject};
      if (host('request', JSON.stringify({id, site:row.site.id, action, body})) !== 'ok') {
        request = null; reject(Error('无法连接此实例'));
      }
    });
  }
  function groups() {
    const result = new Map();
    for (const row of rows) {
      const key = row.install || row.site.id;
      if (!result.has(key)) result.set(key, []);
      result.get(key).push(row);
    }
    return [...result.values()];
  }
  function record(row) {
    const item = saved[row.site.id];
    return row.install && item?.install === row.install ? item : undefined;
  }
  function remember(group, update) {
    const records = {...saved};
    let changed = false;
    for (const row of group) {
      const id = row.site.id;
      // A failed first read belongs to the entry until its installation can be identified.
      const previous = records[id];
      const next = update(record(row) || {install:row.install || '', op:'', sent:false,
        failure:previous?.install ? undefined : previous?.failure});
      if (next === records[id]) continue;
      if (next) records[id] = next; else delete records[id];
      changed = true;
    }
    if (changed) { persist(records); saved = records; }
  }
  function representative(group) {
    return group.find(row => row.fresh && row.op.operation_id && record(row)?.op === row.op.operation_id)
      || group.find(row => row.fresh) || group[0];
  }
  function selectedTarget(row) {
    const channel = $('channel').value;
    if (channel !== 'installed' || !row.installed) return channel;
    return row.installed.channel === 'stable' ? 'stable' : 'main';
  }
  function eligible(row) {
    const receipt = record(row);
    return row.fresh && !row.current && row.op?.target === selectedTarget(row) && row.op?.state === 'ready'
      && receipt?.op === row.op.operation_id && !receipt.sent && !receipt.pending;
  }
  function node(tag, text, cls) {
    const el = document.createElement(tag);
    if (text) el.textContent = text;
    if (cls) el.className = cls;
    return el;
  }
  const selectedForCheck = group => group.some(row => row.checkSelected);
  const selectedForApply = group => group.every(row => row.applySelected);
  function checkbox(label, names, checked, onChange) {
    const box = node('input'); box.type = 'checkbox'; box.checked = checked; box.disabled = busy;
    box.setAttribute('aria-label',label + ' ' + names);
    box.onchange = () => { onChange(box.checked); render(); };
    const control = node('label'); control.append(box,label);
    return control;
  }
  function action(label, onClick) {
    const button = node('button',label,'link');
    button.disabled = busy; button.onclick = onClick;
    return button;
  }
  function operationId(card, label, id) {
    const details = node('details');
    details.append(node('summary',label,'muted'),node('code',id)); card.append(details);
  }
  function renderRecord(card, group, row) {
    const receipt = row.install ? record(row) : saved[row.site.id];
    const last = receipt?.failure, pending = receipt?.pending;
    const op = row.fresh ? row.op : undefined;
    if (last && (row.current || op?.state !== 'failed' || last.op !== op.operation_id)) {
      card.append(node('div',[row.fresh ? '上次失败' : '上次记录',last.target].filter(Boolean).join(' · '),'muted'));
      if (last.message !== row.note && last.message !== row.detail) card.append(node('small',last.message));
      if (last.op && last.op !== op?.operation_id) operationId(card,'上次失败的操作 ID',last.op);
    }
    if (pending && (!busy || pending.error)) {
      card.append(node('div',pending.rejected ? '准备请求被拒绝，正在核对记录' : '上次准备结果待核实','muted'));
      if (pending.error && pending.error !== row.note) card.append(node('small',pending.error));
    }
    if (op?.operation_id) operationId(card,'操作 ID',op.operation_id);
    const previous = receipt?.op || pending?.previous || last?.previous;
    if (previous && previous !== op?.operation_id && previous !== last?.op)
      operationId(card,receipt?.sent ? '上次已确认的操作 ID' : '上次操作 ID',previous);

    const actions = node('div','','actions');
    const active = activeStates.includes(op?.state);
    if (!row.blocked && !row.current && !active && op?.state !== 'unknown') {
      const retry = op?.state === 'failed' || pending || (last && (!op || op.state === 'idle' || last.previous === op.operation_id))
        || (!row.fresh && row.open) || (op?.state === 'ready' && receipt?.sent && receipt.op === op.operation_id);
      if (retry || (op?.state === 'ready' && !eligible(row))) {
        const expected = row.install || receipt?.install;
        actions.append(action(retry ? '重新检查' : '核对更新目标', () => start(n => check(n,new Set(group),expected))));
      }
    }
    if (!active) actions.append(action('查看状态', () => start(n => read(row,n))));
    if (row.open) actions.append(action('打开实例',() => host('open',row.site.id)));
    if (actions.childElementCount) card.append(actions);
  }
  function render() {
    const list = $('list'); list.replaceChildren();
    let checked = 0, ready = 0;
    for (const group of groups()) {
      const row = representative(group);
      const card = node('section', '', 'card'), header = node('header');
      const names = group.map(r => r.site.name).join('、');
      const checkSelected = selectedForCheck(group);
      header.append(node('h2',names), checkbox('检查',names,checkSelected, value => {
        for (const item of group) item.checkSelected = value;
      }));
      if (checkSelected) checked++;
      if (eligible(row)) {
        const applySelected = selectedForApply(group);
        header.append(checkbox('更新',names,applySelected, value => {
          for (const item of group) item.applySelected = value;
        }));
        if (applySelected) ready++;
      }
      card.append(header);
      const installed = row.installed;
      if (installed) card.append(node('div','已装 ' + (installed.channel === 'local' ? 'main' : installed.channel) +
        ' · ' + installed.version + ' · ' + installed.source_revision.slice(0,10), 'muted'));
      if (row.fresh && installed === null) card.append(node('div','已装构建未知','muted'));
      if (row.to) card.append(node('div','目标 ' + row.to,'muted'));
      card.append(node('div',row.note,'status'));
      if (row.detail) card.append(node('small',row.detail));
      renderRecord(card,group,row);
      list.append(card);
    }
    $('apply').textContent = ready ? '确认更新已就绪的 ' + ready + ' 套安装' : '确认更新已就绪的安装';
    $('apply').disabled = !ready || busy;
    $('check-selected').textContent = checked ? '检查并准备所选（' + checked + '）' : '检查并准备所选';
    $('check-selected').disabled = busy || !checked;
    $('check').disabled = busy || !rows.length; $('channel').disabled = busy;
  }
  function targetLabel(channel, revision, version) {
    return [channel, version, revision.slice(0,10)].filter(Boolean).join(' · ');
  }
  function observe(group, data) {
    if (!data || !/^[a-f0-9]{32}$/.test(data.installation_id) || !Object.hasOwn(labels,data.operation?.state))
      throw Error('无法核验此安装的状态');
    const op = data.operation;
    for (const row of group) {
      row.install = data.installation_id; row.installed = data.installed; row.op = op;
    }
    remember(group, receipt => {
      const pending = receipt.pending;
      if (pending && data.request_id === pending.id && op.operation_id) {
        receipt = {...receipt, op:op.operation_id, sent:false, version:undefined, pending:undefined};
      } else if (pending?.rejected) {
        const previous = activeStates.includes(op.state) ? undefined : op.operation_id;
        receipt = {...receipt, pending:undefined,
          failure:{previous,target:pending.target,message:pending.error}};
      }
      // A status read can still report the old failed worker after a newer discovery was refused.
      if (op.state === 'failed' && receipt.failure?.op !== op.operation_id && receipt.failure?.previous !== op.operation_id) {
        receipt = {...receipt, failure:{op:op.operation_id, target:targetLabel(op.target,op.resolved_commit || op.requested_commit),
          message:op.error || op.message || labels.failed}};
      }
      // A record without a local operation ID only asks to observe this installation on return.
      return op.operation_id || receipt.pending || receipt.failure || receipt.op ? receipt : undefined;
    });
    for (const row of group) {
      const receipt = record(row), own = op.operation_id && receipt?.op === op.operation_id;
      row.fresh = true; row.blocked = false; row.current = data.outcome === 'current';
      row.to = targetLabel(op.target,op.resolved_commit || op.requested_commit,own ? receipt.version : '');
      row.note = labels[op.state];
      row.detail = op.error || (activeStates.includes(op.state) || op.state === 'failed' || op.state === 'unknown' ? op.message : '');
      row.open = op.state === 'failed' || op.state === 'unknown';
      if (op.progress?.total) row.detail += ' · ' + Math.floor(100 * op.progress.current / op.progress.total) + '%';
      if (row.current) {
        row.note = '已是最新'; row.to = targetLabel(data.target,data.revision,data.version); row.detail = '';
      } else if (op.state === 'ready' && !own) row.note = '已有准备，检查后可确认';
      else if (op.state === 'ready' && receipt.sent) { row.note = '服务端仍为已就绪，请重新检查后确认'; row.open = true; }
      else if (op.state === 'idle' && (receipt?.failure || receipt?.pending)) row.note = '服务端尚无更新操作';
    }
  }
  function failure(row, e) {
    row.to = ''; row.current = false;
    row.fresh = false; row.open = true; row.blocked = e.needsEntry === true; row.note = String(e.message || e).slice(0,300);
    row.detail = saved[row.site.id]?.sent ? (row.blocked ? '请在实例设置中核对上次操作 ID' : '等待服务恢复后核对操作记录') : '';
  }
  async function read(row, n, checking = false) {
    try {
      const data = await rpc(row,'status');
      if (live(n)) {
        observe(rows.filter(alias => alias === row || alias.install === data.installation_id),data);
      }
    }
    catch (e) {
      if (live(n)) {
        failure(row,e);
        if (checking && !saved[row.site.id]?.install)
          remember([row], receipt => ({...receipt, failure:{target:$('channel').selectedOptions[0].text, message:row.note}}));
      }
    }
    if (live(n)) render();
  }
  async function check(n, scope, expectedInstall) {
    backoff = 0;
    for (const row of scope) {
      if (!live(n)) return;
      row.install = ''; row.to = ''; row.detail = ''; row.fresh = false; row.note = '正在读取安装记录'; render();
      await read(row,n,true);
    }
    // Limit builds launched by this click. The server workers outlive their HTTP requests.
    let preparing = [];
    for (const group of groups()) {
      if (!live(n)) return;
      // A retry can discover a known installation through a previously offline alias.
      const row = group.find(item => scope.has(item) && item.fresh);
      if (!row) continue;
      if (expectedInstall && row.install !== expectedInstall) {
        row.detail = '入口已更换安装，请核对后重新选择要检查的安装'; render(); continue;
      }
      if (activeStates.includes(row.op.state) || row.op.state === 'unknown') continue;
      while (preparing.length >= 2) {
        await sleep(3500);
        if (!live(n)) return;
        for (const pending of preparing) {
          await read(pending,n);
          if (!live(n)) return;
        }
        preparing = preparing.filter(r => r.fresh && r.op.state === 'checking');
      }
      const proposed = token(), previous = row.op.operation_id, install = row.install;
      const pending = {id:proposed, previous, target:selectedTarget(row), until:Date.now()+120000};
      try {
        remember(group, receipt => ({...receipt, op:receipt.sent ? receipt.op : '', pending}));
        row.note = '正在查询目标版本'; render();
        const data = await rpc(row,'prepare',{installation_id:install, target:$('channel').value,
          previous_operation_id:previous, request_id:proposed});
        if (!live(n)) return;
        if (data.installation_id !== install) throw Error('安装已更换，请重新检查');
        if (data.outcome === 'current') {
          remember(group, receipt => ({...receipt, pending:undefined}));
        } else {
          const op = data.operation;
          if ((data.request_id !== proposed && !(op.state === 'ready' && op.operation_id === previous)) ||
              op.target !== data.target || (op.resolved_commit || op.requested_commit) !== data.revision)
            throw Error('准备记录与查询目标不一致');
          remember(group, receipt => ({...receipt, op:op.operation_id, version:data.version, sent:false, pending:undefined}));
        }
        observe(group,data);
        if (row.op.state === 'checking') preparing.push(row);
      } catch (e) {
        if (!live(n)) return;
        for (const item of group) failure(item,e);
        if (record(row)?.pending?.id === proposed) {
          remember(group, receipt => ({...receipt, pending:{...pending, error:row.note, rejected:e.rejected === true}}));
          if (!row.blocked) await read(row,n);
        }
      }
      if (live(n)) render();
    }
  }
  async function apply(n, choices) {
    for (const {group, row, install, op} of choices) {
      if (!live(n)) return;
      try {
        // Persist the exact user confirmation before dispatch. Resume only observes.
        remember(group, receipt => ({...receipt, op, sent:true})); row.note = '正在提交更新'; render();
        const data = await rpc(row,'apply',{installation_id:install,operation_id:op});
        if (!live(n)) return;
        if (data.installation_id !== install || data.operation.operation_id !== op) throw Error('操作记录已更换');
        observe(group,data);
      } catch (e) { if (live(n)) for (const item of group) failure(item,e); }
      let missed = 0;
      while (live(n) && (!row.fresh || (row.install === install && row.op.operation_id === op && row.op.state === 'applying')) && missed < 2) {
        render(); await sleep(3500);
        if (!live(n)) return;
        await read(row,n); missed = row.fresh ? 0 : missed + 1;
      }
    }
  }
  function watch(row) {
    const r = record(row) || saved[row.site.id];
    return !row.blocked && r && (!row.fresh || Date.now() < r.pending?.until || activeStates.includes(row.op.state));
  }
  function schedule() {
    clearTimeout(timer);
    if (foreground && !busy && groups().some(group => watch(representative(group))))
      timer = setTimeout(() => start(refresh), Math.min(60000, 5000 * 2 ** backoff));
  }
  async function refresh(n) {
    for (const group of groups()) {
      if (!live(n)) return;
      const row = representative(group);
      if (watch(row)) await read(row,n);
    }
    backoff = rows.some(row => watch(row) && !row.fresh) ? Math.min(backoff + 1,4) : 0;
  }
  function start(fn) {
    if (busy || !foreground) return;
    clearTimeout(timer); const n = ++generation; busy = true; $('message').textContent = ''; render();
    fn(n).catch(e => { if (live(n)) $('message').textContent = String(e.message || e); })
      .finally(() => { if (live(n)) { busy = false; render(); schedule(); } });
  }
  window.focusBatchResult = (id, reply) => {
    if (!request || request.id !== id) return;
    const pending = request; request = null;
    if (reply.error || !reply.data) pending.reject(Object.assign(Error(reply.error || '无法读取回复'), {needsEntry:reply.needs_entry === true, rejected:reply.rejected === true}));
    else pending.resolve(reply.data);
  };
  window.focusBatchActive = active => {
    if (foreground === active) return;
    foreground = active; generation++; clearTimeout(timer); busy = false;
    if (request) { request.reject(Error('已暂停')); request = null; }
    if (active) {
      for (const row of rows) if (saved[row.site.id]) { row.fresh = false; row.blocked = false; }
      start(refresh);
    }
  };
  $('channel').onchange = () => {
    for (const row of rows) { row.fresh = false; row.current = false; row.to = ''; row.detail = ''; row.note = '请检查所选渠道'; }
    persist(); clearTimeout(timer); render();
  };
  $('back').onclick = () => host('back');
  $('check').onclick = () => start(n => check(n,new Set(rows)));
  $('check-selected').onclick = () => {
    const scope = new Set(groups().filter(selectedForCheck).flat());
    if (scope.size) start(n => check(n,scope));
  };
  $('apply').onclick = () => {
    const choices = groups().map(group => ({group, row:representative(group)})).filter(({group,row}) => eligible(row) && selectedForApply(group))
      .map(({group,row}) => ({group,row,install:row.install,op:row.op.operation_id}));
    if (choices.length) start(n => apply(n,choices));
  };
  render(); if (rows.some(row => saved[row.site.id])) start(refresh);
})();
