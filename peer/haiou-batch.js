/* Employee-initiated per-order operations; inbound values are placeholders only.
 * No automatic pack, payment, dispatch, or modification of a customer forecast. */
(() => {
  'use strict';
  const P = window.Portal, el = P.el, LIMIT = 100;
  const BASE = '/api/peer/staff/orders/';
  const selected = new Set(), uncertain = new Map(), locked = new Map(), rowControls = new Set(), headerControls = new Set();
  const inboundUncertain = new Map();
  const unknownStages = new Set(['create_unknown', 'pack_unknown', 'binding_pending']);
  let panel = null, options = {}, visible = new Map(), context = '', currentContext = '', running = false;
  let results = [], message = '', stopRequested = false, stopReason = '', action = '', observer = null;

  const idOf = order => String(order?.id ?? '');
  const contextKey = value => JSON.stringify({companyId:String(value?.companyId ?? ''), search:String(value?.search ?? ''),
    status:String(value?.status ?? ''), stage:String(value?.stage ?? 'all'), view:String(value?.view ?? 'orders')});
  const hasXY = (order, workflow) => Boolean(workflow?.xyNo || order?.haiouBinding || order?.haiou?.sourceOrderNo);
  const knownUnknown = error => /unknown|binding_pending/.test(String(error?.code || ''));
  const authError = error => error?.status === 401 || error?.status === 403;
  const label = state => ({waiting:'待处理', reading:'读取状态', refreshing:'核对入库状态', submitting:'正在提交',
    succeeded:'已完成', skipped:'已跳过', failed:'未完成', unknown:'结果待核实'})[state] || state;
  const notice = text => {message = text; renderPanel();};

  function syncChecks() {
    for (const node of rowControls) {
      if (!node.isConnected) {rowControls.delete(node); continue;}
      node.checked = selected.has(node.dataset.haiouBatchOrder);
      node.disabled = running || !visible.has(node.dataset.haiouBatchOrder);
    }
    const count = Array.from(visible.keys()).filter(id => selected.has(id)).length;
    for (const node of headerControls) {
      if (!node.isConnected) {headerControls.delete(node); continue;}
      node.checked = visible.size > 0 && count === visible.size;
      node.indeterminate = count > 0 && count < visible.size;
      node.disabled = running || visible.size === 0;
    }
  }

  function lockControls() {
    if (!running) return;
    for (const node of document.querySelectorAll('#staff-workspace input,#staff-workspace select,#staff-workspace textarea,#staff-workspace button,#staff-order-dialog input,#staff-order-dialog select,#staff-order-dialog textarea,#staff-order-dialog button')) {
      if (panel?.contains(node) || locked.has(node)) continue;
      locked.set(node, node.disabled);
      node.disabled = true;
    }
  }

  function releaseControls() {
    observer?.disconnect(); observer = null;
    for (const [node, disabled] of locked) if (node.isConnected) node.disabled = disabled;
    locked.clear();
  }

  function renderPanel() {
    if (!panel) return;
    const done = results.filter(row => ['succeeded','skipped','failed','unknown'].includes(row.state)).length;
    const count = state => results.filter(row => row.state === state).length;
    const create = el('button', {type:'button', class:'button primary', disabled:running || !selected.size,
      onclick:() => run('create')}, '批量创建海鸥预录单');
    const inbound = el('button', {type:'button', class:'button primary', disabled:running || !selected.size,
      onclick:() => run('inbound')}, '批量入库');
    const pack = el('button', {type:'button', class:'button primary', disabled:running || !selected.size,
      onclick:() => run('pack')}, '批量集包生成 XY');
    const clear = el('button', {type:'button', class:'text-button', disabled:running || !selected.size,
      onclick:() => {selected.clear(); syncChecks(); renderPanel();}}, '清空选择');
    const controls = el('div', {class:'haiou-batch-actions'},
      el('strong', {'data-haiou-batch-count':true}, '已选 ' + selected.size + ' / ' + LIMIT + ' 票'), create, inbound, pack, clear);
    if (running) controls.append(el('button', {type:'button', class:'button secondary', disabled:stopRequested,
      onclick:requestStop}, stopRequested ? '本票完成后停止' : '停止后续订单'));
    const anyParcel = Array.from(visible.values()).some(order => P.isParcel?.(order));
    const parcels = parcelOrders(), idle = !running && parcels.length > 0;
    const parcelControls = anyParcel ? el('div', {class:'haiou-batch-actions parcel-batch-actions'},
      el('strong', {}, '包裹预报：已选 ' + parcels.length + ' 票'),
      el('button', {type:'button', class:'button primary', disabled:!idle, onclick:confirmParcelForecast}, '预报到海鸥'),
      el('button', {type:'button', class:'button primary', disabled:!idle, onclick:openInStorage}, '入库…'),
      el('button', {type:'button', class:'button primary', disabled:!idle, onclick:() => openPack().catch(error => notice(error.message))}, '集包…'),
      el('button', {type:'button', class:'button secondary', disabled:!idle, onclick:() => runParcel('refresh', parcels, () => ({orderIds:parcels.map(idOf)}))}, '刷新海鸥状态')) : null;
    panel.replaceChildren(controls, parcelControls,
      el('p', {class:'small muted'}, '仅处理当前可见范围内勾选的预报，每票独立提交；不会合并多票。批量入库每箱固定 1 kg、1 × 1 × 1 cm、货位 1，仅为占位，绝不是实测；原始预报保留，不自动集包。集包须另外点击，全部箱件已入库才提交。'),
      anyParcel ? el('p', {class:'small muted'}, '包裹预报（OMS 手动预报 / Excel 批量预报，按快递单号）走海鸥后台接口，员工逐步点：先「预报到海鸥」（海鸥里新增了这票包裹才是真正预报），到货后「入库」填实重和货位，再勾选同一海鸥ID、同运输线路、同收件地址的几票「集包」生成海鸥订单。每一步结果都回写到这票预报；结果不明时请「刷新海鸥状态」，系统不会自动重发。') : null,
      el('p', {class:'message', role:'status', 'aria-live':'polite', hidden:!message}, message));
    if (results.length && action.startsWith('parcel-')) {
      panel.append(el('p', {class:'small haiou-batch-progress', role:'status', 'aria-live':'polite'},
        (running ? '处理中 ' : '本次结果 ') + results.length + ' 票 · 完成 ' + count('succeeded') + ' · 跳过 ' + count('skipped') + ' · 未完成 ' + count('failed') + ' · 待核对 ' + count('unknown')),
      P.table(['客户订单号 / 公司','快递单号','操作','结果','说明'], results.map(row => el('tr', {},
        el('td', {}, el('strong', {}, row.reference), el('div', {class:'small muted'}, row.companyName)), el('td', {}, row.expressNum || '—'),
        el('td', {}, PARCEL_LABEL[action.slice(7)] || action), el('td', {}, el('span', {class:'haiou-batch-state is-' + row.state}, label(row.state))),
        el('td', {}, row.reason || '—')))));
    } else if (results.length) {
      panel.append(el('p', {class:'small haiou-batch-progress', role:'status', 'aria-live':'polite'},
        (running ? '处理中 ' : '本批结果 ') + done + ' / ' + results.length + ' 票 · 完成 ' + count('succeeded') +
        ' · 跳过 ' + count('skipped') + ' · 未完成 ' + count('failed') + ' · 待核实 ' + count('unknown')),
      P.table(['客户参考号 / 公司','操作','YL / XY','结果', ...(action === 'inbound' ? ['箱件结果'] : []), '说明'], results.map(row => el('tr', {},
        el('td', {}, el('strong', {}, row.reference), el('div', {class:'small muted'}, row.companyName)),
        el('td', {}, action === 'pack' ? '集包 XY' : action === 'inbound' ? '占位入库' : '创建 YL'),
        el('td', {}, row.preRecordNo || '—', row.xyNo ? el('div', {}, row.xyNo) : null),
        el('td', {}, el('span', {class:'haiou-batch-state is-' + row.state}, label(row.state))),
        ...(action === 'inbound' ? [el('td', {}, row.boxes ? '成功 ' + row.boxes.succeeded + ' / 跳过 ' + row.boxes.skipped + ' / 待核实 ' + row.boxes.pending + ' / 未完成 ' + row.boxes.failed + ' 箱' : '—',
          ...(row.boxDetails || []).map(piece => el('div', {class:'small muted'}, piece.reference + '：' + piece.message)))] : []),
        el('td', {}, row.reason || '—')))));
    }
    syncChecks();
    lockControls();
  }

  function updateVisible(orders, value = {}) {
    const nextContext = contextKey(value);
    currentContext = nextContext;
    visible = new Map((value.stage && value.stage !== 'all' ? [] : orders || []).filter(order => idOf(order)).map(order => [idOf(order), order]));
    if (!running) {
      if (nextContext !== context) selected.clear();
      context = nextContext;
      for (const id of selected) if (!visible.has(id)) selected.delete(id);
    } else if (nextContext !== context) {
      stopRequested = true; stopReason = '筛选或工作区已变化，本票完成后停止；请重新勾选。';
    }
    syncChecks(); renderPanel();
  }

  function rowCheckbox(order) {
    const id = idOf(order);
    const input = el('input', {type:'checkbox', checked:selected.has(id), disabled:running || !visible.has(id),
      'data-haiou-batch-order':id, 'aria-label':'选择预报 ' + String(order.reference || id),
      onchange:event => {
        if (running || !visible.has(id)) {event.currentTarget.checked = selected.has(id); return;}
        if (event.currentTarget.checked && selected.size >= LIMIT && !selected.has(id)) {
          event.currentTarget.checked = false; notice('每批最多选择 100 票，请分批操作。'); return;
        }
        if (event.currentTarget.checked) selected.add(id); else selected.delete(id);
        syncChecks(); renderPanel();
      }});
    rowControls.add(input);
    return input;
  }

  function headerCheckbox() {
    const input = el('input', {type:'checkbox', disabled:running || !visible.size,
      'aria-label':'选择当前可见预报（最多100票）', onchange:event => {
        if (running) return;
        if (event.currentTarget.checked) {
          selected.clear();
          for (const id of Array.from(visible.keys()).slice(0,LIMIT)) selected.add(id);
          if (visible.size > LIMIT) message = '当前可见超过 100 票，已选择前 100 票；也可逐票调整。';
        } else selected.clear();
        syncChecks(); renderPanel();
      }});
    const count = Array.from(visible.keys()).filter(id => selected.has(id)).length;
    input.checked = visible.size > 0 && count === visible.size;
    input.indeterminate = count > 0 && count < visible.size;
    headerControls.add(input);
    return input;
  }

  function requestStop() {
    if (!running) return;
    stopRequested = true; stopReason = '已停止后续订单；未开始的订单未提交。';
    renderPanel();
  }

  function applyRead(data, expected) {
    const order = data?.order, workflow = data?.workflow;
    if (!order || idOf(order) !== expected.id || String(order.companyId ?? '') !== expected.companyId || String(order.reference ?? '') !== expected.reference ||
        !Number.isSafeInteger(order.version) || order.version < 1 || !workflow || typeof workflow !== 'object' || Array.isArray(workflow)) {
      throw new Error('本票身份、版本或处理状态不完整，请打开详情核对。');
    }
    try {options.onOrder?.(order, workflow);} catch (_) {message = '本票状态已读取，但列表未能更新；本批结束后请刷新工作区。';}
    return {order, workflow};
  }

  function skipReason(order, workflow, kind) {
    if (order.sourceMode !== 'haiou') return '历史人工模式不适用，请在本票详情处理。';
    if (order.status === 'cancelled') return '预报已取消。';
    if (hasXY(order, workflow)) return '本票已有 XY 或已绑定，未重复提交。';
    if (unknownStages.has(workflow.stage)) return workflow.reason || '上次提交结果待核实，请在本票详情刷新核查，未重复提交。';
    // A recovered YL proves the earlier create completed; it never authorizes
    // another create, but may enable a later, separately clicked pack action.
    if (uncertain.get(idOf(order)) === 'create' && workflow.preRecordNo) uncertain.delete(idOf(order));
    if (uncertain.has(idOf(order))) return '本页记录到上次提交结果不明，请在本票详情刷新核实；本批不重复提交。';
    if (workflow.mode === 'unconfigured') return workflow.reason || '接口、公司、仓库或线路配置尚未就绪。';
    if (kind === 'create' && workflow.preRecordNo) return '已创建预录单，未重复创建。';
    if (kind === 'create' && workflow.canCreate !== true) return workflow.reason || '本票当前不允许创建预录单。';
    if (kind !== 'create' && !workflow.preRecordNo) return '尚未创建预录单，未执行' + (kind === 'inbound' ? '入库。' : '集包。');
    if (kind !== 'create' && (!['awaiting_inbound','ready_to_pack','pack_rejected'].includes(workflow.stage) || workflow.canRefresh !== true)) return workflow.reason || '本票当前不允许刷新并' + (kind === 'inbound' ? '入库' : '集包') + '，请打开详情核查。';
    return '';
  }

  function allInbound(workflow) {
    const packages = workflow.packages, refs = workflow.boxRefs, count = workflow.packageCount;
    return Number.isSafeInteger(count) && count > 0 && Array.isArray(refs) && refs.length === count &&
      new Set(refs).size === count && Array.isArray(packages) && packages.length === count &&
      packages.every(piece => piece && typeof piece === 'object') &&
      new Set(packages.map(piece => String(piece.id ?? ''))).size === count &&
      packages.every(piece => piece && String(piece.id ?? '') && refs.includes(piece.reference) &&
        piece.inbound === true && Number(piece.status) === 2) && new Set(packages.map(piece => piece.reference)).size === count;
  }

  const boxCounts = total => ({total, submitted:0, succeeded:0, skipped:0, pending:0, failed:0});

  function inboundIdentity(order, workflow, previous) {
    const count = order.totalPieces, packages = workflow.packages;
    const refs = Number.isSafeInteger(count) && count > 0 && count <= 500
      ? Array.from({length:count}, (_, index) => count === 1 ? String(order.reference) : String(order.reference) + '-' + (index + 1)) : [];
    if (!refs.length || (previous && previous.size !== count) || workflow.packageCount !== count || !Array.isArray(workflow.boxRefs) || workflow.boxRefs.length !== count ||
        new Set(workflow.boxRefs).size !== count || !workflow.boxRefs.every(reference => refs.includes(reference)) ||
        !Array.isArray(packages) || packages.length !== count) throw new Error('本票完整分箱数量或参考号不一致，未提交入库。');
    const identities = new Map(), identifiers = new Set();
    for (const piece of packages) {
      const id = String(piece?.id ?? '');
      if (!piece || !/^[1-9][0-9]{0,39}$/.test(id) || identifiers.has(id) || !refs.includes(piece.reference) || identities.has(piece.reference) ||
          !['1','2'].includes(String(piece.status)) || (Number(piece.status) === 2) !== (piece.inbound === true) ||
          (previous && previous.get(piece.reference) !== id)) throw new Error('本票包裹身份或入库状态不完整、发生变化，未提交入库。');
      identifiers.add(id); identities.set(piece.reference, id);
    }
    return identities;
  }

  function inboundPlan(order, workflow, previous) {
    const identities = inboundIdentity(order, workflow, previous);
    const counts = boxCounts(workflow.packageCount), details = [], inputs = [];
    const quarantined = inboundUncertain.get(idOf(order)) || new Map();
    for (const [id, reference] of quarantined) if (identities.get(reference) !== id) throw new Error('待核实包裹的身份发生变化，禁止再次提交，请打开详情核查。');
    for (const piece of workflow.packages) {
      const id = String(piece.id), attempt = piece.inboundAttempt?.state;
      let text;
      if (piece.inbound === true && Number(piece.status) === 2) {
        quarantined.delete(id); counts.skipped++; text = '已入库，未重复提交';
      } else if (['pending','unknown','succeeded'].includes(attempt) || quarantined.has(id)) {
        counts.pending++; quarantined.set(id, piece.reference); text = '已有提交记录，等待刷新核实，未重复提交';
      } else if (workflow.canInbound === true && piece.canInbound === true && Number(piece.status) === 1 && (!attempt || attempt === 'rejected')) {
        inputs.push({id, weight:1, length:1, width:1, height:1, location:'1'}); text = '待提交占位入库';
      } else {
        counts.skipped++; text = '当前未允许占位入库，请在详情核对配置或本箱状态';
      }
      details.push({id, reference:piece.reference, message:text});
    }
    if (quarantined.size) inboundUncertain.set(idOf(order), quarantined); else inboundUncertain.delete(idOf(order));
    counts.submitted = inputs.length;
    return {counts, details, inputs};
  }

  function quarantineInbound(orderId, inputs, details) {
    const quarantined = inboundUncertain.get(orderId) || new Map();
    for (const piece of inputs) quarantined.set(piece.id, details.find(detail => detail.id === piece.id)?.reference || '');
    inboundUncertain.set(orderId, quarantined);
  }

  function inboundReceipt(data, row, inputs) {
    const items = data?.inbound?.items, expected = new Map(inputs.map(piece => [piece.id, row.boxDetails.find(detail => detail.id === piece.id)?.reference]));
    const seen = new Set();
    if (!Array.isArray(items) || items.length !== inputs.length) throw new Error('入库逐箱回执不完整，请刷新核实，禁止重复提交。');
    for (const item of items) {
      const id = String(item?.id ?? '');
      if (!item || !expected.has(id) || seen.has(id) || item.reference !== expected.get(id) || typeof item.ok !== 'boolean' || typeof item.skipped !== 'boolean' ||
          !['succeeded','already_inbound','pending','unknown','rejected','blocked'].includes(item.state)) throw new Error('入库逐箱回执身份或结果不完整，请刷新核实，禁止重复提交。');
      seen.add(id);
    }
    const quarantined = inboundUncertain.get(row.id) || new Map();
    for (const item of items) {
      const id = String(item.id), detail = row.boxDetails.find(piece => piece.id === id);
      if (['pending','unknown'].includes(item.state) || (item.state === 'succeeded' && !item.ok)) {
        row.boxes.pending++; quarantined.set(id, item.reference); detail.message = item.error || '入库结果待核实，未自动重试';
      } else if (['succeeded','already_inbound'].includes(item.state) && item.ok) {
        if (item.skipped) row.boxes.skipped++; else row.boxes.succeeded++;
        quarantined.delete(id); detail.message = item.skipped ? '已入库或已有完成记录，未重复提交' : '占位入库成功（非实测）';
      } else {
        row.boxes.failed++; detail.message = item.error || '本箱入库未完成，可核对后再单独提交';
      }
    }
    if (quarantined.size) inboundUncertain.set(row.id, quarantined); else inboundUncertain.delete(row.id);
    row.state = row.boxes.pending ? 'unknown' : row.boxes.failed ? 'failed' : row.boxes.succeeded ? 'succeeded' : 'skipped';
    row.reason = '本次仅提交入库占位，不作为实测，不改原始预报，不自动集包。' + (row.boxes.failed ? '有箱件被拒绝，可核对后再次点击，仅补未完成且允许提交的箱。' : '');
  }

  async function run(kind) {
    if (!['create','inbound','pack'].includes(kind) || running || options.isBusy?.()) return;
    const queue = Array.from(selected).filter(id => visible.has(id)).slice(0,LIMIT).map(id => {
      const order = visible.get(id);
      return {id, reference:String(order.reference ?? ''), companyId:String(order.companyId ?? ''), companyName:String(order.companyName ?? '')};
    });
    if (!queue.length) {notice('请先在当前可见列表中勾选预报。'); return;}
    action = kind; running = true; P.staffBatchBusy = true; stopRequested = false; stopReason = ''; context = currentContext;
    const initialUrl = location.href;
    results = queue.map(item => ({...item, state:'waiting', reason:'', preRecordNo:'', xyNo:''}));
    message = '正在逐票' + (kind === 'pack' ? '刷新入库状态并集包' : kind === 'inbound' ? '刷新并提交占位入库' : '创建预录单') + '，请保持当前工作区。';
    lockControls();
    if (typeof MutationObserver === 'function') {
      observer = new MutationObserver(lockControls);
      for (const id of ['staff-workspace','staff-order-dialog']) {const node = P.$(id); if (node) observer.observe(node,{childList:true,subtree:true});}
    }
    renderPanel();
    const canContinue = () => !stopRequested && context === currentContext && initialUrl === location.href;
    try {
      for (const row of results) {
        if (!canContinue()) {row.state = 'skipped'; row.reason = stopReason || '工作区已变化，后续订单未提交。'; renderPanel(); continue;}
        if (P.isParcel?.(visible.get(row.id))) {row.state = 'skipped'; row.reason = '包裹预报请用「包裹预报」一组按钮（预报到海鸥 / 入库 / 集包）处理。'; renderPanel(); continue;}
        let posted = false, inboundInputs = [];
        try {
          row.state = 'reading'; renderPanel();
          let {order, workflow} = applyRead(await P.api(BASE + encodeURIComponent(row.id) + '/haiou-workflow'), row);
          row.preRecordNo = workflow.preRecordNo || ''; row.xyNo = workflow.xyNo || '';
          if (kind === 'inbound') {row.boxes = boxCounts(Number.isSafeInteger(order.totalPieces) ? order.totalPieces : 0); row.boxes.skipped = row.boxes.total;}
          let reason = skipReason(order, workflow, kind);
          if (reason) {row.state = 'skipped'; row.reason = reason; renderPanel(); continue;}
          if (kind === 'pack' || kind === 'inbound') {
            const initialIdentity = kind === 'inbound' ? inboundIdentity(order, workflow) : null;
            if (!canContinue()) {row.state = 'skipped'; row.reason = stopReason || '操作已停止，未提交集包。'; renderPanel(); continue;}
            row.state = 'refreshing'; renderPanel();
            ({order, workflow} = applyRead(await P.api(BASE + encodeURIComponent(row.id) + '/haiou-workflow/refresh', {method:'POST',body:{version:order.version}}), row));
            row.preRecordNo = workflow.preRecordNo || ''; row.xyNo = workflow.xyNo || '';
            reason = skipReason(order, workflow, kind);
            if (!reason && kind === 'pack' && (workflow.canPack !== true || !allInbound(workflow))) reason = workflow.reason || '本票尚未全部入库或包裹资料不完整，未提交集包。';
            if (reason) {row.state = 'skipped'; row.reason = reason; renderPanel(); continue;}
            if (kind === 'inbound') {
              const plan = inboundPlan(order, workflow, initialIdentity);
              inboundInputs = plan.inputs; row.boxes = plan.counts; row.boxDetails = plan.details;
              if (!inboundInputs.length) {
                row.state = row.boxes.pending ? 'unknown' : 'skipped';
                row.reason = row.boxes.pending ? '已有箱件提交记录待核实，本次没有重复提交；请在本票详情刷新。' : workflow.reason || '全部箱件已入库，或本环境/本箱尚未允许入库；本次没有提交。';
                renderPanel(); continue;
              }
            }
          }
          if (!canContinue()) {
            row.state = 'skipped'; row.reason = stopReason || '操作已停止，本票未提交。';
            if (kind === 'inbound') {
              row.boxes.skipped += inboundInputs.length;
              row.boxes.submitted = 0;
              for (const piece of row.boxDetails) if (inboundInputs.some(input => input.id === piece.id)) piece.message = '已停止，本箱未提交';
            }
            renderPanel(); continue;
          }
          row.state = 'submitting'; renderPanel(); posted = true;
          const endpoint = kind === 'pack' ? '/haiou-pack' : kind === 'inbound' ? '/haiou-inbound' : '/haiou-prerecord';
          const response = await P.api(BASE + encodeURIComponent(row.id) + endpoint, {method:'POST',body:{version:order.version, ...(kind === 'inbound' ? {packages:inboundInputs} : {})}});
          ({order, workflow} = applyRead(response, row));
          row.preRecordNo = workflow.preRecordNo || ''; row.xyNo = workflow.xyNo || '';
          if (kind === 'inbound') {
            inboundReceipt(response, row, inboundInputs);
            if (row.state === 'succeeded') selected.delete(row.id);
          } else if (unknownStages.has(workflow.stage) || (kind === 'create' ? !workflow.preRecordNo : !workflow.xyNo || !order.haiouBinding || workflow.stage !== 'bound')) {
            uncertain.set(row.id, kind); row.state = 'unknown'; row.reason = workflow.reason || '已提交，但结果尚未完整确认；请打开本票刷新核查，未自动重试。';
          } else {
            row.state = 'succeeded'; row.reason = kind === 'pack' ? 'XY 已生成并关联本票。' : '预录单已创建；仍须完成本票入库后才能集包。';
            selected.delete(row.id); uncertain.delete(row.id);
          }
        } catch (error) {
          const definite = [400,401,403,404,409,422].includes(error.status) || error.code === 'haiou_write_rejected';
          const unknown = posted && (knownUnknown(error) || !definite);
          row.state = unknown ? 'unknown' : 'failed';
          row.reason = (error.message || '本票处理未完成。') + (unknown ? ' 已停止本票重试，请打开详情刷新核实。' : posted ? ' 本票未自动重试。' : ' 未执行本票' + (kind === 'inbound' ? '入库。' : '建单或集包。'));
          if (kind === 'inbound' && posted) {
            if (unknown) {quarantineInbound(row.id, inboundInputs, row.boxDetails); row.boxes.pending += inboundInputs.length;}
            else row.boxes.failed += inboundInputs.length;
            for (const piece of row.boxDetails) if (inboundInputs.some(input => input.id === piece.id)) piece.message = unknown ? '入库结果待核实，未自动重试' : '本次提交未完成，未自动重试';
          } else if (unknown) uncertain.set(row.id, kind);
          if (authError(error)) {stopRequested = true; stopReason = '登录、权限或安全校验失效，后续订单未提交；请重新登录或刷新后核对。';}
        }
        renderPanel();
      }
      message = stopReason || '本批已结束。结果待核实的订单请逐票刷新核查；系统未自动重试任何提交。';
    } finally {
      running = false; P.staffBatchBusy = false; releaseControls();
      for (const id of selected) if (!visible.has(id)) selected.delete(id);
      context = currentContext; renderPanel();
      try {await options.onComplete?.();} catch (_) {notice('本批已结束，列表刷新失败；请手动刷新工作区。');}
    }
    return results.map(row => ({...row}));
  }

  // ---------------------------------------------------------------- v15.2.5：包裹预报（formVersion 2）一组
  // 一次请求处理勾选的几票（后端逐票先按快递单号预读海鸥、先记账再外呼、读回定阶段；结果不明只能「刷新海鸥状态」，不自动重发）
  const PARCEL_LABEL = {forecast:'预报到海鸥', 'in-storage':'入库', pack:'集包', refresh:'刷新海鸥状态'};
  let parcelDialog = null;
  function parcelOrders() {return Array.from(selected).filter(id => visible.has(id) && P.isParcel?.(visible.get(id)) && visible.get(id).status !== 'cancelled').map(id => visible.get(id));}
  function dialogShell() {
    if (!parcelDialog) {
      parcelDialog = el('dialog', {class:'small-dialog parcel-batch-dialog', 'aria-labelledby':'parcel-batch-dialog-title'},
        el('div', {class:'dialog-heading'}, el('h2', {id:'parcel-batch-dialog-title', 'data-dialog-title':true}),
          el('button', {type:'button', class:'icon-button', 'aria-label':'关闭', onclick:() => parcelDialog.close()}, '×')),
        el('div', {'data-dialog-body':true}));
      document.body.append(parcelDialog);
    }
    return parcelDialog;
  }
  async function runParcel(kind, orders, body) {
    if (running || options.isBusy?.() || !PARCEL_LABEL[kind]) return null;
    if (!orders.length) {notice('请先勾选包裹预报（快递单号那一类）。'); return null;}
    action = 'parcel-' + kind; running = true; P.staffBatchBusy = true; stopRequested = false; stopReason = ''; context = currentContext;
    results = orders.map(order => ({id:idOf(order), reference:String(order.reference ?? ''), companyId:String(order.companyId ?? ''),
      companyName:String(order.companyName ?? ''), expressNum:String(order.expressNum ?? ''), state:'submitting', reason:''}));
    message = '正在' + PARCEL_LABEL[kind] + '（共 ' + orders.length + ' 票），请保持当前工作区。';
    lockControls(); renderPanel();
    let data = null;
    try {
      data = await P.api('/api/peer/staff/haiou-parcels/' + kind, {method:'POST', body:body()});
      const byId = new Map((data.results || []).map(row => [String(row.orderId), row]));
      for (const row of results) {
        const found = byId.get(row.id);
        row.state = found?.state || 'unknown'; row.reason = found?.message || '没有收到这票的结果，请「刷新海鸥状态」核对。';
        if (row.state === 'succeeded') selected.delete(row.id);
      }
      const numbers = (data.haiouOrders || []).map(item => item.orderNo).filter(Boolean);
      message = PARCEL_LABEL[kind] + '已结束' + (numbers.length ? '：海鸥订单 ' + numbers.join('、') : '') + '。结果待核对的请点「刷新海鸥状态」，系统不会自动重发。';
    } catch (error) {
      const unknown = kind !== 'refresh' && (error.code === 'haiou_unknown' || !error.status || error.status === 500);
      for (const row of results) {row.state = unknown ? 'unknown' : 'failed'; row.reason = error.message || PARCEL_LABEL[kind] + '未完成。';}
      message = authError(error) ? '登录、权限或安全校验失效；请重新登录或刷新后核对。'
        : (error.message || PARCEL_LABEL[kind] + '未完成。') + (unknown ? ' 请先「刷新海鸥状态」核对，系统不会自动重发。' : '');
    } finally {
      running = false; P.staffBatchBusy = false; releaseControls();
      for (const id of selected) if (!visible.has(id)) selected.delete(id);
      context = currentContext; renderPanel();
      try {await options.onComplete?.();} catch (_) {notice('已结束，列表刷新失败；请手动刷新工作区。');}
    }
    return data;
  }
  function confirmParcelForecast() {
    const orders = parcelOrders().filter(order => order.haiouParcel?.canForecast !== false);
    if (!orders.length) {notice('勾选的包裹预报都已预报到海鸥；结果待核对的请点「刷新海鸥状态」。'); return;}
    if (!confirm('把勾选的 ' + orders.length + ' 票包裹预报到海鸥？预报后这几票锁定，同行不能再修改或取消。')) return;
    return runParcel('forecast', orders, () => ({orderIds:orders.map(idOf)}));
  }
  function openInStorage() {
    const all = parcelOrders(), orders = all.filter(order => order.haiouParcel?.canInStorage);
    if (!orders.length) {notice('勾选的包裹预报里没有「已预报到海鸥」、等待入库的。'); return;}
    const dialog = dialogShell(), error = el('div', {class:'message', role:'alert', hidden:true});
    const rows = orders.map(order => ({order,
      weight:el('input', {type:'number', min:'0.001', step:'any', value:order.weight ?? '', 'aria-label':String(order.reference || '') + ' 入库实重 kg'}),
      location:el('input', {type:'text', maxlength:50, value:order.location || '', 'aria-label':String(order.reference || '') + ' 货位'})}));
    const submit = el('button', {type:'button', class:'button primary', onclick:() => {
      const items = [];
      for (const row of rows) {
        const weight = Number(row.weight.value), location = row.location.value.trim();
        if (!row.weight.value.trim() || !(weight > 0)) {P.message(error, '「' + row.order.reference + '」请填写大于 0 的入库实重。', true); row.weight.focus(); return;}
        if (!location) {P.message(error, '「' + row.order.reference + '」请填写货位。', true); row.location.focus(); return;}
        items.push({orderId:idOf(row.order), weight, location});
      }
      dialog.close();
      runParcel('in-storage', orders, () => ({items}));
    }}, '入库到海鸥（' + orders.length + ' 票）');
    P.openDialog(dialog, '入库到海鸥', el('div', {},
      el('p', {class:'small muted'}, '实重默认取预报重量、货位默认取预报货位，请按到货实际修改；长宽高取打包箱明细第一行。' + (all.length > orders.length ? '另有 ' + (all.length - orders.length) + ' 票不是「已预报到海鸥」，本次不入库。' : '')),
      P.table(['客户订单号 / 公司','快递单号','海鸥ID','入库实重 kg','货位'], rows.map(row => el('tr', {},
        el('td', {}, el('strong', {}, row.order.reference), el('div', {class:'small muted'}, row.order.companyName || '')), el('td', {}, row.order.expressNum || '—'),
        el('td', {}, row.order.haiouCustomerId || '—'), el('td', {}, row.weight), el('td', {}, row.location)))),
      error, el('div', {class:'form-actions'}, submit, el('button', {type:'button', class:'button secondary', onclick:() => dialog.close()}, '取消'))));
    rows[0]?.weight.focus();
  }
  async function openPack() {
    const all = parcelOrders(), orders = all.filter(order => order.haiouParcel?.canPack);
    if (!orders.length) {notice('勾选的包裹预报里没有「海鸥已入库」、可以集包的。'); return;}
    const uids = new Set(orders.map(order => String(order.haiouCustomerId || '')));
    if (uids.size !== 1) {notice('勾选的几票海鸥ID不同，不能一起集包；请只勾选同一海鸥ID的几票。'); return;}
    const lines = new Set(orders.map(order => Number(order.expressLineId) || 0).filter(Boolean));
    const addresses = new Set(orders.map(order => Number(order.haiouAddressId) || 0).filter(Boolean));
    if (lines.size > 1) {notice('勾选的几票运输线路不同，不能一起集包。'); return;}
    if (addresses.size > 1) {notice('勾选的几票收件地址不同，不能一起集包。'); return;}
    const uid = [...uids][0];
    let declaredLine = [...lines][0] || 0, declaredAddress = [...addresses][0] || 0;
    const [lineData, addressData] = await Promise.all([P.api('/api/peer/staff/haiou/lines'), P.api('/api/peer/staff/haiou/addresses?userId=' + encodeURIComponent(uid))]);
    if (running) return;
    const lineList = Array.isArray(lineData.lines) ? lineData.lines : [], addressList = Array.isArray(addressData.addresses) ? addressData.addresses : [];
    const firstOrder = orders[0] || {};
    if (!declaredLine && firstOrder) {
      const byName = lineList.find(line => line.name === firstOrder.expressLineName) || lineList.find(line => line.routeId && line.routeId === firstOrder.routeId);
      if (byName) declaredLine = byName.id;
    }
    const hasForecastAddress = Boolean(String(firstOrder.recipient || '').trim());
    const norm = v => String(v || '').trim().replace(/\s+/g, ' ').toLowerCase();
    if (!declaredAddress && hasForecastAddress) {
      const matchedAddr = addressList.find(a => norm(a.receiverName) === norm(firstOrder.recipient));
      if (matchedAddr) declaredAddress = matchedAddr.id;
    }
    const lineSelect = el('select', {required:true}, el('option', {value:''}, '请选择运输线路'), ...lineList.map(line => el('option', {value:String(line.id)}, line.name)));
    if (declaredLine && !lineList.some(line => line.id === declaredLine)) lineSelect.append(el('option', {value:String(declaredLine)}, '线路 ' + declaredLine + '（海鸥里已不可用）'));
    lineSelect.value = declaredLine ? String(declaredLine) : ''; lineSelect.disabled = Boolean(declaredLine);
    const addressText = a => [a.receiverName, a.countryName, a.city, [a.street, a.doorNo].filter(Boolean).join(' '), a.postcode].filter(Boolean).join(' · ') + (a.isDefault ? '（默认）' : '');
    const autoSyncOption = hasForecastAddress ? [el('option', {value:'0'}, '按客户端填写的收件人地址自动同步回填（' + (firstOrder.recipient || '') + ' · ' + (firstOrder.destination || '') + '）')] : [];
    const addressSelect = el('select', {required:!hasForecastAddress}, el('option', {value:''}, addressList.length ? '请选择收件地址' : '该海鸥ID在海鸥里没有收件地址'), ...autoSyncOption, ...addressList.map(a => el('option', {value:String(a.id)}, addressText(a))));
    if (declaredAddress && !addressList.some(a => a.id === declaredAddress)) addressSelect.append(el('option', {value:String(declaredAddress)}, '地址 ' + declaredAddress + '（海鸥里已找不到）'));
    addressSelect.value = declaredAddress ? String(declaredAddress) : (hasForecastAddress ? '0' : '');
    addressSelect.disabled = Boolean(declaredAddress);
    const remark = el('input', {type:'text', maxlength:200, placeholder:'选填，写进海鸥订单备注'});
    const dialog = dialogShell(), error = el('div', {class:'message', role:'alert', hidden:true});
    const submit = el('button', {type:'button', class:'button primary', onclick:() => {
      const expressLineId = Number(lineSelect.value) || 0, addressId = Number(addressSelect.value) || 0;
      if (!expressLineId) {P.message(error, '请选择运输线路。', true); return;}
      if (!addressId && !hasForecastAddress) {P.message(error, '请选择收件地址。', true); return;}
      if (!confirm('把这 ' + orders.length + ' 票在海鸥集包成一票订单？')) return;
      dialog.close();
      runParcel('pack', orders, () => ({orderIds:orders.map(idOf), expressLineId, addressId, remark:remark.value.trim()}));
    }}, '集包（' + orders.length + ' 票）');
    P.openDialog(dialog, '在海鸥集包', el('div', {},
      P.kv([['海鸥ID', uid], ['票数', orders.length + ' 票' + (all.length > orders.length ? '（另有 ' + (all.length - orders.length) + ' 票不是「海鸥已入库」，不参与本次集包）' : '')]]),
      P.table(['客户订单号 / 公司','快递单号','海鸥入库重量 kg'], orders.map(order => el('tr', {},
        el('td', {}, el('strong', {}, order.reference), el('div', {class:'small muted'}, order.companyName || '')), el('td', {}, order.expressNum || '—'),
        el('td', {}, order.haiouParcel?.inStorageWeight ?? '—')))),
      el('div', {class:'form-grid'}, el('label', {class:'field'}, el('span', {}, '运输线路'), lineSelect), el('label', {class:'field'}, el('span', {}, '收件地址'), addressSelect),
        el('label', {class:'field full'}, el('span', {}, '集包备注'), remark)),
      el('p', {class:'small muted'}, '集包时系统会自动对比该海鸥ID地址簿中的收件人、国家、城市、省州、街道、门牌号、邮编和电话：已有相同地址则自动选中并按客户端填写的地址重新回填一遍，没有则自动按客户端地址新建并填入集包。'),
      error, el('div', {class:'form-actions'}, submit, el('button', {type:'button', class:'button secondary', onclick:() => dialog.close()}, '取消'))));
  }

  function preventNavigation(event) {
    if (!running) return;
    const target = event.target?.closest?.('a[href],summary');
    if (target) {event.preventDefault(); event.stopImmediatePropagation();}
  }
  document.addEventListener('click', preventNavigation, true);
  document.addEventListener('auxclick', preventNavigation, true);
  window.addEventListener('beforeunload', event => {if (running) {event.preventDefault(); event.returnValue = '';}});
  P.staffHaiouBatch = {
    mount(target, value = {}) {panel = target; options = value; renderPanel(); return this;},
    updateVisible, rowCheckbox, headerCheckbox, run, requestStop, runParcel,   // v15.2.5：包裹预报：runParcel 给走查 / 测试用
    get busy() {return running;},
    get selectedIds() {return Array.from(selected);},
    get results() {return results.map(row => ({...row}));}
  };
})();
