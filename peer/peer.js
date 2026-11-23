(() => {
  'use strict';
  const P = window.Portal, $ = P.$, el = P.el;
  let user = null, orders = [], editing = null, previewOrders = null, listRequest = 0, importRequest = 0;
  let currentOrder = null, detailReadSequence = 0, progressPollBusy = false, currentView = 'orders';
  const selectedActuals = new Set();
  let exportSequence = 0, exportBusy = false;
  let orderPage = 1, orderPagination = null, orderStats = null, searchTimer = null, orderTab = '';
  const tools = window.CustomerTools;
  P.batchOrderQuery={references:null,missingReferences:[],total:0,sequence:0,busy:false};
  function clearDrafts(keepSessionKey = null) {
    for (const area of ['sessionStorage','localStorage']) {
      try {
        const storage = window[area], keys = Array.from({length:storage.length}, (_,index) => storage.key(index));
        for (const key of keys) if (key?.startsWith('xiayuan-peer-draft:') && !(area === 'sessionStorage' && key === keepSessionKey)) storage.removeItem(key);
      } catch (_) {}
    }
  }
  // Remove only retired portal drafts; other applications' storage stays intact.
  try { const storage = window.localStorage; for (const key of Array.from({length:storage.length}, (_,index) => storage.key(index))) if (key?.startsWith('xiayuan-peer-draft:')) storage.removeItem(key); } catch (_) {}
  function clearSessionView() {
    clearTimeout(searchTimer); orderPage=1; orderPagination=null; orderStats=null; orderTab='';
    if(P.batchOrderQuery){P.batchOrderQuery.sequence++;P.batchOrderQuery.references=null;P.batchOrderQuery.missingReferences=[];P.batchOrderQuery.total=0;P.batchOrderQuery.busy=false;}
    $('order-search').disabled=false;$('batch-query-input').value='';$('batch-query-summary').hidden=true;$('batch-query-summary').replaceChildren();if($('batch-query-dialog').open)$('batch-query-dialog').close();
    clearDrafts();
    tools.clear(); closeNavigation(); document.body.classList.remove('oms-authenticated');
    ['oms-sidebar','oms-nav-toggle','oms-skip'].forEach(id=>$(id).hidden=true);
    currentView='orders';
    selectedActuals.clear();exportSequence++;exportBusy=false;
    user=null;orders=[];editing=null;previewOrders=null;currentOrder=null;detailReadSequence++;listRequest++;importRequest++;P.csrf='';
    $('workspace').hidden=true;$('logout').hidden=true;$('login-view').hidden=false;
    $('identity').textContent='';$('order-list').replaceChildren();$('order-stats').replaceChildren();$('import-preview').replaceChildren();$('forecast-form').reset();$('import-form').reset();$('box-types').replaceChildren();resetAddresses();if($('address-dialog').open)$('address-dialog').close();haiouLines=[];linesError='';haiouCountries=null;
    $('export-actuals').textContent='导出实测明细';updateActualSelection();renderOrderPagination();
    if($('order-dialog').open)$('order-dialog').close();$('order-dialog').querySelector('[data-dialog-body]').replaceChildren();
  }
  const request=P.api;
  P.api=async(...args)=>{const identity=user;try{return await request(...args);}catch(error){if(error.status===401&&user&&user===identity){clearSessionView();P.message($('login-message'),'登录状态已失效，请重新登录。',true);}throw error;}};
  // v15.2.5：手动预报 = 包裹预报（formVersion 2）：客户订单号 / 运输线路（海鸥线路）/ 海鸥ID（自动读海鸥收件地址）/ 快递单号 / 重量 / 货位（默认公司代码）/ 打包箱明细
  const fieldSpecs = [
    ['客户订单号','reference',true,150],['运输线路','expressLineId',true],['客户ID','haiouCustomerId',true,12],['快递单号','expressNum',true,100],
    ['重量 kg','weight',true],['货位','location',true,50],['备注','notes',false,2000]
  ];
  function message(id, value, error = false) {P.message($(id), value, error);}
  const views=['orders','manual','import','remote','contacts','plan'];
  function closeNavigation(returnFocus=false) {
    document.body.classList.remove('oms-nav-open');$('oms-nav-backdrop').hidden=true;
    $('oms-nav-toggle').setAttribute('aria-expanded','false');
    $('oms-sidebar').inert=window.matchMedia('(max-width: 900px)').matches;
    if(returnFocus&&!$('oms-nav-toggle').hidden)$('oms-nav-toggle').focus();
  }
  function view(name,focusHeading=false) {
    if(!views.includes(name))return;
    currentView=name;
    views.forEach(key => {$(key + '-view').hidden = key !== name;});
    document.querySelectorAll('[data-view]').forEach(b => {const active=b.dataset.view===name;b.classList.toggle('active',active);if(active)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current');});
    closeNavigation();
    tools.open(name);
    if(focusHeading){const heading=$(name+'-view').querySelector('h2');if(heading){heading.setAttribute('tabindex','-1');heading.focus({preventScroll:true});}$(name+'-view').scrollIntoView({block:'start'});}
  }
  $('oms-nav-toggle').addEventListener('click',()=>{
    if(document.body.classList.contains('oms-nav-open')){closeNavigation(true);return;}
    document.body.classList.add('oms-nav-open');$('oms-nav-backdrop').hidden=false;$('oms-sidebar').inert=false;
    $('oms-nav-toggle').setAttribute('aria-expanded','true');
    ($('oms-sidebar').querySelector('[aria-current="page"]')||$('oms-nav-close')).focus();
  });
  $('oms-nav-close').addEventListener('click',()=>closeNavigation(true));
  $('oms-nav-backdrop').addEventListener('click',()=>closeNavigation(true));
  document.addEventListener('keydown',event=>{
    if(!document.body.classList.contains('oms-nav-open'))return;
    if(event.key==='Escape'){event.preventDefault();closeNavigation(true);return;}
    if(event.key==='Tab'){
      const focusable=Array.from($('oms-sidebar').querySelectorAll('a,button')).filter(node=>node.getClientRects().length);
      const first=focusable[0],last=focusable[focusable.length-1];
      if(event.shiftKey&&document.activeElement===first){event.preventDefault();last.focus();}
      else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus();}
    }
  });
  window.matchMedia('(min-width: 901px)').addEventListener('change',()=>closeNavigation());
  function customerAddressEntries(order) {
    return [['收件人',order.recipient],['收件人公司',order.recipientCompany],['收件人电话',order.phone],['收件人邮箱',order.recipientEmail],['收件人邮编',order.recipientPostalCode],['城市',order.city],['省州',order.province],['门牌号',order.houseNumber],['详细地址',order.address]];
  }
  function customerForecast(order) {
    const weights = P.parcelForecastWeights(order), wText = v => v === null || v === undefined || v === '' ? '—' : P.number(v, { maximumFractionDigits: 2 });
    return el('section',{class:'detail-section'},el('h3',{},'原始预报'),P.kv([
      ['运输线路',P.routeName(order.routeId)],['货物品名',order.product],['预报总件数',order.totalPieces],
      ['总收货实重 kg',wText(weights.actual)],['总收货体积重 kg',wText(weights.volumetric)],['总计费重 kg',wText(weights.chargeable)],
      ['目的国 / 编码',[order.destination,order.destinationCode].filter(Boolean).join(' / ')],...customerAddressEntries(order),['备注',order.notes]
    ]),P.forecastPieces(order));
  }
  // 运输线路 = 海鸥线路（后台 /package-packs/usable-express-lines，用包裹 32928842 取）；收件地址直接读写海鸥（新增 / 编辑都同步到海鸥）。
  // 提交只存在本系统 —— 员工在「同行预报」点「预报到海鸥」、海鸥里新增了这票包裹才算真正预报。
  let haiouLines = [], linesError = '', linesLoading = null, haiouCountries = null, haiouIdTimer = null;
  const addressState = {userId:'', addresses:[], selected:0, sequence:0, loading:false, error:''};
  const addressFields = [['收件人','receiverName',true,100],['联系电话','phone',true,50],['电话区号','timezone',false,10],['省/州','province',false,100],['城市','city',true,100],['区','district',false,100],
    ['街道','street',true,200],['门牌号','doorNo',true,50],['邮编','postcode',true,20],['附加地址','extra',false,200],['邮箱','email',false,254]];
  function defaultLocation() {return user?.company_code || '';}
  function fillLines(select, value = '', name = '') {
    if (!select) return;
    const current = String(value || select.value || '');
    const options = haiouLines.map(line => el('option',{value:String(line.id)},line.name));
    if (current && !haiouLines.some(line => String(line.id) === current)) options.unshift(el('option',{value:current},(name || '线路 ' + current) + (haiouLines.length ? '（当前不可用，请改选）' : '')));
    select.replaceChildren(el('option',{value:''},haiouLines.length ? '请选择运输线路' : linesError ? '运输线路读取失败' : '正在读取运输线路…'),...options);
    select.value = current;
  }
  // 主表单字段只在 #forecast-fields 里找：打包箱行也有 name="weight"，form.elements.namedItem('weight') 会拿到 RadioNodeList（.value 恒空）
  const mainField = name => $('forecast-fields').querySelector('[name="' + name + '"]');
  function loadLines() {
    if (linesLoading) return linesLoading;
    linesLoading = P.api('/api/peer/haiou/lines').then(data => {haiouLines = Array.isArray(data.lines) ? data.lines : []; linesError = '';},
      error => {linesError = error.message || '读取失败'; throw error;}).finally(() => {
      linesLoading = null;
      if (!user) return;
      fillLines(mainField('expressLineId'),'',editing?.expressLineName || '');fillLines($('import-line'));
    });
    return linesLoading;
  }
  function buildForm() {
    $('forecast-fields').replaceChildren(...fieldSpecs.map(([label,name,required,max]) => P.field(label,name,'',{required,maxlength:max,
      type:name === 'weight' ? 'number' : undefined,min:name === 'weight' ? '0.001' : undefined,max:name === 'weight' ? '100000' : undefined,step:name === 'weight' ? 'any' : undefined,
      inputmode:name === 'haiouCustomerId' ? 'numeric' : name === 'weight' ? 'decimal' : undefined,pattern:name === 'haiouCustomerId' ? '[0-9]{1,12}' : undefined,
      tag:name === 'expressLineId' ? 'select' : name === 'notes' ? 'textarea' : 'input',className:name === 'notes' ? 'full' : '',autocomplete:'off',
      placeholder:({haiouCustomerId:'客户ID（数字）',expressNum:'字母、数字、- 或 _',location:'默认为公司代码',weight:'整票重量'})[name]})));
    mainField('haiouCustomerId').addEventListener('input',haiouIdChanged);
    fillLines(mainField('expressLineId'));fillLines($('import-line'));
    mainField('location').value = defaultLocation();
    $('box-types').replaceChildren();resetAddresses();updatePieces();
  }
  function currentHaiouId() {
    const value = mainField('haiouCustomerId')?.value.trim() || '';
    return /^[0-9]{1,12}$/.test(value) && Number(value) > 0 ? String(Number(value)) : '';
  }
  function resetAddresses() {
    clearTimeout(haiouIdTimer);addressState.sequence++;
    Object.assign(addressState,{userId:'',addresses:[],selected:0,loading:false,error:''});
    $('address-search').value = '';renderAddresses();
  }
  function haiouIdChanged() {
    const id = currentHaiouId();
    if (id && id === addressState.userId && !addressState.error && !addressState.loading) return;
    resetAddresses();
    if (id) {addressState.loading = true;renderAddresses();haiouIdTimer = setTimeout(() => loadAddresses(id),400);}
  }
  async function loadAddresses(id, select = 0) {
    if (!id) return;
    clearTimeout(haiouIdTimer);
    const sequence = ++addressState.sequence, previous = addressState.userId === id ? addressState.selected : 0;
    Object.assign(addressState,{loading:true,error:''});renderAddresses();
    try {
      const data = await P.api('/api/peer/haiou/addresses?userId=' + encodeURIComponent(id));
      if (sequence !== addressState.sequence) return;
      const list = Array.isArray(data.addresses) ? data.addresses : [], ids = list.map(a => a.id);
      const keep = ids.includes(select) ? select : ids.includes(previous) ? previous : 0;
      Object.assign(addressState,{userId:id,addresses:list,selected:keep || (list.find(a => a.isDefault) || (list.length === 1 ? list[0] : null))?.id || 0});
    } catch (error) {
      if (sequence !== addressState.sequence) return;
      Object.assign(addressState,{userId:'',addresses:[],selected:0,error:error.message || '读取失败'});
    } finally {
      if (sequence === addressState.sequence) {addressState.loading = false;renderAddresses();}
    }
  }
  function addressLine(a) {return [[a.countryName,a.province,a.city,a.district].filter(Boolean).join(' '),[a.street,a.doorNo].filter(Boolean).join(' '),a.postcode,a.extra].filter(Boolean).join(' · ');}
  function addressSummary(a) {return a ? [a.receiverName,[a.timezone ? '+' + a.timezone : '',a.phone].filter(Boolean).join(' '),addressLine(a),a.email].filter(Boolean).join('\n') : '';}
  function renderAddresses() {
    const list = $('address-list'), search = $('address-search'), id = currentHaiouId(), state = addressState;
    const ready = Boolean(id && state.userId === id && !state.loading);
    $('address-add').disabled = !ready;$('address-refresh').disabled = !id || state.loading;
    search.hidden = !ready || state.addresses.length < 5;
    if (!id) {message('address-message','');list.replaceChildren(el('p',{class:'small muted'},'先填写客户ID，系统会自动读取该客户已有的收件地址；没有就新增。'));return;}
    if (state.loading) {message('address-message','正在读取收件地址…');list.replaceChildren();return;}
    if (state.error) {message('address-message','读取收件地址失败：' + state.error + '（可点「刷新地址」重试）',true);list.replaceChildren();return;}
    if (!ready) {message('address-message','');list.replaceChildren();return;}
    const query = search.hidden ? '' : search.value.trim().toLowerCase();
    const shown = state.addresses.filter(a => !query || [a.receiverName,a.phone,a.countryName,a.province,a.city,a.district,a.street,a.doorNo,a.postcode,a.extra,a.email].join(' ').toLowerCase().includes(query));
    message('address-message',state.addresses.length ? '客户ID ' + id + ' 已有 ' + state.addresses.length + ' 条收件地址' + (state.selected ? '。' : '，请选择一条。') : '客户ID ' + id + ' 还没有收件地址，请点「新增收件地址」。');
    list.replaceChildren(...shown.map(a => {
      const checked = a.id === state.selected;
      return el('div',{class:'address-card' + (checked ? ' selected' : '')},
        el('label',{class:'address-choice'},el('input',{type:'radio',name:'address-choice',value:String(a.id),checked,onchange:() => {state.selected = a.id;renderAddresses();$('address-list').querySelector('input[name="address-choice"]:checked')?.focus();}}),
          el('span',{class:'address-body'},el('span',{class:'address-name'},el('strong',{},a.receiverName || '（未填收件人）'),a.isDefault ? el('span',{class:'badge status-received'},'默认') : null),
            el('span',{class:'small muted'},[a.timezone ? '+' + a.timezone : '',a.phone].filter(Boolean).join(' ')),el('span',{class:'address-line'},addressLine(a)),a.email ? el('span',{class:'small muted'},a.email) : null)),
        el('button',{type:'button',class:'text-button','aria-label':'编辑收件地址 ' + (a.receiverName || a.id),onclick:() => openAddressDialog(a).catch(error => message('address-message',error.message,true))},'编辑'));
    }),query && !shown.length ? el('p',{class:'small muted'},'没有匹配的收件地址。') : null);
  }
  async function ensureCountries() {
    if (!haiouCountries) {const data = await P.api('/api/peer/haiou/countries');haiouCountries = Array.isArray(data.countries) ? data.countries : [];}
    return haiouCountries;
  }
  async function openAddressDialog(address = null) {
    const id = currentHaiouId();
    if (!id || addressState.userId !== id || addressState.loading) throw new Error('请先填写客户ID，等收件地址读取完成。');
    const countries = await ensureCountries();
    if (addressState.userId !== id) return;
    const dialog = $('address-dialog'), error = el('div',{class:'message',role:'alert',hidden:true});
    const usable = countries.filter(c => c.enabled || c.id === address?.countryId);
    const country = el('select',{name:'countryId',required:true},el('option',{value:''},'请选择国家'),...usable.map(c => el('option',{value:String(c.id)},c.name + (c.code ? '（' + c.code + '）' : ''))));
    if (address?.countryId && !usable.some(c => c.id === address.countryId)) country.append(el('option',{value:String(address.countryId)},address.countryName || '国家 ' + address.countryId));
    country.value = address?.countryId ? String(address.countryId) : '';
    const form = el('form',{class:'address-form',novalidate:true});
    const fields = addressFields.map(([label,name,required,max]) => P.field(label,name,address?.[name] ?? '',{required,maxlength:max,autocomplete:'off',
      type:name === 'email' ? 'email' : name === 'phone' ? 'tel' : undefined,inputmode:name === 'timezone' ? 'numeric' : undefined,
      placeholder:name === 'timezone' ? '选国家后自动带出' : undefined,className:['street','extra'].includes(name) ? 'full' : ''}));
    form.append(el('div',{class:'form-grid'},el('label',{class:'field'},el('span',{},'国家',el('b',{class:'required'},' *')),country),...fields),
      el('p',{class:'small muted'},'保存后自动更新该客户ID（' + id + '）的收件地址。'),error,
      el('div',{class:'form-actions'},el('button',{class:'button primary',type:'submit'},address ? '保存地址' : '新增地址'),el('button',{class:'button secondary',type:'button',onclick:() => dialog.close()},'取消')));
    const timezone = form.elements.namedItem('timezone');
    country.addEventListener('change',() => {const found = countries.find(c => String(c.id) === country.value);if (found?.timezone && (!timezone.value.trim() || timezone.dataset.auto === '1')) {timezone.value = found.timezone;timezone.dataset.auto = '1';}});
    timezone.addEventListener('input',() => {delete timezone.dataset.auto;});
    form.addEventListener('submit',event => {event.preventDefault();P.busy(form.querySelector('[type=submit]'),async () => {
      P.message(error,'');
      const body = {countryId:Number(country.value) || 0};
      if (!body.countryId) throw new Error('请选择国家。');
      for (const [label,name,required] of addressFields) {body[name] = form.elements.namedItem(name).value.trim();if (required && !body[name]) throw new Error('请填写' + label + '。');}
      if (addressState.userId !== id) throw new Error('客户ID已变化，请关闭后重新操作。');
      const data = await P.api(address ? '/api/peer/haiou/addresses/' + encodeURIComponent(address.id) : '/api/peer/haiou/addresses',{method:address ? 'PUT' : 'POST',body:{userId:id,address:body}});
      if (addressState.userId !== id) return;
      if (Array.isArray(data.addresses)) addressState.addresses = data.addresses;
      if (data.address?.id) addressState.selected = data.address.id;
      dialog.close();renderAddresses();message('address-message',(address ? '收件地址已修改' : '收件地址已新增') + '并选中。');
    },address ? '正在保存…' : '正在新增…').catch(failure => P.message(error,failure.message,true));});
    P.openDialog(dialog,address ? '编辑收件地址' : '新增收件地址',form);
    country.focus();
  }
  // 打包箱明细（选填，集包后要用）：每行 实重 / 长 / 宽 / 高 / 包件数
  function addBoxType(row = {}) {
    const node = el('div',{class:'box-type'});
    node.append(el('div',{class:'box-label'},'打包箱'),...[['实重 kg','weight'],['长 cm','length'],['宽 cm','width'],['高 cm','height']].map(([label,name]) => P.field(label,name,row[name] ?? '',{type:'number',min:'0.001',max:'100000',step:'any',required:true})),
      P.field('包件数','count',row.count ?? 1,{type:'number',min:1,max:100,step:1,required:true}),el('button',{class:'icon-button remove-row',type:'button','aria-label':'删除此打包箱',onclick:() => {node.remove();updatePieces();}},'×'));
    node.addEventListener('input',updatePieces);$('box-types').append(node);updatePieces();
  }
  function boxRows(strict = false) {
    const rows = [];
    for (const node of $('box-types').children) {
      const input = name => node.querySelector('[name="' + name + '"]'), row = {};
      for (const key of ['weight','length','width','height']) {row[key] = Number(input(key).value);if (strict && (!input(key).value.trim() || !Number.isFinite(row[key]) || row[key] <= 0)) throw new Error('请完整填写每个打包箱的实重、长、宽、高（都要大于 0）。');}
      row.count = Number(input('count').value);
      if (strict && (!Number.isInteger(row.count) || row.count < 1 || row.count > 100)) throw new Error('包件数须为 1 至 100 的整数。');
      rows.push(row);
    }
    if (strict && rows.reduce((n,r) => n + r.count,0) > 100) throw new Error('每票包件数合计最多 100，请拆分预报。');
    return rows;
  }
  function updatePieces() {
    const rows = boxRows(), valid = rows.filter(r => Number.isInteger(r.count) && r.count > 0), count = valid.reduce((n,r) => n + r.count,0);
    $('piece-summary').textContent = rows.length ? (count > 100 ? '包件数合计超过 100' : '打包箱 ' + rows.length + ' 行 · 共 ' + count + ' 件') : '未填写打包箱明细（选填）';
    $('piece-preview').textContent = valid.map(r => r.count + ' 件 × ' + (r.weight || '—') + ' kg').join('　·　');
  }
  function payload() {
    const value = name => mainField(name).value.trim();
    const data = {formVersion:2,source:'manual',reference:value('reference'),expressLineId:Number(value('expressLineId')) || 0,haiouCustomerId:value('haiouCustomerId'),
      expressNum:value('expressNum'),weight:Number(value('weight')),location:value('location'),notes:value('notes')};
    if (!data.reference) throw new Error('请填写客户订单号。');
    if (!data.expressLineId) throw new Error('请选择运输线路。');
    const id = currentHaiouId();
    if (!id) throw new Error('客户ID必须是数字。');
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/.test(data.expressNum)) throw new Error('快递单号只能是字母、数字、- 或 _。');
    if (!value('weight') || !Number.isFinite(data.weight) || data.weight <= 0) throw new Error('请填写大于 0 的重量（kg）。');
    if (!data.location) throw new Error('请填写货位。');
    if (addressState.error) throw new Error('收件地址读取失败，请点「刷新地址」重试。');
    if (addressState.loading || addressState.userId !== id) throw new Error('正在读取收件地址，请稍候再提交。');
    const address = addressState.addresses.find(a => a.id === addressState.selected);
    if (!address) throw new Error('请选择收件地址；没有就点「新增收件地址」。');
    data.haiouCustomerId = id;data.haiouAddressId = address.id;data.boxes = boxRows(true);
    return {data,address};
  }
  function confirmForecast({data,address}, existing = null) {
    const companyId = user?.company_id, userId = user?.id, dialog = $('order-dialog');
    const error = el('div',{class:'message',role:'alert',hidden:true});
    const submit = el('button',{class:'button primary',type:'button',onclick:event=>P.busy(event.currentTarget,async()=>{
      if (!user || user.company_id !== companyId || user.id !== userId) throw new Error('登录状态已变化，请重新核对后提交。');
      await P.api(existing?'/api/peer/orders/'+encodeURIComponent(existing):'/api/peer/orders',{method:existing?'PUT':'POST',body:data});
      try {sessionStorage.removeItem(draftKey());} catch (_) {}
      dialog.close();setForm();await refresh();view('orders');message('global-message',existing?'预报修改已保存。':'预报已提交，等待工作人员审核处理。');
    },existing?'正在保存…':'正在提交…').catch(failure=>P.message(error,failure.message,true))},existing?'确认保存修改':'确认提交预报');
    const line = haiouLines.find(item => item.id === data.expressLineId);
    const content = el('div',{class:'forecast-confirmation'},el('p',{class:'notice'},'请核对快递单号、收件地址和打包箱明细。提交后将由工作人员审核处理。'),
      P.kv([['客户订单号',data.reference],['运输线路',line?.name || editing?.expressLineName || data.expressLineId],['客户ID',data.haiouCustomerId],['快递单号',data.expressNum],['重量 kg',P.number(data.weight)],['货位',data.location],['备注',data.notes]]),
      el('div',{class:'confirm-address'},el('h3',{},'收件地址'),el('p',{class:'address-line'},addressSummary(address))),
      data.boxes.length ? P.table(['打包箱实重 kg','长 × 宽 × 高 cm','包件数'],data.boxes.map(r=>el('tr',{},el('td',{},P.number(r.weight)),el('td',{},[r.length,r.width,r.height].map(P.number).join(' × ')),el('td',{},r.count)))) : el('p',{class:'small muted'},'未填写打包箱明细。'),
      error,el('div',{class:'form-actions'},el('button',{class:'button secondary',type:'button',onclick:()=>dialog.close()},'返回核对'),submit));
    P.openDialog(dialog,existing?'确认预报修改':'确认货物预报',content);
  }
  function setForm(order = null) {
    editing = order;
    const form = $('forecast-form');form.reset();
    for (const [,name] of fieldSpecs) if (name !== 'expressLineId') mainField(name).value = order?.[name] ?? '';
    if (!order) mainField('location').value = defaultLocation();
    fillLines(mainField('expressLineId'),order?.expressLineId ? String(order.expressLineId) : '',order?.expressLineName || '');
    $('box-types').replaceChildren();
    for (const row of Array.isArray(order?.boxes) ? order.boxes : []) addBoxType(row);
    resetAddresses();
    const id = currentHaiouId();
    if (id) loadAddresses(id,Number(order?.haiouAddressId) || 0);
    updatePieces();
    $('manual-title').textContent = order?.id ? '修改预报 · ' + order.reference : '手动货物预报';$('submit-forecast').textContent = order?.id ? '保存预报修改' : '提交预报';
    message('forecast-message','');
    if (!haiouLines.length && user) loadLines().catch(failure => message('forecast-message','运输线路读取失败：' + failure.message,true));
  }
  function visibleOrders() {
    if(P.batchOrderQuery?.references)return orders;
    const query=$('order-search').value.trim().toLowerCase();return orders.filter(order=>[order.reference,order.expressNum,order.haiouParcel?.waybillNo,order.haiouParcel?.orderNo,order.waybill?.number].some(value=>String(value||'').toLowerCase().includes(query)));
  }
  function parseBatchReferences(value){
    const seen=new Set(),references=[];
    for(const part of String(value).split(/[\r\n,，]+/)){
      const reference=part.trim();if(!reference)continue;
      const key=reference.replace(/[A-Z]/g,letter=>letter.toLowerCase());
      if(!seen.has(key)){seen.add(key);references.push(reference);}
    }
    return references;
  }
  function updateBatchQueryControls(resetError=false){
    const state=P.batchOrderQuery,references=parseBatchReferences($('batch-query-input').value),busy=Boolean(state?.busy);
    $('batch-query-count').textContent='已识别 '+references.length+' 个客户参考号（已去重）';
    $('batch-query-submit').disabled=busy||!references.length||references.length>100;
    $('batch-query-submit').textContent=busy?'正在查询…':'查询这些订单';$('batch-query-input').disabled=busy;
    if(references.length>100)message('batch-query-message','最多查询 100 个客户参考号，请减少数量后重试。',true);
    else if(resetError)message('batch-query-message','');
  }
  function renderBatchQuerySummary(){
    const state=P.batchOrderQuery,target=$('batch-query-summary');if(!target)return;
    target.hidden=!state?.references;
    if(!state?.references){target.replaceChildren();return;}
    const missing=(state.missingReferences||[]).filter(value=>typeof value==='string');
    target.replaceChildren(el('div',{class:'oms-batch-query-heading'},el('span',{},'批量查询：'+state.references.length+' 个参考号 · 匹配 '+state.total+' 票'),el('button',{type:'button',class:'text-button',onclick:()=>clearBatchOrderQuery()},'清除批量条件')),
      missing.length?el('details',{},el('summary',{},'本公司未找到 '+missing.length+' 个参考号'),el('div',{class:'oms-batch-query-missing'},missing.join('\n'))):el('span',{class:'small muted'},'本批参考号均已匹配。'));
  }
  function openBatchOrderQuery(){
    if(!user)return;
    updateBatchQueryControls(true);const dialog=$('batch-query-dialog');if(!dialog.open)dialog.showModal();$('batch-query-input').focus();
  }
  async function submitBatchOrderQuery(){
    const state=P.batchOrderQuery,dialog=$('batch-query-dialog');if(!user||!state||state.busy)return;
    const references=parseBatchReferences($('batch-query-input').value);
    if(!references.length||references.length>100){message('batch-query-message',references.length?'最多查询 100 个客户参考号，请减少数量后重试。':'请填写至少一个客户参考号。',true);return;}
    const sequence=++state.sequence,request=++listRequest,companyId=user.company_id,userId=user.id;
    const active=()=>sequence===state.sequence&&request===listRequest&&dialog.open&&user?.company_id===companyId&&user?.id===userId;
    clearTimeout(searchTimer);state.busy=true;message('batch-query-message','');updateBatchQueryControls();
    try{
      const data=await P.api('/api/peer/orders/query',{method:'POST',body:{references,page:1,pageSize:50,view:'list'}});
      if(!active())return;
      state.references=references;state.missingReferences=Array.isArray(data.missingReferences)?data.missingReferences:[];state.total=data.pagination?.total??0;state.busy=false;
      orderPage=data.pagination?.page||1;orderPagination=data.pagination||null;orderStats=data.stats||null;orders=data.orders||[];selectedActuals.clear();
      $('order-search').value='';$('order-search').disabled=true;renderOrders();dialog.close();
    }catch(error){if(active())message('batch-query-message',error.message,true);}
    finally{if(sequence===state.sequence){state.busy=false;updateBatchQueryControls();}}
  }
  function closeBatchOrderQuery(){const state=P.batchOrderQuery;if(state){state.sequence++;state.busy=false;}updateBatchQueryControls();}
  async function clearBatchOrderQuery(){
    const state=P.batchOrderQuery;if(!state)return;state.sequence++;state.references=null;state.missingReferences=[];state.total=0;state.busy=false;
    clearTimeout(searchTimer);listRequest++;orderPage=1;orders=[];orderPagination=null;selectedActuals.clear();$('order-search').disabled=false;$('order-search').value='';$('batch-query-input').value='';renderOrders();
    if(user)try{await refresh();}catch(error){message('global-message',error.message,true);}
  }
  function hasExportActuals(order) {
    if(order.status==='cancelled')return false;
    if(typeof order.exportEligible==='boolean')return order.exportEligible;
    const actual=order.actual,count=Number(actual?.totalPieces),received=Number(actual?.receivedPieces);
    const positive=value=>(typeof value==='number'||(typeof value==='string'&&value.trim()!==''))&&Number.isFinite(Number(value))&&Number(value)>0;
    return Boolean(order.status!=='cancelled'&&actual&&typeof actual.totalPieces!=='boolean'&&typeof actual.receivedPieces!=='boolean'&&Number.isSafeInteger(count)&&count>0&&received===count&&Array.isArray(actual.pieces)&&actual.pieces.length===count&&actual.pieces.every(piece=>piece&&typeof piece==='object'&&['weight','length','width','height'].every(key=>positive(piece[key]))));
  }
  function reconcileActualSelection(shown=visibleOrders()) {
    const eligible=shown.filter(hasExportActuals),ids=new Set(eligible.map(order=>order.id));
    for(const identifier of selectedActuals)if(!ids.has(identifier))selectedActuals.delete(identifier);
    return eligible;
  }
  function updateActualSelection(shown=visibleOrders()) {
    const eligible=reconcileActualSelection(shown),all=$('actual-select-all');
    $('actual-selected-count').textContent='已选 '+selectedActuals.size+' / 100 票';
    $('export-actuals').disabled=exportBusy||selectedActuals.size===0;
    all.disabled=eligible.length===0;all.checked=eligible.length>0&&eligible.every(order=>selectedActuals.has(order.id));
    all.indeterminate=selectedActuals.size>0&&!all.checked;
    document.querySelectorAll('#order-list input[data-actual-order]').forEach(input=>{input.checked=selectedActuals.has(input.dataset.actualOrder);});
  }
  function toggleActualOrder(order,input) {
    if(!hasExportActuals(order))return;
    if(input.checked&&selectedActuals.size>=100&&!selectedActuals.has(order.id))message('global-message','每次最多导出 100 票，请先取消部分选择。',true);
    else if(input.checked)selectedActuals.add(order.id);else selectedActuals.delete(order.id);
    updateActualSelection();
  }
  function selectVisibleActuals(input) {
    const eligible=reconcileActualSelection();
    if(input.checked&&eligible.length>100)message('global-message','当前可见实测订单超过 100 票，请缩小搜索范围后再全选。',true);
    else if(input.checked)eligible.forEach(order=>selectedActuals.add(order.id));else selectedActuals.clear();
    updateActualSelection();
  }
  function actualOrderChoice(order) {
    const eligible=hasExportActuals(order),reason=order.status==='cancelled'?'该预报已取消，不能导出实测明细。':order.actual?'仓库实测资料尚不完整，暂不能导出。':'暂无仓库实测，原始预报不作为实测导出。';
    return el('div',{class:'oms-actual-choice',title:eligible?'选择本票仓库实测':reason},el('input',{
      type:'checkbox',disabled:!eligible,checked:selectedActuals.has(order.id),'data-actual-order':order.id,
      'aria-label':eligible?'选择 '+order.reference+' 的实测明细':order.reference+'：'+reason,
      onchange:event=>toggleActualOrder(order,event.currentTarget)
    }),eligible?null:el('span',{class:'small muted'},order.status==='cancelled'?'已取消':order.actual?'实测待完整':'暂无实测'));
  }
  async function exportActuals() {
    updateActualSelection();
    if(exportBusy||!selectedActuals.size)return;
    const companyId=user?.company_id,userId=user?.id,sequence=++exportSequence,orderIds=Array.from(selectedActuals);
    if(!user||orderIds.length>100)return;
    const active=()=>sequence===exportSequence&&user?.company_id===companyId&&user?.id===userId;
    exportBusy=true;$('export-actuals').textContent='正在导出…';updateActualSelection();
    try {
      let response;
      try {response=await fetch('/api/peer/export/actuals',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json','X-CSRF-Token':P.csrf},body:JSON.stringify({orderIds})});}
      catch(_){throw new Error('连接中断，请检查网络后重试。');}
      if(!active())return;
      if(response.status===401){clearSessionView();message('login-message','登录状态已失效，请重新登录。',true);return;}
      if(!response.ok){let error;try{error=await response.json();}catch(_){}throw new Error(error?.error||'导出未完成，请稍后重试。');}
      const type=(response.headers.get('Content-Type')||'').toLowerCase();
      if(!type.includes('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')&&!type.includes('application/octet-stream'))throw new Error('未收到有效的 Excel 文件，请稍后重试。');
      const blob=await response.blob();if(!active())return;
      if(!blob.size)throw new Error('导出文件为空，请稍后重试。');
      const url=URL.createObjectURL(blob),link=el('a',{href:url,download:'转单与实测明细.xlsx'});
      document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
      message('global-message','已导出 '+orderIds.length+' 票转单与仓库实测明细。');
    }catch(error){if(active())message('global-message',error.message,true);}
    finally{if(active()){exportBusy=false;$('export-actuals').textContent='导出明细';updateActualSelection();}}
  }
  function renderOrders() {
    const query = $('order-search').value.trim().toLowerCase(),shown=visibleOrders();reconcileActualSelection(shown);
    const active = orders.filter(o => o.status !== 'cancelled');
    $('order-stats').replaceChildren(...[['本公司预报',orderStats?.all??orders.length],['待到货 / 集包',orderStats?.pending??active.filter(o => ['pending','checking_waiting_publish','partial'].includes(o.status)).length],['已同步入仓',orderStats?.received??active.filter(o => o.actual || o.published?.warehouse).length]].map(([label,value]) => el('div',{class:'stat'},el('span',{},label),el('strong',{},value))));
    const tabCounts={all:orderStats?.all??orders.length,pending:orderStats?.waiting??0,packed:orderStats?.packed??0,completed:orderStats?.completed??0};
    document.querySelectorAll('[data-order-tab]').forEach(button=>{const key=button.dataset.orderTab||'all';button.classList.toggle('active',key===(orderTab||'all'));const target=$('order-tab-count-'+(key===''?'all':key==='printed'?'completed':key));if(target)target.textContent=tabCounts[key===''?'all':key==='printed'?'completed':key]??0;});
    $('order-list').replaceChildren(P.table(['选择','客户订单号 / 运单号','运输线路 / 目的国','收件人 / 客户ID','件数','当前状态','创建时间','操作'],shown.map(o => el('tr',{},el('td',{},actualOrderChoice(o)),...orderCells(o),el('td',{},orderStatus(o)),el('td',{class:'small'},P.date(o.createdAt)),el('td',{},el('button',{class:'text-button',onclick:e => P.busy(e.currentTarget,()=>showDetail(o.id),'读取中…').catch(error => message('global-message',error.message,true))},'查看详情')))),query||P.batchOrderQuery?.references ? '没有匹配的预报。' : '尚无预报，点击“新建货物预报”开始。'));
    updateActualSelection(shown);
    renderOrderPagination();renderBatchQuerySummary();
  }
  // v15.2.5：包裹预报（formVersion 2）与老预报同列表；老预报照旧显示参考号 / 品名 / 平台线路
  function orderCells(o) {
    const waybillNo = o.haiouParcel?.waybillNo || o.waybill?.number || '';
    if (P.isParcel(o)) return [el('td',{},el('strong',{},o.reference),el('div',{class:'small muted'},waybillNo ? '运单号 ' + waybillNo : (o.source === 'batch' ? '运单号 待集包生成' : '快递单号 ' + (o.expressNum || '—')))),
      el('td',{},o.expressLineName || P.routeName(o.routeId),el('div',{class:'small muted'},o.destination || '')),
      el('td',{},o.recipient || (o.source === 'batch' ? 'Excel 批量预报' : '—'),el('div',{class:'small muted'},'客户ID ' + (o.haiouCustomerId || '—') + (o.chargeableWeight ? ' · 计费重 ' + P.number(o.chargeableWeight) + ' kg' : ''))),
      el('td',{},o.totalPieces)];
    return [el('td',{},el('strong',{},o.reference),el('div',{class:'small muted'},waybillNo ? '运单号 ' + waybillNo : o.product)),el('td',{},P.routeName(o.routeId),el('div',{class:'small muted'},o.destination)),el('td',{class:'small muted'},o.recipient || '—'),el('td',{},o.totalPieces)];
  }
  function orderStatus(o) {
    if (o.printed) {
      const label = o.labelAvailable
        ? el('a',{class:'text-button',href:o.labelUrl,download:''},'下载面单')
        : el('span',{class:'small muted'},'面单生成中');
      return el('div',{},el('span',{class:'badge status-received'},'打单完成'),el('div',{},label));
    }
    if (P.isParcel(o) && o.status !== 'cancelled') {
      const stage=o.haiouParcel?.stage;
      if (stage === 'not_forecast') return el('span',{class:'badge status-pending'},'待审核');
      if (stage === 'packed') return el('span',{class:'badge status-checking'},'打单中');
    }
    return P.isParcel(o) && o.status !== 'cancelled' && !o.logistics?.label ? P.parcelBadge(o.haiouParcel) : P.orderBadge(o);
  }
  function renderOrderPagination() {
    const target=$('order-pagination');if(!target)return;
    const paging=orderPagination;target.hidden=!paging||paging.total<=paging.pageSize;
    if(!paging){target.replaceChildren();return;}
    const change=page=>{orderPage=page;selectedActuals.clear();orders=[];orderPagination=null;renderOrders();refresh().catch(error=>message('global-message',error.message,true));};
    target.replaceChildren(el('button',{type:'button',class:'button secondary',disabled:!paging.hasPrevious,onclick:()=>change(paging.page-1)},'上一页'),
      el('span',{class:'small muted'},'共 '+paging.total+' 票 · 第 '+paging.page+' / '+Math.max(1,paging.pages)+' 页'),
      el('button',{type:'button',class:'button secondary',disabled:!paging.hasNext,onclick:()=>change(paging.page+1)},'下一页'));
  }
  async function refresh() {
    const state=P.batchOrderQuery;if(state?.busy)return;
    const references=state?.references,request=++listRequest;let data;
    if(references)data=await P.api('/api/peer/orders/query',{method:'POST',body:{references:[...references],page:orderPage,pageSize:50,view:'list'}});
    else{
      const query=new URLSearchParams({view:'list',page:String(orderPage),page_size:'50'}),search=$('order-search').value.trim();
      if(search)query.set('search',search);
      if(orderTab)query.set('status',orderTab);
      data=await P.api('/api/peer/orders?'+query);
    }
    if(request!==listRequest)return;
    orders=data.orders||[];orderPagination=data.pagination||null;orderStats=data.stats||null;
    if(references&&state.references===references){state.missingReferences=Array.isArray(data.missingReferences)?data.missingReferences:[];state.total=orderPagination?.total??0;}
    if(orderPagination)orderPage=orderPagination.page;renderOrders();
  }
  async function showDetail(id) {
    const sequence=++detailReadSequence,{order}=await P.api('/api/peer/orders/'+encodeURIComponent(id));
    if(sequence!==detailReadSequence)return;
    renderDetail(order);
  }
  function renderDetail(order) {
    currentOrder=order;detailReadSequence++;
    const id=order.id, parcel=P.isParcel(order);
    const content = el('div',{},el('div',{class:'detail-meta'},parcel?orderStatus(order):P.orderBadge(order),el('span',{class:'muted small'},'预报版本 ' + order.version + ' · ' + P.date(order.createdAt))), parcel?P.parcelForecast(order):customerForecast(order),P.haiouParcel(order),P.waybill(order),P.progress(order),customerSeaTransport(order),customerTruckLocation(order),P.actual(order),P.publications(order));
    if (order.canEdit) {
      const editable = parcel && order.source !== 'batch';
      const controls = el('div',{class:'form-actions'},editable?el('button',{class:'button primary',onclick:() => {$('order-dialog').close(); setForm(order); view('manual');}},'修改预报'):null,el('button',{class:'button danger',onclick:e => {if(!confirm('确认取消预报“' + order.reference + '”？取消后不可恢复。')) return; P.busy(e.currentTarget,async()=>{await P.api('/api/peer/orders/' + encodeURIComponent(id) + '/cancel',{method:'POST',body:{version:order.version}});$('order-dialog').close();await refresh();message('global-message','预报已取消。');}).catch(error=>message('global-message',error.message,true));}},'取消预报'));
      content.append(controls);
      if (!editable) content.append(el('p',{class:'small muted'},parcel?'Excel 批量导入的预报不能在网页上逐项修改；需要改时请取消后重新导入。':'这是旧版预报（旧表单已停用），不能再修改；需要改时请取消后用新表单重新预报。'));
    } else if (order.status !== 'cancelled') content.append(el('p',{class:'notice'},parcel&&order.haiouParcel?.stage!=='not_forecast'?'这票已由虾远工作人员开始处理，不能再修改或取消；需要时请联系虾远工作人员。':'员工已开始集包。需要修改或取消时，请联系虾远工作人员。'));
    P.openDialog($('order-dialog'),order.reference,content);
  }
  function customerSeaTransport(order) {
    if(!order.seaTransport)return null;
    return el('section',{class:'detail-section'},el('h3',{},'航名航次'),P.kv([['船名',order.seaTransport.vesselName||'待更新'],['航次',order.seaTransport.voyage||'待更新']]));
  }
  function customerTruckLocation(order) {
    const location = order.truckLocation;
    if (!location) return null;
    const {address, latitude, longitude, reportedAt, elapsedSeconds, ended} = location;
    const minutes = Number.isInteger(elapsedSeconds) ? Math.floor(elapsedSeconds / 60) : null;
    const elapsed = minutes === null ? null
      : `${Math.floor(minutes / 1440)}天 ${Math.floor(minutes / 60) % 24}小时 ${minutes % 60}分钟`;
    return el('section', {class:'detail-section'}, el('h3', {}, '卡航车辆定位'), P.kv([
      ['最近位置', address],
      ['纬度 / 经度', `${latitude} / ${longitude}`],
      ['定位时间（北京时间）', P.progressDate(reportedAt)],
      ['已行驶时间', elapsed],
      ['定位状态', ended ? '已停止更新' : '跟踪中'],
    ]));
  }
  function customerProgressSnapshot(order) {
    // Per-box terminal numbers and label revisions are part of actual; they may
    // change without changing the customer's original forecast version.
    return JSON.stringify([order.id,order.status,order.canEdit,order.version,order.actual,order.logistics,order.seaTransport,order.truckLocation,order.haiouParcel]);
  }
  async function pollCustomerProgress() {
    if(!user||document.hidden||progressPollBusy||currentView!=='orders')return;
    const dialog=$('order-dialog'),sequence=detailReadSequence,order=currentOrder;
    progressPollBusy=true;
    try {
      await refresh();
      if(!user||document.hidden||!dialog.open||!order||sequence!==detailReadSequence)return;
      const updated=(await P.api('/api/peer/orders/'+encodeURIComponent(order.id))).order;
      if(!user||sequence!==detailReadSequence||!dialog.open)return;
      if(!updated||customerProgressSnapshot(order)===customerProgressSnapshot(updated))return;
      renderDetail(updated);
    }catch(_) {
      // Background reads leave the current view intact during network failures.
    }finally {progressPollBusy=false;}
  }
  $('order-dialog').addEventListener('close',()=>{detailReadSequence++;currentOrder=null;});
  setInterval(pollCustomerProgress,30000);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)pollCustomerProgress();});
  function draftKey() {return 'xiayuan-peer-draft:' + user.company_id + ':' + user.id;}
  async function enter(session) {
    user = session.user; tools.setSession(user); P.csrf = session.csrf_token; $('identity').textContent = user.company_name + ' · ' + user.display_name;
    clearDrafts(draftKey());
    $('login-view').hidden = true; $('workspace').hidden = false; $('logout').hidden = false; $('boot-message').hidden = true;
    document.body.classList.add('oms-authenticated');['oms-sidebar','oms-nav-toggle','oms-skip'].forEach(id=>$(id).hidden=false);view('orders');
    const data = await P.api('/api/peer/catalog'); P.routes = data.routes || []; buildForm();
    loadLines().catch(error => {if (user) message('global-message','运输线路读取失败：' + error.message + '（手动预报要用，稍后点「新建 / 清空」可重试）',true);});
    await refresh();
  }
  function renderImport(data) {
    const target = $('import-preview'); target.replaceChildren(); previewOrders = null;
    const errors = data.errors || [];
    if (errors.length) {target.append(el('h3',{},'请修正后重新上传'),P.table(['行号','字段','报错原因'],errors.map(error=>el('tr',{},el('td',{},error.row || '文件'),el('td',{},error.field),el('td',{},error.message))))); message('import-message','核验发现 ' + errors.length + ' 个问题，请按下方报错原因修正 Excel 后重新上传，本批尚未提交。',true);return;}
    previewOrders = data.orders || [];
    if(!previewOrders.length) {message('import-message','文件中没有可提交的预报。',true);return;}
    const rows = data.rows || [], text = value => value === null || value === undefined || value === '' ? '—' : value;
    const wText = value => value === null || value === undefined || value === '' ? '—' : P.number(value, { maximumFractionDigits: 2 });
    message('import-message','核验通过：共归并为 ' + previewOrders.length + ' 票订单（读取 ' + (data.rowCount || rows.length) + ' 行箱规明细）。请核对总实重、总体积重与总计费重后提交。');
    target.append(el('h3',{},'提交前预览'),P.table(['Excel行号','客户订单号','目的地','收货渠道','入库仓','品名合计','申报价值','总件数','总收货实重 kg','总收货体积重 kg','总计费重 kg','收件人','电话 / 邮编','收件地址'],rows.map(r=>el('tr',{},
      el('td',{},r.rowLabel || r.row),el('td',{},el('strong',{},r.reference || r.expressNum)),el('td',{},[r.destination, r.destinationCode].filter(Boolean).join(' / ') || '—'),
      el('td',{},text(r.expressLineName)),el('td',{},text(r.warehouse)),el('td',{},text(r.product)),el('td',{},text(r.packageValue)),
      el('td',{},text(r.totalPieces)),el('td',{},wText(r.weight)),el('td',{},wText(r.volumetricWeight)),el('td',{},el('strong',{},wText(r.chargeableWeight))),
      el('td',{},text(r.recipient)),el('td',{},[r.phone, r.recipientPostalCode].filter(Boolean).join(' / ') || '—'),
      el('td',{},[r.city, r.province, r.address, r.houseNumber].filter(Boolean).join(' ') || '—')))));
    const prepared = previewOrders, companyId = user?.company_id, userId = user?.id, sequence = importRequest;
    const button = el('button',{class:'button primary',type:'button',onclick:() => P.busy(button,async()=>{
      if(!user || user.company_id!==companyId || user.id!==userId) throw new Error('登录状态已变化，请重新上传核验。');
      if(previewOrders!==prepared || sequence!==importRequest) throw new Error('导入资料已变化，请重新上传核验。');
      await P.api('/api/peer/import/commit',{method:'POST',body:{orders:prepared}});
      if(!user || user.company_id!==companyId || user.id!==userId || sequence!==importRequest) return;
      previewOrders = null;importRequest++;target.replaceChildren();$('import-form').reset();fillLines($('import-line'));message('import-message','成功提交 ' + prepared.length + ' 票预报。'); await refresh();view('orders');message('global-message','Excel 批量预报已提交（虾远工作人员集包后将自动回填带代理商前缀的运单号）。');
    },'正在提交…').catch(error=>message('import-message',error.message,true))},'确认提交本批 ' + previewOrders.length + ' 票');
    target.append(el('p',{class:'small muted'},'体积重 = 长 × 宽 × 高 ÷ 6000（cm）。总计费重取「总收货实重」与「总收货体积重」较大值并向上取整至 1 kg。'),button);
  }
  document.querySelectorAll('[data-view]').forEach(button=>button.addEventListener('click',()=>view(button.dataset.view,true)));
  $('batch-order-query').addEventListener('click',openBatchOrderQuery);
  $('batch-query-input').addEventListener('input',()=>updateBatchQueryControls(true));
  $('batch-query-form').addEventListener('submit',event=>{event.preventDefault();return submitBatchOrderQuery();});
  $('batch-query-cancel').addEventListener('click',()=>{$('batch-query-dialog').close();});
  $('batch-query-dialog').addEventListener('close',closeBatchOrderQuery);
  $('actual-select-all').addEventListener('change',event=>selectVisibleActuals(event.currentTarget));
  $('export-actuals').addEventListener('click',exportActuals);
  $('new-order').addEventListener('click',()=>{setForm();view('manual');}); $('reset-order').addEventListener('click',()=>setForm()); $('add-box-type').addEventListener('click',()=>addBoxType()); $('order-search').addEventListener('input',()=>{if(P.batchOrderQuery?.references){$('order-search').value='';return;}clearTimeout(searchTimer);listRequest++;orderPage=1;selectedActuals.clear();orders=[];orderPagination=null;renderOrders();searchTimer=setTimeout(()=>refresh().catch(error=>message('global-message',error.message,true)),200);});
  document.querySelectorAll('[data-order-tab]').forEach(button=>button.addEventListener('click',()=>{
    const next=button.dataset.orderTab||'';
    if(orderTab===next)return;
    if(P.batchOrderQuery?.references){message('global-message','批量查询结果里不能切换状态页签，请先关闭批量查询。',true);return;}
    orderTab=next;orderPage=1;orderPagination=null;orders=[];selectedActuals.clear();renderOrders();refresh().catch(error=>message('global-message',error.message,true));
  }));
  $('refresh-orders').addEventListener('click',event=>P.busy(event.currentTarget,refresh,'刷新中…').catch(error=>message('global-message',error.message,true)));
  $('login-form').addEventListener('submit',event=>{event.preventDefault(); const form=event.currentTarget; P.busy(form.querySelector('button'),async()=>{message('login-message','');const data=await P.api('/api/peer/login',{method:'POST',body:{username:form.elements.namedItem('username').value.trim(),password:form.elements.namedItem('password').value}});form.elements.namedItem('password').value='';clearDrafts();await enter(data);},'正在登录…').catch(error=>message('login-message',error.message,true));});
  $('logout').addEventListener('click',event=>P.busy(event.currentTarget,async()=>{await P.api('/api/peer/logout',{method:'POST'});clearSessionView();location.assign('/peer/login');}).catch(error=>message('global-message',error.message,true)));
  $('forecast-form').addEventListener('submit',event=>{event.preventDefault();try {message('forecast-message','');const prepared=payload(),existing=editing?.id;if(existing)prepared.data.version=editing.version;confirmForecast(prepared,existing);}catch(error){message('forecast-message',error.message,true);}});
  $('address-add').addEventListener('click',()=>openAddressDialog().catch(error=>message('address-message',error.message,true)));
  $('address-refresh').addEventListener('click',event=>P.busy(event.currentTarget,()=>loadAddresses(currentHaiouId()),'读取中…'));
  $('address-search').addEventListener('input',renderAddresses);
  $('address-search').addEventListener('keydown',event=>{if(event.key==='Enter')event.preventDefault();});
  $('save-draft').addEventListener('click',()=>{try {if(editing?.id) throw new Error('修改中的订单请直接保存修改，草稿仅用于新预报。');const data={};for(const [,name] of fieldSpecs) data[name]=mainField(name).value;data.boxes=Array.from($('box-types').children,row=>Object.fromEntries(Array.from(row.querySelectorAll('input'),i=>[i.name,i.value])));data.haiouAddressId=addressState.userId===currentHaiouId()?addressState.selected:0;sessionStorage.setItem(draftKey(),JSON.stringify(data));message('forecast-message','本次会话草稿已保存，尚未提交。退出登录或切换账号后清除。');}catch(error){message('forecast-message',error.message || '当前浏览器无法保存本次草稿。',true);}});
  $('load-draft').addEventListener('click',()=>{try{const raw=sessionStorage.getItem(draftKey());if(!raw) throw new Error('本账号在本次会话中暂无草稿。');const data=JSON.parse(raw);setForm();for(const [,name] of fieldSpecs) if(name!=='expressLineId') mainField(name).value=data[name]??'';fillLines(mainField('expressLineId'),data.expressLineId||'');$('box-types').replaceChildren();if(Array.isArray(data.boxes))data.boxes.slice(0,50).forEach(b=>addBoxType(b));resetAddresses();const id=currentHaiouId();if(id)loadAddresses(id,Number(data.haiouAddressId)||0);updatePieces();message('forecast-message','已恢复本次草稿，请核对后提交。');}catch(error){message('forecast-message',error.message,true);}});
  function invalidateImport() {previewOrders=null;importRequest++;$('import-preview').replaceChildren();message('import-message','');}
  $('import-form').addEventListener('input',invalidateImport);
  $('import-form').addEventListener('change',invalidateImport);
  $('import-form').addEventListener('submit',event=>{event.preventDefault();const form=event.currentTarget;return P.busy(form.querySelector('button'),async()=>{
    invalidateImport();const sequence=importRequest, companyId=user?.company_id, userId=user?.id;
    const file=form.elements.namedItem('file').files[0];if(!file||!/\.xlsx$/i.test(file.name))throw new Error('请选择 .xlsx 预报文件。');if(file.size>5*1024*1024)throw new Error('文件最大 5MB，请拆分后上传。');message('import-message','正在上传并核验，请稍候…');
    const data=await P.api('/api/peer/import/preview',{method:'POST',body:new FormData(form)});
    if(!user || user.company_id!==companyId || user.id!==userId || sequence!==importRequest) return;
    renderImport(data);
  },'核验中…').catch(error=>message('import-message',error.message,true));});
  P.api('/api/peer/session').then(enter).catch(error=>{$('boot-message').hidden=true;if(error.status===401){$('login-view').hidden=false;}else{$('login-view').hidden=false;message('login-message',error.message,true);}});
})();
