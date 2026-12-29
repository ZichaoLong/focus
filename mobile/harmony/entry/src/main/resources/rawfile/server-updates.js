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
  const expanded = new Set();
  const labels = {idle:'待检查', checking:'正在准备', ready:'已就绪', applying:'正在更新', succeeded:'更新成功',
    failed:'更新失败', unknown:'结果待核实', cancelling:'正在取消', cancelled:'已取消'};
  let generation = 0, foreground = true, busy = false, request = null, timer = 0, backoff = 0;
  const cancelling = new Set(), skipPreparation = new Set();
  const locked = () => busy || cancelling.size > 0;
  let connection = Promise.resolve();
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const live = n => foreground && n === generation;
  const token = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2,'0')).join('');
  const persist = (records = saved) => {
    if (host('save', JSON.stringify({records, channel:$('channel').value})) !== 'ok') throw Error('无法保存操作记录');
  };
  function rpc(row, action, body = {}) {
    // Both hosts admit one short-lived site document. A cancellation can
    // take the next turn even while the batch is waiting for a worker slot.
    const n = generation;
    const result = connection.then(() => new Promise((resolve, reject) => {
      if (!live(n)) { reject(Error('管理页面已暂停')); return; }
      const id = token();
      request = {id, resolve, reject};
      if (host('request', JSON.stringify({id, site:row.site.id, action, body})) !== 'ok') {
        request = null; reject(Error('无法连接此实例'));
      }
    }));
    connection = result.catch(() => {});
    return result;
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
  function selectedTarget({installed}) {
    const channel = $('channel').value;
    if (channel !== 'installed' || !installed) return channel;
    return installedChannel(installed);
  }
  function installedChannel(installed) {
    return installed.channel === 'local' ? 'main' : installed.channel;
  }
  function unchangedOperation(failure,op) {
    return failure && failure.previous === op.operation_id && (!failure.previousState || failure.previousState === op.state);
  }
  // A status read never checks the upstream branch. Only an explicit check
  // can establish this observation, scoped by record(row) to one installation.
  function checkedBuild(data, receipt) {
    const installed = data.installed, op = data.operation;
    if (!installed || receipt.pending || activeStates.includes(op.state) || op.state === 'unknown'
        || installedChannel(installed) !== selectedTarget(data)) return;
    if (data.outcome === 'current') {
      return {channel:installed.channel, revision:installed.source_revision, version:installed.version,
        build:installed.build_id, op:op.operation_id, state:op.state};
    }
    const last = receipt.checked;
    if (!data.outcome && last && last.channel === installed.channel && last.revision === installed.source_revision
        && last.version === installed.version && last.build === installed.build_id
        && last.op === op.operation_id && last.state === op.state) return last;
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
    const box = node('input'); box.type = 'checkbox'; box.checked = checked; box.disabled = locked();
    box.setAttribute('aria-label',label + ' ' + names);
    box.onchange = () => { onChange(box.checked); render(); };
    const control = node('label'); control.append(box,label);
    return control;
  }
  function action(label, onClick, duringBatch = false) {
    const button = node('button',label,'link');
    button.disabled = !duringBatch && locked(); button.onclick = onClick;
    return button;
  }
  function renderRecord(card, group, row) {
    const receipt = row.install ? record(row) : saved[row.site.id];
    const last = receipt?.failure, pending = receipt?.pending;
    const op = row.fresh ? row.op : undefined;
    const details = node('details','','history');
    const operationId = (label,id) => details.append(node('div',label),node('code',id));
    if (op?.operation_id) {
      if (row.current || row.status === 'rejected' || row.status === 'unconfirmed') {
        const target = targetLabel(op.target,op.resolved_commit || op.requested_commit);
        details.append(node('div','上次操作 · ' + labels[op.state] + ' · ' + target));
        if (op.error || op.state === 'failed') details.append(node('div',op.error || op.message));
      }
      operationId('操作 ID',op.operation_id);
    }
    if (last && (!last.op || last.op !== op?.operation_id) && row.status !== 'rejected') {
      details.append(node('div',[row.fresh ? '上次失败' : '上次记录',last.target].filter(Boolean).join(' · ')));
      if (last.message !== row.note) details.append(node('div',last.message));
      if (last.op) operationId('上次失败的操作 ID',last.op);
    }
    const previous = receipt?.op || pending?.previous || last?.previous;
    if (previous && previous !== op?.operation_id && previous !== last?.op)
      operationId(receipt?.sent ? '上次已确认的操作 ID' : '上次操作 ID',previous);
    if (details.childElementCount) {
      const key = row.install || row.site.id;
      details.prepend(node('summary','操作记录'));
      details.open = expanded.has(key);
      details.ontoggle = () => {
        if (!details.isConnected) return;
        if (details.open) expanded.add(key); else expanded.delete(key);
      };
      card.append(details);
    }
    if (pending && row.status !== 'unconfirmed' && (!busy || pending.error)) {
      card.append(node('div',pending.rejected ? '准备请求被拒绝，正在核对记录' : '上次准备结果待核实','warning'));
      if (pending.error && pending.error !== row.note) card.append(node('small',pending.error));
    }

    const actions = node('div','','actions');
    const active = activeStates.includes(op?.state);
    const retryCancel = op?.state === 'cancelling' && op.error;
    const ready = op?.state === 'ready' && (row.status === 'ready' || row.current);
    const stop = op?.state === 'checking' || retryCancel || ready;
    if (row.cancelError) card.append(node('small',row.cancelError,'warning'));
    if (cancelling.has(row.install)) {
      card.append(node('small','正在提交取消请求…'));
    } else if (stop && op.operation_id) {
      if (row.supportsCancel) {
        const label = ready ? '放弃已准备的更新' : retryCancel ? '重试取消' : '取消准备';
        const button = action(label, () => requestCancel(group,row,op), !ready);
        button.classList.add('danger');
        actions.append(button);
      } else {
        card.append(node('small','请打开实例，在「设置 → 服务端更新」中取消或放弃准备。'));
      }
    }
    if (!row.blocked && !row.current && !active && op?.state !== 'unknown') {
      const retry = op?.state === 'failed' || op?.state === 'cancelled' || pending || (last && (!op || op.state === 'idle' || unchangedOperation(last,op)))
        || (!row.fresh && row.open) || (op?.state === 'ready' && receipt?.sent && receipt.op === op.operation_id);
      if (retry || (op?.state === 'ready' && !eligible(row))) {
        const expected = row.install || receipt?.install;
        actions.append(action(retry ? '重新检查' : '核对更新目标', () => start(n => check(n,new Set(group),expected))));
      }
    }
    if (!active) actions.append(action('查看状态', () => start(n => read(row,n))));
    if (row.open || (stop && !row.supportsCancel)) actions.append(action('打开实例',() => host('open',row.site.id), true));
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
      card.append(header,node('div',row.note,'status ' + (row.status || '')));
      const installed = row.installed;
      if (installed) card.append(node('div','已装 ' + installedChannel(installed) +
        ' · ' + installed.version + ' · ' + installed.source_revision.slice(0,10), 'muted'));
      if (row.fresh && installed === null) card.append(node('div','已装构建未知','muted'));
      if (row.to) card.append(node('div','目标 ' + row.to,'muted'));
      if (row.detail) card.append(node('small',row.detail));
      if (row.fresh && row.op.state === 'checking' && row.op.last_progress_at) {
        const progressTime = row.op.last_progress_at * 1000;
        card.append(node('small','最近进展 ' + new Date(progressTime).toLocaleTimeString(),'muted'));
        if (Date.now() - progressTime >= 60000)
          card.append(node('small','过去 1 分钟没有收到新进度，可继续等待或取消准备。','warning'));
      }
      renderRecord(card,group,row);
      list.append(card);
    }
    $('apply').textContent = ready ? '确认更新已就绪的 ' + ready + ' 套安装' : '确认更新已就绪的安装';
    $('apply').disabled = !ready || locked();
    $('check-selected').textContent = checked ? '检查并准备所选（' + checked + '）' : '检查并准备所选';
    $('check-selected').disabled = locked() || !checked;
    $('check').disabled = locked() || !rows.length; $('channel').disabled = locked();
  }
  function targetLabel(channel, revision, version) {
    return [channel, version, revision.slice(0,10)].filter(Boolean).join(' · ');
  }
  function observe(group, data) {
    if (!data || !/^[a-f0-9]{32}$/.test(data.installation_id) || !Object.hasOwn(labels,data.operation?.state))
      throw Error('无法核验此安装的状态');
    const op = data.operation;
    for (const row of group) {
      if (row.install !== data.installation_id || row.op?.operation_id !== op.operation_id || row.op?.state !== op.state)
        row.cancelError = '';
      row.install = data.installation_id; row.installed = data.installed; row.op = op;
      row.supportsCancel = data.supportsCancel;
    }
    remember(group, receipt => {
      const pending = receipt.pending;
      if (pending && data.request_id === pending.id && op.operation_id) {
        receipt = {...receipt, op:op.operation_id, sent:false, version:undefined, pending:undefined};
      } else if (pending?.rejected) {
        receipt = {...receipt, pending:undefined,
          failure:{previous:pending.previous,previousState:pending.previousState,target:pending.target,message:pending.error}};
      }
      const checked = checkedBuild(data,receipt);
      if (checked !== receipt.checked) receipt = {...receipt, checked};
      // An earlier success can still be the last operation after discovery fails.
      if (receipt.failure && ((op.state === 'succeeded' && !unchangedOperation(receipt.failure,op))
          || (data.outcome === 'prepared' && receipt.failure.previous === op.operation_id))) {
        if (receipt.op && receipt.op === receipt.failure.op && receipt.op !== op.operation_id)
          receipt = {...receipt, op:'', sent:false, version:undefined};
        receipt = {...receipt, failure:undefined};
      }
      // A status read can still report the old failed worker after a newer discovery was refused.
      if (op.state === 'failed' && receipt.failure?.op !== op.operation_id && !unchangedOperation(receipt.failure,op)) {
        receipt = {...receipt, failure:{op:op.operation_id, target:targetLabel(op.target,op.resolved_commit || op.requested_commit),
          message:op.error || op.message || labels.failed}};
      }
      // A record without a local operation ID only asks to observe this installation on return.
      return op.operation_id || receipt.pending || receipt.failure || receipt.op || receipt.checked ? receipt : undefined;
    });
    for (const row of group) {
      const receipt = record(row), own = op.operation_id && receipt?.op === op.operation_id;
      row.fresh = true; row.blocked = false; row.current = !!receipt?.checked;
      row.to = targetLabel(op.target,op.resolved_commit || op.requested_commit,own ? receipt.version : '');
      row.note = labels[op.state];
      row.status = op.state;
      row.detail = op.error || (activeStates.includes(op.state) || op.state === 'failed' || op.state === 'unknown' ? op.message : '');
      if (!op.error && op.state === 'cancelling') row.detail = '正在等待准备进程退出并清理临时文件';
      if (!op.error && op.state === 'checking') {
        if (op.phase === 'source_revision') row.detail = '正在核对 main 提交';
        if (op.phase === 'source_clone' && op.progress) row.note = '正在下载 main 源码';
        if (op.phase === 'source_checkout') row.detail = '正在检出 main 源码';
      }
      row.open = op.state === 'failed' || op.state === 'unknown';
      if (op.progress?.total) row.detail += ' · ' + Math.floor(100 * op.progress.current / op.progress.total) + '%';
      if (row.current) {
        row.note = data.outcome === 'current' ? '已是最新' : '上次检查时已是最新';
        row.status = 'current'; row.to = ''; row.detail = ''; row.open = false;
      } else if (receipt?.pending && !activeStates.includes(op.state) && op.state !== 'unknown') {
        row.note = '上次准备结果待核实'; row.status = 'unconfirmed';
        row.to = receipt.pending.target; row.detail = receipt.pending.error;
      } else if (receipt?.failure && !activeStates.includes(op.state) && op.state !== 'unknown'
          && (unchangedOperation(receipt.failure,op) || (op.state === 'idle' && !receipt.failure.op))) {
        row.note = '检查失败'; row.status = 'rejected'; row.to = receipt.failure.target; row.detail = receipt.failure.message;
      } else if (op.state === 'succeeded' && row.installed && op.target === installedChannel(row.installed)
          && op.resolved_commit === row.installed.source_revision) {
        row.to = '';
      } else if (op.state === 'ready' && !own) row.note = '已有准备，检查后可确认';
      else if (op.state === 'ready' && receipt.sent) { row.note = '服务端仍为已就绪，请重新检查后确认'; row.status = 'unknown'; row.open = true; }
    }
  }
  function failure(row, e) {
    row.to = ''; row.current = false; row.status = 'failed';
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
    backoff = 0; skipPreparation.clear();
    for (const row of scope) {
      if (!live(n)) return;
      row.install = ''; row.to = ''; row.detail = ''; row.fresh = false; row.current = false;
      row.note = '正在读取安装记录'; row.status = 'checking'; render();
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
      if (activeStates.includes(row.op.state) || row.op.state === 'unknown' || skipPreparation.has(row.install)) continue;
      while (preparing.length >= 2) {
        await sleep(3500);
        if (!live(n)) return;
        for (const pending of preparing) {
          await read(pending,n);
          if (!live(n)) return;
        }
        preparing = preparing.filter(r => r.fresh && ['checking','cancelling'].includes(r.op.state));
      }
      const proposed = token(), previous = row.op.operation_id, install = row.install;
      const pending = {id:proposed, previous, previousState:row.op.state, target:selectedTarget(row), until:Date.now()+120000};
      try {
        expanded.delete(install);
        remember(group, receipt => ({...receipt, op:receipt.sent ? receipt.op : '', checked:undefined, pending}));
        row.current = false; row.to = ''; row.detail = '';
        row.note = '正在查询目标版本'; row.status = 'checking'; render();
        const data = await rpc(row,'prepare',{installation_id:install, target:$('channel').value,
          previous_operation_id:previous, request_id:proposed});
        if (!live(n)) return;
        if (data.installation_id !== install) throw Error('安装已更换，请重新检查');
        if (data.outcome === 'current') {
          if (!data.installed || installedChannel(data.installed) !== data.target
              || data.target !== selectedTarget(data) || data.installed.source_revision !== data.revision)
            throw Error('已装版本与检查目标不一致');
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
  function requestCancel(group, row, op) {
    const install = row.install;
    const submit = () => {
      if (!row.fresh || row.install !== install || row.op.operation_id !== op.operation_id || row.op.state !== op.state) {
        $('message').textContent = '准备记录已更换，请核对后再操作'; return;
      }
      if (!foreground || cancelling.has(install)) return;
      const n = generation;
      cancelling.add(install); skipPreparation.add(install); clearTimeout(timer);
      for (const item of group) item.cancelError = '';
      render();
      cancel(row,install,op,n).catch(e => { if (live(n)) $('message').textContent = String(e.message || e); })
        .finally(() => { if (live(n)) { cancelling.delete(install); render(); schedule(); } });
    };
    if (op.state !== 'ready') { submit(); return; }
    $('discard-target').textContent = group.map(item => item.site.name).join('、') + ' · ' +
      targetLabel(op.target,op.resolved_commit);
    $('confirm-discard').onclick = () => { $('discard').close(); submit(); };
    $('discard').showModal();
  }
  async function cancel(row, install, op, n) {
    const aliases = () => rows.filter(item => item.install === install);
    try {
      const data = await rpc(row,'cancel',{installation_id:install,operation_id:op.operation_id,state:op.state});
      if (!live(n)) return;
      if (data.installation_id !== install || data.operation.operation_id !== op.operation_id)
        throw Error('安装或准备记录已更换');
      observe(aliases(),data);
    } catch (e) {
      // Lost acknowledgement: read the journal only, never replay the write.
      if (!live(n)) return;
      for (const item of aliases()) item.cancelError = '未确认取消结果 · ' + e.message;
      await read(row,n);
    }
  }
  async function apply(n, choices) {
    for (const {group, row, install, op} of choices) {
      if (!live(n)) return;
      try {
        // Persist the exact user confirmation before dispatch. Resume only observes.
        remember(group, receipt => ({...receipt, op, sent:true})); row.note = '正在提交更新'; row.status = 'applying'; render();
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
    if (foreground && !locked() && groups().some(group => watch(representative(group))))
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
    if (locked() || !foreground) return;
    clearTimeout(timer); const n = ++generation; busy = true; $('message').textContent = ''; render();
    fn(n).catch(e => { if (live(n)) $('message').textContent = String(e.message || e); })
      .finally(() => { if (live(n)) { busy = false; render(); schedule(); } });
  }
  window.focusBatchResult = (id, reply) => {
    if (!request || request.id !== id) return;
    const pending = request; request = null;
    if (reply.error || !reply.data) pending.reject(Object.assign(Error(reply.error || '无法读取回复'), {needsEntry:reply.needs_entry === true, rejected:reply.rejected === true}));
    else pending.resolve({...reply.data,supportsCancel:reply.supports_cancel === true});
  };
  window.focusBatchActive = active => {
    if (foreground === active) return;
    foreground = active; generation++; clearTimeout(timer); busy = false;
    cancelling.clear(); $('discard').close();
    if (request) { request.reject(Error('已暂停')); request = null; }
    if (active) {
      for (const row of rows) if (saved[row.site.id]) { row.fresh = false; row.blocked = false; }
      start(refresh);
    }
  };
  $('channel').onchange = () => {
    for (const row of rows) { row.fresh = false; row.current = false; row.to = ''; row.detail = ''; row.note = '请检查所选渠道'; row.status = ''; }
    persist(); clearTimeout(timer); render();
  };
  $('back').onclick = () => host('back');
  $('keep').onclick = () => $('discard').close();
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
