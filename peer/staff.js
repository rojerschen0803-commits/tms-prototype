(() => {
  'use strict';
  const P = window.Portal, $ = P.$, el = P.el;
  const embedded = new URLSearchParams(location.search).get('embed') === 'inventory';
  if (embedded) document.body.classList.add('inventory-embed');
  let staff = null, companies = [], currentOrder = null, writing = false, filterSequence = 0;
  let detailReadSequence = 0, detailPollBusy = false, detailDraftDirty = false, adminReadSequence = 0;
  let bindingCompanies = [], bindingPreview = null, bindingSequence = 0, bindingCompanySequence = 0;
  let bindingPreviewBusy = false, bindingCommitBusy = false, bindingCompaniesBusy = false, bindingCompaniesReady = false;
  const haiouWorkflows = new Map();
  const haiouInboundDrafts = new Map();
  const api = async (...args) => {try {return await P.api(...args);} catch(error) {if(error.status === 401){clearStaffAccess();location.assign('/login');} throw error;}};
  function clearStaffAccess(){staff=null;P.csrf='';adminReadSequence++;detailReadSequence++;filterSequence++;companies=[];currentOrder=null;workspace.ready=false;workspace.allOrders=[];$('staff-workspace').hidden=true;if($('staff-order-dialog').open)$('staff-order-dialog').close();}
  document.addEventListener('peer-staff-access-expired',()=>{clearStaffAccess();location.assign('/login');});
  const message = (id,text,error=false) => P.message($(id),text,error);
  const workspace=P.staffWorkspace={companyId:'',search:'',stage:'all',allOrders:[],bindingCompanies:[],ready:false,pagination:{page:1,pageSize:50,total:0,pages:0,hasNext:false,hasPrevious:false},stats:null};
  const orderStages=['all','bound','unpacked','packed'];
  const batch=P.staffHaiouBatch;
  let visibleForecasts=[],ordersLoading=false,searchTimer;
  const emptyPagination=()=>({page:1,pageSize:50,total:0,pages:0,hasNext:false,hasPrevious:false});
  const companyNames=new Map();
  workspace.isUnbound=o=>o.sourceMode==='haiou'&&!o.haiouBinding&&['pending','checking'].includes(o.status);
  workspace.isBound=o=>o.sourceMode==='haiou'&&Boolean(o.haiouBinding)&&o.status!=='cancelled'&&!o.actual;
  workspace.matches=o=>!workspace.search||[o.reference,o.expressNum,o.companyName,o.haiouBinding?.sourceOrderNo,o.haiouBinding?.orderNo,o.haiou?.sourceOrderNo,o.haiou?.orderNo].some(value=>String(value||'').toLocaleLowerCase().includes(workspace.search.toLocaleLowerCase()));
  workspace.filteredOrders=()=>workspace.allOrders;
  workspace.applyOrders=updated=>{const byId=new Map((updated||[]).map(o=>[o.id,o]));workspace.allOrders=workspace.allOrders.map(o=>byId.get(o.id)||o);renderWorkspace(false);};
  function workspaceBusy(){return bindingCommitBusy||bindingPreviewBusy||writing||Boolean(P.staffPickerBusy)||Boolean(batch?.busy);}
  function syncBatchView(){batch?.updateVisible(visibleForecasts,{companyId:workspace.companyId,search:workspace.search,status:$('staff-filter').elements.namedItem('status').value,stage:workspace.stage,view:'orders'});}
  function renderWorkspaceCompanies(){
    for(const c of companies)companyNames.set(c.id,c.name+(c.enabled?'':'（已停用）'));
    for(const c of bindingCompanies)if(!companyNames.has(c.id))companyNames.set(c.id,c.name);
    for(const o of workspace.allOrders)if(!companyNames.has(o.companyId))companyNames.set(o.companyId,o.companyName);
    const options=Array.from(companyNames).sort((a,b)=>a[1].localeCompare(b[1],'zh-CN'));
    for(const id of ['workspace-company','company-filter']){const select=$(id);select.replaceChildren(el('option',{value:''},'全部公司'),...options.map(([value,name])=>el('option',{value},name)));select.value=workspace.companyId;}
    $('workspace-company').disabled=false;
  }
  function syncBindingCompany(){
    const select=$('batch-bind-company');select.value=bindingCompanies.some(c=>c.id===workspace.companyId)?workspace.companyId:'';
    bindingCompanyNote();
  }
  function changeWorkspaceCompany(id){
    if(workspaceBusy()){$('workspace-company').value=workspace.companyId;syncBindingCompany();return;}
    if(id===workspace.companyId)return;
    workspace.companyId=id;workspace.allOrders=[];workspace.pagination=emptyPagination();workspace.stats=null;$('company-filter').value=id;
    invalidateBindingPreview();$('batch-bind-file').value='';syncBindingCompany();
    document.dispatchEvent(new CustomEvent('peer-workspace-filter',{detail:{companyId:id,search:workspace.search}}));
    renderWorkspace(false);
    loadOrders().catch(error=>message('staff-message',error.message,true));
  }
  function switchStage(stage,focus=false,reload=true){
    if(!orderStages.includes(stage)||workspaceBusy())return;
    const changed=workspace.stage!==stage;workspace.stage=stage;
    for(const key of orderStages){const button=$('stage-'+key),active=key===stage;button.classList.toggle('active',active);button.setAttribute('aria-selected',String(active));button.tabIndex=active?0:-1;}
    $('stage-panel-all').hidden=!['all','unpacked','packed'].includes(stage);
    $('stage-panel-bound').hidden=stage!=='bound';
    syncBatchView();
    if(focus)$('stage-'+stage).focus();
    if(changed&&reload){workspace.pagination=emptyPagination();workspace.allOrders=[];renderWorkspace(false);loadOrders().catch(error=>message('staff-message',error.message,true));}
  }
  function detailButton(o,label='查看详情'){return el('button',{class:'text-button',disabled:Boolean(batch?.busy),onclick:e=>P.busy(e.currentTarget,()=>openOrder(o.id),'读取中…').catch(error=>message('staff-message',error.message,true))},label);}
  /* 列表行内的「编辑」：仅包裹预报可编，已取消不给编 */
  function editForecastButton(order) {
    if (!P.isParcel(order) || order.status === 'cancelled') return null;
    return el('button', {
      class: 'text-button',
      type: 'button',
      onclick: event => { event.stopPropagation(); openParcelEditDialog(order); }
    }, '编辑');
  }
  function staffOrderStatus(order) {
    const hasXY=order.sourceMode==='haiou'&&/^XY[0-9]+$/.test(order.haiouBinding?.sourceOrderNo||'');
    return hasXY&&['pending','checking'].includes(order.status)&&!order.actual&&!order.logistics?.label
      ? 'processing' : order.status;
  }
  function staffOrderBadge(order) {
    return staffOrderStatus(order)==='processing'
      ? el('span',{class:'badge status-checking'},'待处理') : P.orderBadge(order);
  }
  // v15.2.5：包裹预报（formVersion 2，OMS 手动预报 / Excel 批量预报）—— 走海鸥后台接口，员工逐步点：预报到海鸥 → 入库 → 集包
  function parcelListCell(o){const p=o.haiouParcel||{};return el('td',{},P.parcelBadge(p),p.orderNo?el('div',{},el('strong',{},p.orderNo)):null,el('div',{class:'small muted'},'海鸥ID '+(o.haiouCustomerId||'—')+(p.inStorageWeight!==null&&p.inStorageWeight!==undefined?' · 入库 '+P.number(p.inStorageWeight)+' kg':'')));}
  function parcelSection(order) {
    const p=order.haiouParcel||{stage:'not_forecast'},section=P.haiouParcel(order,true);
    if(!section)return null;
    if(order.status==='cancelled'){section.append(el('p',{class:'small muted'},'本票预报已取消，不再推进海鸥。'));return section;}
    const actions=el('div',{class:'form-actions parcel-actions'});
    if(p.canForecast)actions.append(el('button',{class:'button primary',type:'button',onclick:event=>parcelAction(order,'forecast',{orderIds:[order.id]},event.currentTarget,'正在预报到海鸥…')},p.stage==='forecast_failed'?'重新预报到海鸥':'预报到海鸥'));
    if(p.canInStorage){
      const form=el('div',{class:'form-grid parcel-in-storage'},P.field('入库实重 kg','weight',order.weight??'',{type:'number',min:'0.001',step:'any',required:true}),P.field('货位','location',order.location||'',{maxlength:50,required:true}),
        P.field('长 cm（选填）','length','',{type:'number',min:'0',step:'any',placeholder:'默认取打包箱'}),P.field('宽 cm（选填）','width','',{type:'number',min:'0',step:'any',placeholder:'默认取打包箱'}),P.field('高 cm（选填）','height','',{type:'number',min:'0',step:'any',placeholder:'默认取打包箱'}));
      section.append(el('h4',{},'到货入库（填实重和货位）'),form);
      actions.append(el('button',{class:'button primary',type:'button',onclick:event=>{
        const value=name=>form.querySelector('[name="'+name+'"]').value.trim(),item={orderId:order.id,weight:Number(value('weight')),location:value('location')};
        if(!value('weight')||!(item.weight>0)){detailError('请填写大于 0 的入库实重。');return;}
        if(!item.location){detailError('请填写货位。');return;}
        for(const key of ['length','width','height'])if(value(key))item[key]=Number(value(key));
        parcelAction(order,'in-storage',{items:[item]},event.currentTarget,'正在入库…');
      }},'入库到海鸥'));
    }
    if(p.stage!=='not_forecast')actions.append(el('button',{class:'button secondary',type:'button',onclick:event=>parcelAction(order,'refresh',{orderIds:[order.id]},event.currentTarget,'正在核对海鸥…')},'刷新海鸥状态'));
    if(actions.childElementCount)section.append(actions);
    if(p.canPack)section.append(el('p',{class:'small muted'},'已在海鸥入库。集包请回到列表，勾选同一海鸥ID、同运输线路、同收件地址的几票，点「集包…」。'));
    if(String(p.stage).endsWith('_unknown'))section.append(el('p',{class:'small muted'},'上一步提交海鸥的结果不明：请先点「刷新海鸥状态」按海鸥现状核对，系统不会自动重发。'));
    return section;
  }
  async function parcelAction(order,kind,body,button,label) {
    if(writing||batch?.busy)return;
    if(kind==='forecast'&&!confirm('把「'+order.reference+'」（快递单号 '+(order.expressNum||'—')+'）预报到海鸥？预报后本票锁定，同行不能再修改或取消。'))return;
    detailReadSequence++;writing=true;
    const controls=Array.from($('staff-order-dialog').querySelectorAll('button,input,select,textarea')).map(node=>[node,node.disabled]);controls.forEach(([node])=>{node.disabled=true;});
    const original=button.textContent;button.textContent=label;P.message($('detail-message'),label);
    try {
      const data=await api('/api/peer/staff/haiou-parcels/'+kind,{method:'POST',body});
      const result=(data.results||[]).find(row=>row.orderId===order.id),updated=(data.orders||[]).find(row=>row.id===order.id);
      if(updated)renderOrder(updated);
      const state=result?.state||'unknown';
      P.message($('detail-message'),result?.message||'已提交，请点「刷新海鸥状态」核对。',state==='failed'||state==='unknown');
      await loadOrders();
      if(embedded&&window.parent!==window)window.parent.postMessage({type:'xiayuan-peer-orders-changed'},location.origin);
    } catch(error) {detailError(error.message+(kind!=='refresh'&&(error.code==='haiou_unknown'||!error.status)?' 请先点「刷新海鸥状态」核对，别重复提交。':''));}
    finally {writing=false;if(button.isConnected)button.textContent=original;controls.forEach(([node,disabled])=>{if(node.isConnected)node.disabled=disabled;});}
  }
  function renderWorkspace(notifyPicker=true){
    const filtered=workspace.filteredOrders(),bound=filtered.filter(workspace.isBound),status=$('staff-filter').elements.namedItem('status').value;
    $('stage-count-bound').textContent=workspace.stats?.bound??bound.length;$('stage-count-all').textContent=workspace.stats?.all??filtered.length;
    $('stage-count-unpacked').textContent=workspace.stats?.unpacked??0;$('stage-count-packed').textContent=workspace.stats?.packed??0;
    $('staff-bound-list').replaceChildren(P.table(['客户参考号 / 公司','线路 / 原报箱数','海鸥 XY / TMS 主号','实测进度','最近更新','操作'],bound.map(o=>el('tr',{},el('td',{},el('strong',{},o.reference),el('div',{class:'small muted'},o.companyName)),el('td',{},P.routeName(o.routeId),el('div',{class:'small muted'},'原预报 '+o.totalPieces+' 箱')),el('td',{},el('strong',{},o.haiouBinding.sourceOrderNo),el('div',{class:'small muted'},o.haiouBinding.orderNo)),el('td',{},el('span',{class:'badge status-checking'},'待海鸥实测'),el('div',{class:'small muted'},o.haiouBinding.statusName||'')),el('td',{class:'small'},P.date(o.updatedAt)),el('td',{},detailButton(o)))),workspace.search?'没有匹配搜索条件的待实测预报。':'暂无已绑定且等待海鸥实测的预报。'));
    const all=filtered;
    visibleForecasts=all;syncBatchView();
    $('staff-order-list').replaceChildren(P.table([batch?.headerCheckbox()||'选择','客户参考号 / 公司','线路 / 品名','原预报箱数','海鸥 XY / 实际入库','当前状态','创建时间','操作'],all.map(o=>el('tr',{},el('td',{},batch?.rowCheckbox(o)||''),el('td',{},el('strong',{},o.reference),el('div',{class:'small muted'},o.companyName)),(P.isParcel(o)?el('td',{},o.expressLineName||'—',el('div',{class:'small muted'},'快递单号 '+(o.expressNum||'—'))):el('td',{},P.routeName(o.routeId),el('div',{class:'small muted'},o.product))),el('td',{},o.totalPieces),P.isParcel(o)?parcelListCell(o):el('td',{},o.haiou?el('strong',{},o.haiou.sourceOrderNo):null,o.haiou?el('div',{class:'small muted'},'TMS '+o.haiou.orderNo):null,el('div',{},o.sourceMode==='haiou'?(o.actual?o.actual.receivedPieces+' 箱已实测':o.haiouBinding?'待海鸥实测':haiouWorkflowLabel((haiouWorkflows.get(o.id)||o.haiouWorkflow)?.stage||'not_created')):(o.receivedPieces||0)+' 箱已入库'),el('div',{class:'small muted'},o.sourceMode==='haiou'?'海鸥自动模式':'历史人工模式')),el('td',{},staffOrderBadge(o)),el('td',{class:'small'},P.date(o.createdAt)),el('td',{},editForecastButton(o),detailButton(o,'详情')))), '暂无符合条件的预报。'));
    switchStage(workspace.stage,false,false);renderPagination();
    document.dispatchEvent(new CustomEvent('peer-workspace-orders',{detail:{orders:workspace.allOrders,companyId:workspace.companyId,search:workspace.search,reloadPicker:notifyPicker}}));
  }
  function bindingSignature() {
    const form=$('batch-bind-form'),file=form.elements.namedItem('file').files[0];
    return JSON.stringify([form.elements.namedItem('company_id').value,file?.name||'',file?.size||0,file?.lastModified||0]);
  }
  function invalidateBindingPreview(text='',error=false) {
    bindingSequence++; bindingPreview=null; $('batch-bind-preview').replaceChildren();
    message('batch-bind-message',text,error);
  }
  function bindingCompanyNote() {
    const company=bindingCompanies.find(c=>c.id===$('batch-bind-company').value);
    $('batch-bind-company-note').textContent=company?'海鸥客户 ID：'+company.haiou_customer_id+'。仅匹配该公司的客户参考号和海鸥主单。':'仅可选择已绑定海鸥客户 ID 和 TMS 代理商的启用公司。';
  }
  async function loadBindingCompanies() {
    if(bindingCommitBusy||bindingCompaniesBusy)return;
    bindingCompaniesBusy=true;bindingCompaniesReady=false;
    const seq=++bindingCompanySequence,select=$('batch-bind-company');
    try {
      const data=await api('/api/peer/staff/haiou-bind/companies');
      if(seq!==bindingCompanySequence)return;
      const selected=workspace.companyId;
      bindingCompanies=(data.companies||[]).filter(c=>c.enabled!==false&&c.id&&c.haiou_customer_id&&c.inventory_agent_id);
      invalidateBindingPreview();
      select.replaceChildren(el('option',{value:''},bindingCompanies.length?'请选择同行公司':'暂无可绑定的公司'),...bindingCompanies.map(c=>el('option',{value:c.id},c.name+' · '+c.haiou_customer_id)));
      if(bindingCompanies.some(c=>c.id===selected))select.value=selected;
      workspace.bindingCompanies=bindingCompanies;renderWorkspaceCompanies();
      bindingCompaniesReady=true;
      select.disabled=!bindingCompanies.length; $('batch-bind-preview-button').disabled=!bindingCompanies.length;
      bindingCompanyNote();
      if(!bindingCompanies.length)message('batch-bind-message','暂无可绑定的公司，请先由管理员配置公司的海鸥客户 ID 和 TMS 代理商。',true);
    }catch(error){if(seq===bindingCompanySequence){invalidateBindingPreview('读取可绑定公司失败：'+error.message,true);select.disabled=true;$('batch-bind-preview-button').disabled=true;}}
    finally{bindingCompaniesBusy=false;}
  }
  function renderBindingPreview(data,signature,companyId) {
    const target=$('batch-bind-preview'),rows=Array.isArray(data.rows)?data.rows:[],errors=Array.isArray(data.errors)?data.errors:[],summary=data.summary||{};
    target.replaceChildren();
    const total=Number(summary.total)||0,ready=Number(summary.ready)||0,already=Number(summary.alreadyBound)||0,errorCount=Number(summary.errors)||0;
    target.append(el('h3',{},'绑定前预览'),el('div',{class:'batch-bind-summary'},...[
      ['本批票数',total],['待绑定',ready],['已绑定同一配对',already],['需修正',errorCount]
    ].map(([label,value])=>el('span',{},label+' ',el('strong',{},value)))));
    if(errors.length)target.append(P.table(['行号','字段','问题'],errors.map(e=>el('tr',{},el('td',{},e.row||'文件'),el('td',{},e.field||'文件'),el('td',{},e.message||'请检查文件。')))));
    if(rows.length){const matchTable=P.table(['Excel 行号','客户参考号','海鸥 XY 主号','TMS 主号','预报箱数','海鸥状态','匹配结果'],rows.map(row=>{
      const label={ready:'可绑定',already_bound:'已绑定同一配对',error:'需修正'}[row.status]||'需修正';
      return el('tr',{class:row.status==='error'?'batch-bind-error-row':''},el('td',{},row.row||'—'),el('td',{},row.reference||'—'),el('td',{},row.sourceOrderNo||'—'),el('td',{},row.tmsOrderNo||'—'),el('td',{},row.totalPieces??'—'),el('td',{},row.haiouStatus||'—'),el('td',{},el('strong',{class:row.status==='error'?'batch-bind-error-label':''},label),...(row.messages||[]).map(text=>el('div',{class:'small muted'},text))));
    }));matchTable.classList.add('batch-bind-matches');target.append(matchTable);}
    const notIncluded=Number(summary.notIncluded)||0,notIncludedRows=Array.isArray(data.notIncludedRows)?data.notIncludedRows.slice(0,50):[];
    if(notIncluded){
      const notice=el('div',{class:'batch-bind-omissions'},el('p',{class:'notice'},'所选公司还有 '+notIncluded+' 票未包含在本批，请核对是否漏填；可继续分批处理。'));
      if(notIncludedRows.length)notice.append(el('details',{},el('summary',{},'查看未包含的预报（'+notIncludedRows.length+' 票'+(notIncluded>notIncludedRows.length?'，仅列前 50 票':'')+'）'),P.table(['客户参考号','预报箱数','当前状态'],notIncludedRows.map(row=>el('tr',{},el('td',{},row.reference),el('td',{},row.totalPieces),el('td',{},P.status(row.orderStatus)))))));
      target.append(notice);
    }
    const valid=Boolean(data.canCommit&&data.token&&errorCount===0&&errors.length===0&&rows.length>0&&!rows.some(row=>row.status==='error'));
    if(!valid){message('batch-bind-message','本批尚未绑定。请修正上述问题后重新上传校验；任一行有问题时，整批不能确认。',true);return;}
    if(!ready){message('batch-bind-message','本批 '+already+' 票已按相同对应关系全部绑定，无需重复提交。');return;}
    const startCount=Number(summary.startCheck)||0,actualCount=Number(summary.actualImports)||0;
    bindingPreview={token:data.token,companyId,signature,expiresAt:data.expiresAt};
    target.append(el('p',{class:'notice'},'确认时将锁定 '+startCount+' 票尚未开始集包的预报，同行将不能自行修改或取消。'+(actualCount?'其中 '+actualCount+' 票已有完整海鸥实测，将按现有流程同步入库。':'本批仅绑定号码，待海鸥完整实测同步后再入库。')+(already?' 已绑定相同配对的 '+already+' 票将跳过。':'')),el('p',{class:'small muted'},'预览有效至 '+P.date(data.expiresAt)+'。订单、公司配置或海鸥数据变化后需要重新校验。'));
    const confirm=el('button',{type:'button',class:'button primary',id:'batch-bind-confirm',onclick:()=>confirmBindingBatch(confirm)},'确认批量绑定 '+ready+' 票');
    target.append(el('div',{class:'form-actions'},confirm));
    message('batch-bind-message','匹配校验通过，尚未执行绑定。请核对每票对应关系后确认。');
  }
  async function previewBindingBatch() {
    if(bindingPreviewBusy||bindingCommitBusy||bindingCompaniesBusy||batch?.busy)return;
    invalidateBindingPreview();
    const form=$('batch-bind-form'),companyId=form.elements.namedItem('company_id').value,file=form.elements.namedItem('file').files[0];
    if(!bindingCompanies.some(c=>c.id===companyId)){message('batch-bind-message','请先选择已配置海鸥客户 ID 的同行公司。',true);return;}
    if(!file||!/\.xlsx$/i.test(file.name)){message('batch-bind-message','请选择 .xlsx 两列对照表。',true);return;}
    if(file.size>5*1024*1024){message('batch-bind-message','文件最大 5MB，请拆分后上传。',true);return;}
    const seq=bindingSequence,signature=bindingSignature(),body=new FormData(form);
    bindingPreviewBusy=true;
    try {
      await P.busy($('batch-bind-preview-button'),async()=>{
        message('batch-bind-message','正在检查公司归属、客户参考号和 XY 单号，尚未绑定任何订单…');
        const data=await api('/api/peer/staff/haiou-bind/preview',{method:'POST',body});
        if(seq!==bindingSequence||signature!==bindingSignature())return;
        renderBindingPreview(data,signature,companyId);
      },'正在校验…');
    }catch(error){if(seq===bindingSequence)invalidateBindingPreview(error.message,true);}
    finally{bindingPreviewBusy=false;$('batch-bind-preview-button').disabled=!bindingCompaniesReady||!bindingCompanies.length;}
  }
  async function confirmBindingBatch(button) {
    if(bindingCommitBusy||bindingPreviewBusy||batch?.busy)return;
    const snapshot=bindingPreview;
    if(!snapshot||snapshot.signature!==bindingSignature()||snapshot.companyId!==$('batch-bind-company').value){invalidateBindingPreview('公司或文件已变化，请重新上传校验。',true);return;}
    const expiry=Date.parse(snapshot.expiresAt);
    if(Number.isFinite(expiry)&&Date.now()>=expiry){invalidateBindingPreview('本次预览已过期，请重新上传校验。',true);return;}
    bindingCommitBusy=true;
    const controls=Array.from($('batch-bind-form').querySelectorAll('input,select,button')).map(node=>[node,node.disabled]);
    controls.forEach(([node])=>{node.disabled=true;});
    try {
      await P.busy(button,async()=>{
        message('batch-bind-message','正在整批确认，请勿重复提交…');
        const result=await api('/api/peer/staff/haiou-bind/commit',{method:'POST',body:{company_id:snapshot.companyId,token:snapshot.token}});
        const summary=result.summary||{};
        invalidateBindingPreview(); $('batch-bind-file').value='';
        const text='批量处理完成：新绑定 '+(Number(summary.bound)||0)+' 票，已绑定同一配对跳过 '+(Number(summary.alreadyBound)||0)+' 票。';
        message('batch-bind-message',text);
        $('batch-bind-preview').append(el('div',{class:'batch-bind-result'},el('h3',{},'本批已处理完成'),el('p',{},text),el('p',{class:'small muted'},'本次锁定预报 '+(Number(summary.started)||0)+' 票，已同步完整实测 '+(Number(summary.importedActual)||0)+' 票。其余已绑定订单等待后续海鸥实测同步。')));
        if(embedded&&window.parent!==window)window.parent.postMessage({type:'xiayuan-peer-orders-changed'},location.origin);
        try {await loadOrders();if(currentOrder&&$('staff-order-dialog').open)await openOrder(currentOrder.id);}
        catch(error){message('staff-message','批量绑定已完成，列表刷新失败，请点击刷新：'+error.message,true);}
      },'正在批量绑定…');
    }catch(error){invalidateBindingPreview('未能确认本批处理完成：'+error.message+' 请刷新订单并重新上传校验；已成功绑定的相同配对会跳过，不会重复入库。',true);}
    finally{bindingCommitBusy=false;controls.forEach(([node,disabled])=>{if(node.isConnected)node.disabled=disabled;});}
  }
  function renderPagination(){
    const page=workspace.pagination;
    for(const id of ['staff-order-pagination','staff-bound-pagination'])$(id).replaceChildren(
      el('span',{class:'small muted'},'第 '+page.page+' / '+Math.max(1,page.pages)+' 页 · 共 '+page.total+' 票'),
      el('div',{class:'row-actions'},el('button',{type:'button',class:'button secondary',disabled:ordersLoading||!page.hasPrevious,onclick:()=>changeOrderPage(page.page-1)},'上一页'),el('button',{type:'button',class:'button secondary',disabled:ordersLoading||!page.hasNext,onclick:()=>changeOrderPage(page.page+1)},'下一页')));
  }
  function resetOrderPage(){workspace.pagination=emptyPagination();workspace.stats=null;workspace.allOrders=[];filterSequence++;renderWorkspace(false);}
  function changeOrderPage(page){if(workspaceBusy()||ordersLoading||page<1)return;workspace.pagination.page=page;workspace.allOrders=[];renderWorkspace(false);loadOrders(false).catch(error=>message('staff-message',error.message,true));}
  async function loadOrders(notifyPicker = true) {
    clearTimeout(searchTimer);searchTimer=null;
    const seq=++filterSequence,id=workspace.companyId,stage=workspace.stage,search=workspace.search;
    const query=new URLSearchParams({view:'list',page:String(workspace.pagination.page),page_size:'50',stage});
    if(id)query.set('company_id',id);if(search)query.set('search',search);
    const status=$('staff-filter').elements.namedItem('status').value;if(stage==='all'&&status)query.set('status',status);
    ordersLoading=true;renderPagination();
    try{
      const data=await api('/api/peer/staff/orders?'+query);
      if(seq!==filterSequence||id!==workspace.companyId||stage!==workspace.stage||search!==workspace.search)return;
      workspace.allOrders=data.orders||[];workspace.pagination=data.pagination||{...emptyPagination(),total:workspace.allOrders.length,pages:workspace.allOrders.length?1:0};workspace.stats=data.stats||null;
      for(const company of data.companies||[])companyNames.set(company.id,company.name+(company.enabled?'':'（已停用）'));
      renderWorkspaceCompanies();renderWorkspace(notifyPicker);
    }finally{if(seq===filterSequence){ordersLoading=false;renderPagination();}}
  }
  document.addEventListener('peer-picker-bound',()=>{invalidateBindingPreview('下拉绑定已更新，请重新上传校验 Excel 对应关系。');loadOrders(false).catch(error=>message('staff-message',error.message,true));});
  document.addEventListener('peer-picker-cache-updated',()=>invalidateBindingPreview('海鸥候选已刷新，请重新上传校验 Excel 对应关系。'));
  document.addEventListener('peer-open-order',event=>{if(event.detail?.orderId)openOrder(event.detail.orderId).catch(error=>message('staff-message',error.message,true));});
  document.addEventListener('peer-workspace-company',event=>changeWorkspaceCompany(event.detail?.companyId||''));
  async function openOrder(id) {if(batch?.busy)return;const sequence=++detailReadSequence,{order}=await api('/api/peer/staff/orders/'+encodeURIComponent(id));if(sequence===detailReadSequence)renderOrder(order);}
  function detailHasDraft(dialog) {
    return detailDraftDirty||Array.from(dialog.querySelectorAll('.publish-editor input,.publish-editor textarea')).some(input=>input.value.trim());
  }
  async function pollOpenBoundOrder() {
    const dialog=$('staff-order-dialog'),order=currentOrder;
    if(detailPollBusy||writing||batch?.busy||document.hidden||!dialog.open||!order?.haiouBinding||order.sourceMode!=='haiou'||order.status==='cancelled')return;
    const sequence=detailReadSequence;
    detailPollBusy=true;
    try {
      const data=await api('/api/peer/staff/orders/'+encodeURIComponent(order.id));
      if(sequence!==detailReadSequence||writing||batch?.busy||document.hidden||!dialog.open||currentOrder?.id!==order.id)return;
      if(JSON.stringify([order.version,order.haiouBinding,order.actual,order.logistics])===JSON.stringify([data.order.version,data.order.haiouBinding,data.order.actual,data.order.logistics]))return;
      if(detailHasDraft(dialog)) {P.message($('detail-message'),'后台已更新，点击“刷新此票”查看。当前未保存的物流进度已保留。');return;}
      renderOrder(data.order);
      P.message($('detail-message'),data.order.logistics?.label?'后台进度已更新：'+data.order.logistics.label+'。':data.order.actual?'后台已回填海鸥实测并自动入库，客户原始预报已保留。':'已显示后台更新的海鸥状态，继续等待完整实测资料。');
      workspace.applyOrders([data.order]);
      await loadOrders(false);
    }catch(_) {
      // A failed background read leaves the current detail and any drafts intact.
    }finally {detailPollBusy=false;}
  }
  function detailError(text) {const target=$('detail-message');if(target)P.message(target,text,true);}
  async function writeOrder(path,body) {
    if(writing||batch?.busy)return;
    detailReadSequence++;
    writing=true; const controls=Array.from($('staff-order-dialog').querySelectorAll('button,input,select,textarea')).map(node=>[node,node.disabled]);controls.forEach(([node])=>{node.disabled=true;});
    P.message($('detail-message'),'正在保存，请稍候…');
    try {const {order}=await api(path,{method:'POST',body:{version:currentOrder.version,...body}});renderOrder(order);P.message($('detail-message'),'操作已保存。');await loadOrders();if(embedded&&window.parent!==window)window.parent.postMessage({type:'xiayuan-peer-orders-changed'},location.origin);}
    catch(error) {detailError(error.message+(error.status===409?' 请点击“刷新此票”后核对最新资料。':''));}
    finally {writing=false;controls.forEach(([node,disabled])=>{if(node.isConnected)node.disabled=disabled;});}
  }
  async function syncCurrentOrder(order,button) {
    if(writing||batch?.busy||order.sourceMode!=='haiou'||!order.haiouBinding||order.status==='cancelled')return;
    const sequence=++detailReadSequence,dialog=$('staff-order-dialog'),isCurrent=()=>dialog.open&&currentOrder?.id===order.id&&sequence===detailReadSequence;
    const controls=Array.from(dialog.querySelectorAll('button:not([data-close-dialog]),input,select,textarea')).map(node=>[node,node.disabled]);
    const originalLabel=button.textContent;
    writing=true;controls.forEach(([node])=>{node.disabled=true;});button.textContent='正在同步本票…';
    P.message($('detail-message'),'正在读取本票海鸥状态及逐箱实测资料…');
    try {
      const data=await api('/api/peer/staff/orders/'+encodeURIComponent(order.id)+'/haiou-sync',{method:'POST',body:{version:order.version}});
      const result=data.sync||{},text=(result.message||'本票同步已完成。')+(result.checkedAt?' 核对时间：'+P.date(result.checkedAt)+'。':'');
      if(isCurrent()) {renderOrder(data.order);P.message($('detail-message'),text,result.state==='skipped_loaded');}
      else message('staff-message',order.reference+'：'+text,result.state==='skipped_loaded');
      workspace.applyOrders([data.order]);
      try {await loadOrders(false);}catch(error){message('staff-message','本票同步已完成，工作区列表刷新失败：'+error.message,true);}
      if(embedded&&window.parent!==window)window.parent.postMessage({type:'xiayuan-peer-orders-changed'},location.origin);
    }catch(error) {
      const text=error.message+(error.status===409?' 请点击“刷新此票”后核对最新资料。':'');
      if(isCurrent())detailError(text);else message('staff-message',order.reference+'：'+text,true);
    }finally {
      writing=false;controls.forEach(([node,disabled])=>{if(node.isConnected)node.disabled=disabled;});
      if(button.isConnected)button.textContent=originalLabel;
    }
  }
  function pieceCard(order,piece) {
    const card=el('div',{class:'receipt-card'},el('div',{class:'section-title compact'},el('h4',{},'第 '+piece.sequence+' 箱'),el('span',{class:'badge '+(piece.received?'status-received':'status-pending')},piece.received?'已确认入库':'待到货')),el('p',{class:'small muted'},piece.weight===null||piece.weight===undefined?'原预报：未填写箱型明细（按总件数计第 '+piece.sequence+' 箱）':'原预报：'+P.number(piece.weight)+' kg · '+[piece.length,piece.width,piece.height].map(P.number).join(' × ')+' cm'));
    if(piece.received&&piece.actual) {card.append(P.kv([['实测重 / 尺',P.number(piece.actual.weight)+' kg · '+[piece.actual.length,piece.actual.width,piece.actual.height].map(P.number).join(' × ')+' cm'],['库位',piece.actual.location],['入库时间',P.date(piece.actual.receivedAt)],['库存记录',piece.inventoryItemId]]));return card;}
    if(!order.reviewStartedAt||order.status==='cancelled') {card.append(el('p',{class:'muted small'},order.status==='cancelled'?'已取消的预报不能入库。':'开始核对后逐箱登记实测数据。'));return card;}
    const form=el('form',{class:'receipt-form'});
    form.append(el('div',{class:'receipt-fields'},...['weight','length','width','height'].map((key,i)=>P.field(['实重 kg','长 cm','宽 cm','高 cm'][i],key,'',{required:true,type:'number',min:'0.001',max:'100000',step:'any'})),P.field('库位','location','',{maxlength:200})),el('button',{class:'button primary',type:'submit'},'确认此箱入库'));
    form.addEventListener('submit',event=>{event.preventDefault();const data={};['weight','length','width','height'].forEach(key=>data[key]=Number(form.elements.namedItem(key).value));data.location=form.elements.namedItem('location').value.trim();writeOrder('/api/peer/staff/orders/'+encodeURIComponent(order.id)+'/pieces/'+encodeURIComponent(piece.id)+'/receive',data);});
    card.append(form);return card;
  }
  /* ===== 编辑包裹预报（只允许改预报资料，海鸥单号与实测资料只读） ===== */
  const FORECAST_WAREHOUSES = ['青田仓', '深圳仓', '新疆仓', '福永仓'];
  function buildParcelEditForm(order, opts) {
    opts = opts || {};
    const fail = text => (opts.error ? opts.error(text) : detailError(text));
    const form = el('form', { class: 'form-grid parcel-edit-form' });
    const selectField = (label, name, options, value, required) => {
      const wrap = P.field(label, name, '', { tag: 'select', required: !!required });
      const sel = wrap.querySelector('select');
      options.forEach(o => sel.append(el('option', { value: o.value }, o.label)));
      sel.value = value || '';
      return wrap;
    };
    const textField = (label, name, value, attrs) => P.field(label, name, value == null ? '' : String(value), attrs || {});

    form.append(
      selectField('运输线路', 'routeId', P.routes.map(r => ({ value: r.id, label: r.name })), order.routeId, true),
      textField('目的地', 'destination', order.destination),
      textField('目的地编码', 'destinationCode', order.destinationCode, { maxlength: 2, placeholder: '如 FR' }),
      selectField('入库仓', 'warehouse', FORECAST_WAREHOUSES.map(w => ({ value: w, label: w })), order.warehouse, true),
      textField('收件人名称', 'recipient', order.recipient, { required: true }),
      textField('收件人公司', 'recipientCompany', order.recipientCompany),
      textField('收件人电话', 'phone', order.phone, { required: true }),
      textField('收件人邮箱', 'recipientEmail', order.recipientEmail, { type: 'email' }),
      textField('收件人邮编', 'recipientPostalCode', order.recipientPostalCode),
      textField('收件人城市', 'city', order.city),
      textField('收件人省州', 'province', order.province),
      textField('收件人地址', 'address', order.address, { required: true }),
      textField('门牌号', 'houseNumber', order.houseNumber),
      textField('备注', 'notes', order.notes, { maxlength: 200 })
    );

    form.append(el('div', { class: 'form-actions', style: 'grid-column: 1 / -1' },
      el('button', { class: 'button primary', type: 'submit' }, '保存预报'),
      el('button', {
        class: 'button secondary', type: 'button',
        onclick: event => { event.preventDefault(); if (opts.onCancel) opts.onCancel(); else form.dispatchEvent(new CustomEvent('parcel-edit-cancel')); }
      }, '取消')
    ));

    form.addEventListener('submit', event => {
      event.preventDefault();
      const val = name => String((event.currentTarget.elements.namedItem(name) || {}).value || '').trim();
      if (!val('routeId')) return fail('请选择运输线路。');
      if (!val('recipient')) return fail('请填写收件人名称。');
      if (!val('phone')) return fail('请填写收件人电话。');
      if (!val('address')) return fail('请填写收件人地址。');
      const payload = {
        routeId: val('routeId'),
        destination: val('destination'),
        destinationCode: val('destinationCode').toUpperCase(),
        warehouse: val('warehouse'),
        recipient: val('recipient'),
        recipientCompany: val('recipientCompany'),
        phone: val('phone'),
        recipientEmail: val('recipientEmail'),
        recipientPostalCode: val('recipientPostalCode'),
        city: val('city'),
        province: val('province'),
        address: val('address'),
        houseNumber: val('houseNumber'),
        notes: val('notes')
      };
      if (opts.onSubmit) return opts.onSubmit(payload, form);
      writeOrder('/api/peer/staff/orders/' + encodeURIComponent(order.id) + '/forecast', payload);
    });
    return form;
  }

  /* 独立的「编辑预报」弹框：列表操作列与详情页共用 */
  function openParcelEditDialog(order) {
    const dialog = document.getElementById('parcel-edit-dialog');
    if (!dialog || !P.isParcel(order)) return;
    const wrap = el('div', {});
    const notice = el('p', { class: 'message', role: 'status', hidden: true });
    const form = buildParcelEditForm(order, {
      error: text => { notice.hidden = false; notice.classList.add('error'); notice.textContent = text; },
      onCancel: () => dialog.close(),
      onSubmit: async payload => {
        const submit = form.querySelector('button[type="submit"]');
        const label = submit.textContent;
        submit.disabled = true; submit.textContent = '正在保存…';
        notice.hidden = true;
        try {
          await api('/api/peer/staff/orders/' + encodeURIComponent(order.id) + '/forecast', {
            method: 'POST',
            body: Object.assign({ version: order.version }, payload)
          });
          dialog.close();
          await loadOrders(false);
          message('staff-message', '「' + order.reference + '」的包裹预报已更新。');
        } catch (error) {
          notice.hidden = false;
          notice.classList.add('error');
          notice.textContent = error.message;
          submit.disabled = false;
          submit.textContent = label;
        }
      }
    });
    wrap.append(
      notice,
      form
    );
    P.openDialog(dialog, '编辑包裹预报', wrap);
  }

  /* 「编辑预报」按钮：挂在包裹预报标题栏，点击打开独立弹框 */
  function attachParcelEditor(order, section) {
    if (!section || !P.isParcel(order) || order.status === 'cancelled') return;
    let title = section.querySelector('.section-title');
    if (!title) {
      const head = section.querySelector('h3');
      if (!head) return;
      title = el('div', { class: 'section-title' });
      section.insertBefore(title, head);
      title.append(head);
    }
    title.append(el('button', {
      class: 'button secondary', type: 'button',
      onclick: () => openParcelEditDialog(order)
    }, '编辑预报'));
  }

  /* 预报与实测对照：预报值取 boxes，实测值取 actual.pieces，逐项并列 */
  function parcelWeightsOf(order) {
    const boxes = Array.isArray(order.boxes) ? order.boxes : [];
    const actuals = (order.actual && order.actual.pieces) || [];
    const sum = (arr, fn) => arr.reduce((a, x) => a + (Number(fn(x)) || 0), 0);
    const vol = r => (Number(r.length) || 0) * (Number(r.width) || 0) * (Number(r.height) || 0) / 6000;
    const f = arr => {
      const w = sum(arr, x => x.weight), v = sum(arr, x => vol(x));
      return { w: Math.round(w * 100) / 100, v: Math.round(v * 100) / 100, ch: Math.round(Math.max(w, v) * 100) / 100 };
    };
    return { plan: f(boxes), real: f(actuals) };
  }
  function parcelCompareSection(order) {
    if (!Array.isArray(order.boxes) || !order.boxes.length || !order.actual) return null;
    const w = parcelWeightsOf(order);
    const val = v => v === null || v === undefined || !v ? '—' : P.number(v);
    return el('section', { class: 'detail-section' },
      el('div', { class: 'section-title' }, el('h3', {}, '预报与实测对照'), el('span', { class: 'badge status-received' }, '实测已同步')),
      P.table(['项目', '预报（原始）', '实测（海鸥）'], [
        el('tr', {}, el('td', {}, '总实重 kg'), el('td', {}, val(w.plan.w)), el('td', {}, val(w.real.w))),
        el('tr', {}, el('td', {}, '总体积重 kg'), el('td', {}, val(w.plan.v)), el('td', {}, val(w.real.v))),
        el('tr', {}, el('td', {}, '计费重 kg'), el('td', {}, val(w.plan.ch)), el('td', {}, val(w.real.ch)))
      ]),
      el('p', { class: 'small muted' }, '差异不影响已发布给同行的预报；如需以实测为准开单，按实际入仓明细计费。')
    );
  }
  /* 实测扫描明细：仓库逐箱扫描记录 */
  function parcelScanSection(order) {
    const actuals = (order.actual && order.actual.pieces) || [];
    if (!actuals.length) return null;
    return el('section', { class: 'detail-section' },
      el('div', { class: 'section-title' }, el('h3', {}, '实测扫描明细'), el('span', { class: 'badge status-received' }, '已同步')),
      P.table(['箱序', '箱号', '实重 kg', '长 × 宽 × 高 cm', '体积重 kg'],
        actuals.map(p => el('tr', {},
          el('td', {}, p.sequence),
          el('td', {}, p.boxNo || p.sourceBoxNo || '—'),
          el('td', {}, P.number(p.weight)),
          el('td', {}, [p.length, p.width, p.height].map(P.number).join(' × ')),
          el('td', {}, P.number(Math.round((Number(p.length) || 0) * (Number(p.width) || 0) * (Number(p.height) || 0) / 6000 * 100) / 100))
        ))),
      el('p', { class: 'small muted' }, '以上为仓库实际扫描记录，每箱独立提交；未扫描箱次不计入实测。')
    );
  }
  function staffActual(order) {
    const actual=order.actual;
    if(!actual)return null;
    return el('section',{class:'detail-section actual-section'},el('div',{class:'section-title'},el('h3',{},'海鸥实际入仓明细'),el('span',{class:'badge status-received'},'同步生成')),el('p',{class:'small muted'},'以下为海鸥实际收货资料，与原始预报分别保存。两表箱数和箱序独立，不作逐箱硬配。'),P.kv([
      ['实际总箱数',actual.totalPieces],['已入库箱数',actual.receivedPieces],['实际总重量 kg',P.number((actual.pieces||[]).reduce((sum,p)=>sum+Number(p.weight||0),0))]
    ]),P.table(['海鸥箱序','原始 XY 分箱号','TMS 分箱号','实重 kg','实测尺寸 cm','体积 m³'],(actual.pieces||[]).map(p=>el('tr',{},el('td',{},p.sequence),el('td',{},p.sourceBoxNo),el('td',{},p.boxNo),el('td',{},P.number(p.weight)),el('td',{},[p.length,p.width,p.height].map(P.number).join(' × ')),el('td',{},P.number(p.volume))))));
  }
  function haiouWorkflowLabel(stage) {
    return {not_created:'待创建预录单',create_rejected:'预录创建被拒绝，可核对后重试',create_unknown:'创建结果待核实',awaiting_inbound:'待提交本票入库',ready_to_pack:'已全部入库，可集包',pack_rejected:'集包被拒绝，可核对后重试',pack_unknown:'集包结果待核实',binding_pending:'XY 已生成，等待关联',bound:'XY 已生成并关联',blocked:'当前不能操作'}[stage]||'待核对';
  }
  function inboundAttemptLabel(piece) {
    const state=piece?.inboundAttempt?.state;
    if(piece?.inbound||Number(piece?.status)>=2)return piece.measurementSource==='placeholder'?'已入库 · 占位（非实测）':'已入库 · 上游资料';
    return {pending:'入库处理中，请刷新',unknown:'入库结果待核实',succeeded:'已提交，等待刷新确认',rejected:'上次入库被拒绝'}[state]||'待入库';
  }
  function canEditInboundPiece(piece) {
    return Boolean(piece?.id)&&Number(piece.status)===1&&!piece.inbound&&(!piece.inboundAttempt?.state||piece.inboundAttempt.state==='rejected');
  }
  function haiouInboundSection(order,value,boxRefs) {
    const packages=Array.isArray(value.packages)?value.packages:[],hasXY=Boolean(value.xyNo||order.haiouBinding?.sourceOrderNo);
    const allowed=Boolean(value.preRecordNo)&&!hasXY&&order.status!=='cancelled'&&value.mode!=='unconfigured'
      &&value.canInbound===true&&!['create_unknown','pack_unknown','binding_pending','blocked'].includes(value.stage);
    let drafts=haiouInboundDrafts.get(order.id);
    if(!drafts){drafts=new Map();haiouInboundDrafts.set(order.id,drafts);}
    const form=el('form',{class:'haiou-inbound-form','data-haiou-inbound':true});
    const hasPlaceholder=packages.some(piece=>piece.measurementSource==='placeholder'),showPlaceholder=value.canInbound===true||hasPlaceholder;
    form.append(el('h4',{},showPlaceholder?'TMS 入库 · 占位数据':'本票海鸥入库资料'),el('p',{class:showPlaceholder?'notice inbound-placeholder-note':'small muted',role:'note'},showPlaceholder?'重量、长宽高和货位默认均为 1，仅用于海鸥入库和后续集包，属于“入库占位数据”，不是仓库实测。海鸥完成打包后，再同步真实量重；客户原始预报保持不变。':'以下为本票海鸥入库资料，仅供查看。客户原始预报单独保留。'));
    const editable=[],rows=boxRefs.map(reference=>{
      const piece=packages.find(item=>item.reference===reference),canEdit=allowed&&canEditInboundPiece(piece),id=String(piece?.id||'');
      let draft=drafts.get(id);
      if(canEdit&&!draft){draft={selected:true,weight:'1',length:'1',width:'1',height:'1',location:'1'};drafts.set(id,draft);}
      const checkbox=canEdit?el('input',{type:'checkbox',checked:draft.selected,disabled:writing,'aria-label':'提交 '+reference+' 的占位入库',onchange:event=>{draft.selected=event.currentTarget.checked;updateSubmit();}}):null;
      const status=piece?inboundAttemptLabel(piece):'请先刷新读取本票包裹';
      const statusCell=el('td',{},el('span',{class:'inbound-box-state'+(piece?.measurementSource==='placeholder'?' is-placeholder':'')},status));
      if(piece?.inboundAttempt?.error)statusCell.append(el('div',{class:'small inbound-box-error'},piece.inboundAttempt.error));
      const row=el('tr',{'data-inbound-package':id},el('td',{},checkbox||'—'),el('td',{},el('strong',{},reference)),statusCell);
      const inputs={};
      for(const [key,label] of [['weight','重量 kg'],['length','长 cm'],['width','宽 cm'],['height','高 cm'],['location','货位']]){
        if(canEdit){
          const input=el('input',{name:'inbound-'+id+'-'+key,value:draft[key],required:true,disabled:writing,
            ...(key==='location'?{type:'text',maxlength:100}:{type:'number',min:'0.001',max:'100000',step:'any',inputmode:'decimal'}),
            'aria-label':reference+' · '+label+'（入库占位）',oninput:event=>{draft[key]=event.currentTarget.value;}});
          inputs[key]=input;row.append(el('td',{},input));
        }else{
          const raw=piece?.[key],display=raw===null||raw===undefined||raw===''?'—':key==='location'?String(raw):P.number(raw);
          row.append(el('td',{class:'inbound-readonly'},display));
        }
      }
      if(canEdit)editable.push({id,reference,draft,inputs,checkbox});
      return row;
    });
    const table=P.table(['提交','客户分箱号 / 海鸥快递单号','本箱入库状态','入库重量 kg','长 cm','宽 cm','高 cm','货位'],rows);
    table.classList.add('inbound-entry-table');form.append(table);
    const submit=el('button',{type:'submit',class:'button primary','data-haiou-action':'inbound',disabled:true},'提交本票占位入库');
    const summary=el('span',{class:'small muted','data-inbound-selection':true});
    function updateSubmit(){
      const count=editable.filter(item=>item.draft.selected).length;
      const allInbound=packages.length>0&&packages.length===boxRefs.length&&packages.every(piece=>piece.inbound||Number(piece.status)>=2);
      for(const item of editable)for(const input of Object.values(item.inputs))input.disabled=writing||!item.draft.selected;
      submit.disabled=writing||!allowed||count===0;
      submit.textContent=count?'提交所选 '+count+' 箱占位入库':'提交本票占位入库';
      summary.textContent=editable.length?'已选 '+count+' / '+editable.length+' 箱；已入库箱不会再次提交。':hasXY?'本票已生成并关联 XY，入库资料仅供查看。':allInbound?(hasPlaceholder?'本票全部箱件已确认占位入库，可继续集包。':'本票全部箱件已确认入库，可继续集包。'):packages.some(piece=>['pending','unknown','succeeded'].includes(piece.inboundAttempt?.state))?'请点击“刷新海鸥入库与建单状态”核实已提交的箱件。':'本票当前没有可提交的未入库箱，请刷新核对。';
    }
    updateSubmit();
    if(editable.length)form.append(el('div',{class:'form-actions inbound-submit-actions'},submit,summary));
    else form.append(el('p',{class:'small muted'},summary.textContent));
    form.addEventListener('submit',event=>{
      event.preventDefault();
      if(writing||!allowed)return;
      const selected=editable.filter(item=>item.draft.selected);
      if(!selected.length)return;
      const payload=[];
      for(const item of selected){
        const parcel={id:item.id};
        for(const key of ['weight','length','width','height']){
          const input=item.inputs[key],raw=input.value.trim(),number=Number(raw);
          if(!raw||!Number.isFinite(number)||number<0.001||number>100000){
            input.setCustomValidity('请填写大于等于 0.001、且不超过 100000 的占位数值。');input.reportValidity();input.focus();return;
          }
          input.setCustomValidity('');parcel[key]=number;
        }
        parcel.location=item.inputs.location.value.trim();
        if(!parcel.location){item.inputs.location.setCustomValidity('请填写本箱货位，默认可用 1。');item.inputs.location.reportValidity();item.inputs.location.focus();return;}
        item.inputs.location.setCustomValidity('');payload.push(parcel);
      }
      runHaiouWorkflowAction(order,'haiou-inbound',submit,{packages:payload});
    });
    for(const input of form.querySelectorAll('input'))input.addEventListener('input',()=>input.setCustomValidity(''));
    return form;
  }
  function renderHaiouWorkflow(order,workflow,target) {
    const value=workflow||{},packages=Array.isArray(value.packages)?value.packages:[],refs=Array.isArray(value.boxRefs)?value.boxRefs:[];
    const packageCount=Number(value.packageCount)||Number(order.totalPieces)||refs.length,inboundCount=Number(value.inboundCount)||0;
    const hasXY=Boolean(value.xyNo||order.haiouBinding?.sourceOrderNo),hasYL=Boolean(value.preRecordNo);
    const create=el('button',{type:'button',class:'button primary','data-haiou-action':'create',disabled:!value.canCreate||writing,onclick:event=>runHaiouWorkflowAction(order,'haiou-prerecord',event.currentTarget)},'一键创建海鸥预录单');
    const pack=el('button',{type:'button',class:'button primary','data-haiou-action':'pack',disabled:!value.canPack||writing,onclick:event=>runHaiouWorkflowAction(order,'haiou-pack',event.currentTarget)},'一键集包生成XY');
    const refresh=el('button',{type:'button',class:'button secondary','data-haiou-action':'refresh',disabled:!value.canRefresh||writing,onclick:event=>runHaiouWorkflowAction(order,'haiou-workflow/refresh',event.currentTarget)},'刷新海鸥入库与建单状态');
    target.replaceChildren(el('div',{class:'section-title'},el('div',{},el('h3',{},'海鸥预录与集包'),el('p',{class:'small muted'},'仅处理本票 '+order.reference+' · '+packageCount+' 箱，生成的 XY 自动关联回本票预报。')),el('span',{class:'badge '+(hasXY?'status-received':value.stage==='blocked'?'status-cancelled':'status-checking')},haiouWorkflowLabel(value.stage))));
    if(value.mode==='demo')target.append(el('p',{class:'notice outbound-demo',role:'note'},'本地模拟接口演练，不会写入真实海鸥。下方 YL、XY 和入库状态均为测试数据。'));
    const inboundStep=packages.some(piece=>piece.measurementSource==='placeholder')||value.canInbound===true?'TMS 占位入库':'包裹入库';
    target.append(el('ol',{class:'outbound-steps','aria-label':'本票海鸥处理步骤'},el('li',{class:hasYL?'complete':''},el('b',{},'1'),el('span',{},'TMS 创建预录单')),el('li',{class:packageCount>0&&inboundCount>=packageCount?'complete':''},el('b',{},'2'),el('span',{},inboundStep)),el('li',{class:hasXY?'complete':''},el('b',{},'3'),el('span',{},'TMS 集包并关联 XY'))),P.kv([
      ['客户参考号',order.reference],['预录单号',value.preRecordNo||'尚未创建'],['XY 主单号',value.xyNo||order.haiouBinding?.sourceOrderNo||'尚未生成'],
      ['预报线路',P.routeName(order.routeId)],['海鸥入库进度',hasYL?inboundCount+' / '+packageCount+' 箱':'待创建预录单'],['关联结果',hasXY?(order.haiouBinding?'已自动关联本票':'等待完成本票关联'):'生成 XY 后自动关联']
    ]));
    const boxRefs=refs.length?refs:order.pieces?.map((piece,index)=>P.customerBoxReference(order.reference,piece.sequence||index+1,order.totalPieces))||[];
    if(boxRefs.length&&hasYL)target.append(haiouInboundSection(order,value,boxRefs));
    else if(boxRefs.length)target.append(P.table(['客户分箱号 / 海鸥快递单号','海鸥包裹状态','入库资料'],boxRefs.map(reference=>{
      const piece=packages.find(p=>p.reference===reference),hasMeasurements=piece?.inbound&&Number(piece.weight)>0;
      const measures=hasMeasurements?P.number(piece.weight)+' kg'+([piece.length,piece.width,piece.height].every(v=>Number(v)>0)?' · '+[piece.length,piece.width,piece.height].map(P.number).join(' × ')+' cm':''):(piece?.inbound?'已入库，待实测':'待海鸥入库');
      return el('tr',{},el('td',{},reference),el('td',{},piece?.statusName||(piece?.inbound?'已入库':hasYL?'待海鸥入库':'尚未创建')),el('td',{},measures));
    })));
    if(value.reason)target.append(el('p',{class:'notice outbound-reason',role:'status'},value.reason));
    if(!hasXY&&order.status!=='cancelled')target.append(el('p',{class:'small muted'},hasYL?(value.canInbound===true?'可在上方填写本票未入库箱的占位数据并提交，也可由员工在海鸥操作后刷新。全部包裹入库且符合要求后，再点击“一键集包生成XY”。':'当前入库资料只读，请刷新核对本票状态。全部包裹入库且符合要求后，可点击“一键集包生成XY”。'):'创建预录单会锁定本票预报，客户原始预报继续保留；客户参考号将作为快递单号，单件不追加 -1，多件按 -1、-2 编号。'));
    target.append(el('div',{class:'form-actions outbound-actions'},create,pack,refresh));
    if(!value.canCreate)create.setAttribute('aria-describedby','haiou-workflow-action-hint');
    if(!value.canPack)pack.setAttribute('aria-describedby','haiou-workflow-action-hint');
    target.append(el('p',{id:'haiou-workflow-action-hint',class:'small muted'},hasXY?'本票已生成 XY，请查看下方主单关联；重复操作不会另建一票。':value.mode==='unconfigured'?'请先配置海鸥接口授权，以及本公司的仓库和线路对应关系。':value.stage==='create_unknown'||value.stage==='pack_unknown'?'上次提交结果尚未确认，请先刷新核实，不要重复创建。':value.stage==='create_rejected'||value.stage==='pack_rejected'?'海鸥已明确拒绝上次请求，未生成对应新单。请核对上方原因并修正资料或授权，再手动点击相应按钮；系统不会自动重试。':!hasYL?'先创建预录单，再填写本票占位入库数据，全部入库后集包。':!value.canPack?'本票尚未满足集包条件，请核对上方说明后刷新。':'本次仅集包本票的 '+packageCount+' 箱，不会合并其他预报。'));
  }
  async function loadHaiouWorkflow(order,target,sequence) {
    try {
      const data=await api('/api/peer/staff/orders/'+encodeURIComponent(order.id)+'/haiou-workflow');
      if(sequence!==detailReadSequence||currentOrder?.id!==order.id||!target.isConnected)return;
      haiouWorkflows.set(order.id,data.workflow||{});renderHaiouWorkflow(order,data.workflow,target);renderWorkspace(false);
    }catch(error) {
      if(sequence!==detailReadSequence||currentOrder?.id!==order.id||!target.isConnected)return;
      target.replaceChildren(el('h3',{},'海鸥预录与集包'),el('p',{class:'message error',role:'alert'},'无法读取本票预录与集包状态：'+error.message),el('button',{type:'button',class:'button secondary',onclick:event=>P.busy(event.currentTarget,()=>loadHaiouWorkflow(order,target,sequence),'读取中…')},'重新读取状态'));
    }
  }
  async function runHaiouWorkflowAction(order,action,button,extraBody={}) {
    const dialog=$('staff-order-dialog');
    if(writing||batch?.busy||!dialog.open||currentOrder?.id!==order.id||order.status==='cancelled')return;
    const latest=currentOrder,sequence=++detailReadSequence,isCurrent=()=>dialog.open&&currentOrder?.id===latest.id&&sequence===detailReadSequence;
    const controls=Array.from(dialog.querySelectorAll('button,input,select,textarea')).map(node=>[node,node.disabled]),originalLabel=button.textContent;
    const isRefresh=action==='haiou-workflow/refresh',isInbound=action==='haiou-inbound';writing=true;controls.forEach(([node])=>{node.disabled=true;});
    button.textContent=isRefresh?'正在核对海鸥状态…':isInbound?'正在逐箱提交占位入库…':action==='haiou-pack'?'正在集包并关联…':'正在创建预录单…';
    P.message($('detail-message'),isRefresh?'正在读取本票海鸥状态，不执行入库或重新建单。':'正在处理本票 '+latest.reference+'，请勿重复提交…');
    try {
      const data=await api('/api/peer/staff/orders/'+encodeURIComponent(latest.id)+'/'+action,{method:'POST',body:{version:latest.version,...extraBody}});
      if(data.workflow)haiouWorkflows.set(latest.id,data.workflow);
      const inbound=data.inbound||{},hasInboundIssues=isInbound&&(Number(inbound.failed)>0||Number(inbound.pending)>0);
      const text=isRefresh?'本票海鸥状态已刷新。':isInbound?'本票占位入库：成功 '+(Number(inbound.succeeded)||0)+' 箱，未完成 '+(Number(inbound.failed)||0)+' 箱，待核实 '+(Number(inbound.pending)||0)+' 箱。已入库箱不会重复提交；结果待核实的箱请先刷新。':action==='haiou-pack'?(data.workflow?.stage==='bound'?'XY 主单已生成并自动关联本票。':'集包结果已保存，请查看本票进度。'):'预录单已创建，客户分箱号已保留，可继续填写本票占位入库数据。';
      if(isCurrent()){renderOrder(data.order||latest,data.workflow);P.message($('detail-message'),data.reused?'本票已有处理记录，已显示原结果，没有重复提交。':text,hasInboundIssues);}
      else message('staff-message',latest.reference+'：'+text);
      if(data.order)workspace.applyOrders([data.order]);
      try{await loadOrders(false);}catch(error){message('staff-message','本票处理结果已保存，列表刷新失败：'+error.message,true);}
      if(embedded&&window.parent!==window)window.parent.postMessage({type:'xiayuan-peer-orders-changed'},location.origin);
    }catch(error) {
      const text=error.message+' 请先刷新本票处理状态，核实上次结果后再继续。';
      if(isInbound){
        const previous=haiouWorkflows.get(latest.id)||latest.haiouWorkflow||{},submitted=new Set((extraBody.packages||[]).map(piece=>String(piece.id)));
        haiouWorkflows.set(latest.id,{...previous,canPack:false,canRefresh:true,packages:(previous.packages||[]).map(piece=>submitted.has(String(piece.id))?{...piece,inboundAttempt:{...piece.inboundAttempt,state:'unknown',error:'上次入库提交结果待核实，请先刷新。'}}:piece)});
      }else if(!isRefresh)haiouWorkflows.set(latest.id,{...(haiouWorkflows.get(latest.id)||{}),stage:action==='haiou-pack'?'pack_unknown':'create_unknown',canCreate:false,canPack:false,canRefresh:true,reason:'上次提交未能确认结果。请先刷新核实，当前不允许重复创建。'});
      if(isCurrent()){
        detailError(text);
        try{const data=await api('/api/peer/staff/orders/'+encodeURIComponent(latest.id)+'/haiou-workflow');if(isCurrent()){if(data.workflow)haiouWorkflows.set(latest.id,data.workflow);renderOrder(data.order||latest,data.workflow);detailError(text);}}catch(_){/* Keep the original failure visible; never retry a write. */}
      }else message('staff-message',latest.reference+'：'+text,true);
    }finally {
      writing=false;controls.forEach(([node,disabled])=>{if(node.isConnected)node.disabled=disabled;});
      if(button.isConnected)button.textContent=originalLabel;
      // renderOrder may have replaced the old controls while the operation was busy.
      const target=dialog.querySelector('[data-haiou-workflow]');
      if(target&&currentOrder?.id===latest.id&&haiouWorkflows.has(latest.id))renderHaiouWorkflow(currentOrder,haiouWorkflows.get(latest.id),target);
    }
  }
  function orderHaiouSection(order) {
    const binding=order.haiouBinding||order.haiou||order.actual;
    const section=el('section',{class:'detail-section source-numbers'}),heading=el('div',{class:'section-title bound-sync-heading'},el('h3',{},'本票海鸥主单'));
    if(order.haiouBinding&&order.status!=='cancelled')heading.append(el('button',{class:'button primary',type:'button',onclick:event=>syncCurrentOrder(order,event.currentTarget)},'立即同步本票'));
    section.append(heading);
    if(!binding) {
      section.append(P.kv([['客户订单号',order.reference],['关联状态','未绑定']]),el('p',{class:'notice'},order.status==='cancelled'?'本票预报已取消，未绑定海鸥主单。':'本票尚未绑定海鸥主单。可在上方创建预录单，在 TMS 提交本票占位入库数据后再集包，生成 XY 后自动关联本票。已有 XY 可在“手动绑定／历史补单”中下拉选择，或使用 Excel 批量绑定。'));
      return section;
    }
    section.append(P.kv([
      ['客户订单号',order.reference],['关联状态',order.actual?'已绑定／实测已同步':'已绑定／待实测'],
      ['海鸥原始 XY 主号',binding.sourceOrderNo],['TMS 主号',binding.orderNo],
      ['海鸥状态',binding.statusName||order.haiou?.statusName],
      ['实测资料',order.actual?'已同步，见下方实际入仓明细':'等待海鸥完整实测同步'],
      ['实测同步时间',order.actual?P.date(order.actual.updatedAt):'尚未回填']
    ]),el('p',{class:'notice'},order.actual?'以下关联及实测资料均属于本票预报。原始预报与海鸥实测分别保存。':'本票已关联以上主单，待海鸥完整实测同步后展示实际入仓明细。当前仅关联号码，不计入实物库存。'));
    if(order.haiouBinding&&order.status!=='cancelled')section.append(el('p',{class:'small muted'},'已绑定订单每 5 分钟自动核对海鸥，也可立即同步本票。只有完整的逐箱实测资料才会自动入库，客户原始预报始终保留。'));
    return section;
  }
  function trackingRow(target,values={}) {
    const row=el('div',{class:'event-row'});
    const specs=[['时间','time',300],['节点状态','status',300],['地点','location',300]];
    row.append(...specs.map(([label,name,max])=>P.field(label,name,values[name]??'',{maxlength:max})),el('button',{class:'icon-button',type:'button','aria-label':'移除此行',onclick:()=>row.remove()},'×'));target.append(row);
  }
  function publicationForm(order,category) {
    const published=order.published?.[category], d=published?.data||{}, names={warehouse:'入仓结果',tracking:'物流进度'};
    const section=el('section',{class:'publish-editor'},el('h3',{},'审核发布 · '+names[category]),el('p',{class:'muted small'},published?'当前已公开版本 '+published.version+'，新发布将更新同行可见结果。':'本类别尚未向同行发布。'));
    const form=el('form'), preview=el('div',{class:'publish-preview',hidden:true}), previewMessage=el('div',{class:'message',role:'alert',hidden:true});let draft=null;
    if(category==='warehouse') form.append(el('p',{class:'notice'},'根据当前已确认的箱件生成公开快照：共 '+order.totalPieces+' 箱，已到 '+(order.receivedPieces||0)+' 箱。库位和员工信息不会进入公开结果。'));
    else if(category==='tracking') {
      form.append(el('div',{class:'form-grid'},P.field('运单号','trackingNumber',d.trackingNumber||'',{maxlength:300}),P.field('承运方','carrier',d.carrier||'',{maxlength:300}),P.field('物流状态','status',d.status||'',{maxlength:300})),el('h4',{},'对外轨迹节点'));
      const target=el('div',{class:'dynamic-rows'});(d.events||[]).forEach(v=>trackingRow(target,v));form.append(target,el('button',{type:'button',class:'button secondary',onclick:()=>{if(target.childElementCount>=100){P.message(previewMessage,'最多100条轨迹节点。',true);return;}trackingRow(target);}},'添加轨迹节点 ＋'));form._rows=target;
    }
    const submit=el('button',{type:'submit',class:'button secondary'},'预览公开内容');form.append(el('div',{class:'form-actions'},submit));
    form.addEventListener('input',()=>{draft=null;preview.replaceChildren();preview.hidden=true;});
    form.addEventListener('submit',event=>{event.preventDefault();P.message(previewMessage,'');try {
      if(category==='warehouse')draft={totalPieces:order.totalPieces,receivedPieces:order.receivedPieces||0,pendingPieces:order.totalPieces-(order.receivedPieces||0),pieces:order.pieces.filter(p=>p.received&&p.actual).map(p=>({sequence:p.sequence,weight:p.actual.weight,length:p.actual.length,width:p.actual.width,height:p.actual.height,receivedAt:p.actual.receivedAt}))};
      else if(category==='tracking')draft={trackingNumber:form.elements.namedItem('trackingNumber').value.trim(),carrier:form.elements.namedItem('carrier').value.trim(),status:form.querySelector('[name="status"]').value.trim(),events:Array.from(form._rows.children,row=>Object.fromEntries(['time','status','location'].map(k=>[k,row.querySelector('[name="'+k+'"]').value.trim()])))};
      preview.replaceChildren(el('p',{class:'eyebrow'},'以下内容将向该同行公司公开'),P.publication(category,{version:'预览',publishedAt:null,data:draft}),el('button',{class:'button primary',type:'button',onclick:()=>{if(draft)writeOrder('/api/peer/staff/orders/'+encodeURIComponent(order.id)+'/publish',{category,data:category==='warehouse'?{}:draft});}},'确认发布'+names[category]));preview.hidden=false;
    }catch(error){P.message(previewMessage,error.message,true);}});
    section.append(form,previewMessage,preview);return section;
  }
  function renderOrder(order,workflow=null) {
    workflow=workflow||order.haiouWorkflow||null;
    detailReadSequence++;detailDraftDirty=false;currentOrder=order;
    const content=el('div',{},el('div',{class:'section-title'},el('div',{class:'detail-meta'},staffOrderBadge(order),el('span',{class:'muted small'},order.companyName+' · 版本 '+order.version)),el('button',{class:'button secondary',onclick:e=>P.busy(e.currentTarget,()=>openOrder(order.id),'刷新中…').catch(error=>detailError(error.message))},'刷新此票')),el('div',{id:'detail-message',class:'message',role:'status',hidden:true}));
    const parcel=P.isParcel(order),automatic=order.sourceMode==='haiou'&&!parcel;   // v15.2.5：包裹预报走自己的「海鸥进度」一节
    const workflowTarget=automatic?el('section',{class:'detail-section haiou-outbound','data-haiou-workflow':true,'aria-label':'本票海鸥预录与集包'},el('h3',{},'海鸥预录与集包'),el('p',{class:'small muted',role:'status'},'正在读取本票处理状态…')):null;
    if(workflowTarget)content.append(workflowTarget);
    if(!parcel&&order.status==='pending'&&!order.reviewStartedAt) content.append(el('div',{class:'notice action-notice'},el('div',{},el('strong',{},automatic?'手动关联已有 XY':'开始集包'),el('p',{class:'small'},automatic?'若需关联海鸥已有主单，可先锁定本票，再使用下拉或 Excel 批量绑定。使用上方创建预录单按钮时，系统会自动锁定本票。':'点击后立即锁定同行修改和取消。此票保留历史人工收货模式。')),el('button',{class:'button primary',onclick:()=>{if(confirm('开始集包“'+order.reference+'”？同行将不能自行修改或取消。'))writeOrder('/api/peer/staff/orders/'+encodeURIComponent(order.id)+'/start-check',{});}},'开始集包并锁定预报')));
    const forecastPanel=P.forecast(order);
    if(forecastPanel)content.append(forecastPanel);
    if(order.logistics)content.append(P.progress(order));
    if(parcel){const parcelPanel=parcelSection(order);attachParcelEditor(order,forecastPanel||parcelPanel);content.append(...[parcelPanel,parcelCompareSection(order),parcelScanSection(order),order.haiouBinding||order.haiou?orderHaiouSection(order):null,staffActual(order)].filter(Boolean));}
    else if(automatic) content.append(...[orderHaiouSection(order),staffActual(order)].filter(Boolean));
    else content.append(el('section',{class:'detail-section'},el('h3',{},'历史人工模式 · 逐箱到货核对'),el('p',{class:'notice'},'本票属于保留的历史人工流程。新绑定海鸥客户 ID 的公司使用自动同步，不在此手工入库。'),el('p',{class:'muted small'},'已确认 '+(order.receivedPieces||0)+' / '+order.totalPieces+' 箱。未到货箱件继续待到货。'),el('div',{class:'receipt-grid'},order.pieces.map(piece=>pieceCard(order,piece)))));
    if(!automatic&&!parcel&&order.reviewStartedAt&&order.status!=='cancelled')content.append(el('section',{class:'detail-section'},el('h2',{},'历史人工审核发布'),el('p',{class:'muted'},'只填写准备公开的内容。先预览，再确认发布；内部修订不会自动改变已有发布版本。'),...['warehouse','tracking'].map(category=>publicationForm(order,category))));
    content.append(el('section',{class:'detail-section'},el('h2',{},'当前同行可见内容'),P.publications(order)));
    for(const editor of content.querySelectorAll('.publish-editor')) {
      for(const event of ['input','change'])editor.addEventListener(event,()=>{detailDraftDirty=true;});
      editor.addEventListener('click',event=>{if(event.target.closest('button'))detailDraftDirty=true;});
    }
    P.openDialog($('staff-order-dialog'),order.reference,content);
    if(workflowTarget){if(workflow){haiouWorkflows.set(order.id,workflow);renderHaiouWorkflow(order,workflow,workflowTarget);}else loadHaiouWorkflow(order,workflowTarget,detailReadSequence);}
  }
  // v15.2.2：同行公司 / 账号 / 审计的管理界面并进「代理商管理」页（/agents，static/agents/app.js）；
  // 这里只给管理员的工作区「同行公司」下拉补上全部公司（含停用、没填海鸥客户 ID 的 —— 绑定接口只给能绑的那部分）。
  async function loadCompanies(){if(staff?.role!=='admin')return;const identity=staff,read=++adminReadSequence;const data=await api('/api/peer/staff/companies');if(staff!==identity||read!==adminReadSequence)return;companies=data.companies||[];renderWorkspaceCompanies();}
  batch?.mount($('haiou-batch-panel'),{isBusy:workspaceBusy,onOrder:(order,workflow)=>{if(workflow)haiouWorkflows.set(order.id,workflow);workspace.applyOrders([order]);},onComplete:async()=>{await loadOrders(false);if(embedded&&window.parent!==window)window.parent.postMessage({type:'xiayuan-peer-orders-changed'},location.origin);}});
  $('staff-operator-logout').addEventListener('click',event=>{event.preventDefault();return P.busy(event.currentTarget,async()=>{await api('/api/logout',{method:'POST'});clearStaffAccess();location.assign('/login');},'正在退出…').catch(error=>message('staff-message',error.message,true));});
  $('batch-bind-form').addEventListener('submit',event=>{event.preventDefault();previewBindingBatch();});
  const bindingInputChanged=event=>{if(bindingCommitBusy)return;invalidateBindingPreview();if(event.target===$('batch-bind-company'))changeWorkspaceCompany($('batch-bind-company').value);bindingCompanyNote();};
  $('batch-bind-form').addEventListener('input',bindingInputChanged);
  $('batch-bind-form').addEventListener('change',bindingInputChanged);
  $('batch-bind-reset').addEventListener('click',()=>{
    if(bindingCommitBusy)return;
    const selected=$('batch-bind-company').value;$('batch-bind-form').reset();$('batch-bind-company').value=selected;
    invalidateBindingPreview('本批已清空，尚未提交的预览不会执行绑定。');bindingCompanyNote();
  });
  // v15.3.12：手动绑定 / Excel 批量绑定改成按钮 + 弹窗；不再用页内 <details>。
  const openBindDialog=id=>{const dialog=$(id);if(!dialog.open)dialog.showModal();};
  $('btn-manual-bind').addEventListener('click',()=>{if(workspaceBusy())return;openBindDialog('manual-bind-dialog');document.dispatchEvent(new CustomEvent('peer-picker-reload'));});
  $('btn-batch-bind').addEventListener('click',()=>{if(workspaceBusy())return;openBindDialog('batch-bind-dialog');syncBindingCompany();if(!bindingPreviewBusy&&!bindingCommitBusy)loadBindingCompanies();});
  document.querySelectorAll('[data-close-bind]').forEach(button=>button.addEventListener('click',()=>button.closest('dialog').close()));
  ['manual-bind-dialog','batch-bind-dialog'].forEach(id=>{const dialog=$(id);dialog.addEventListener('click',event=>{if(event.target===dialog)dialog.close();});});
  $('workspace-company').addEventListener('change',()=>changeWorkspaceCompany($('workspace-company').value));
  $('workspace-search').addEventListener('input',()=>{if(workspaceBusy()){$('workspace-search').value=workspace.search;return;}workspace.search=$('workspace-search').value.trim();const hidden=$('staff-filter').elements.namedItem('search');if(hidden)hidden.value=workspace.search;invalidateBindingPreview();resetOrderPage();clearTimeout(searchTimer);searchTimer=setTimeout(()=>loadOrders().catch(error=>message('staff-message',error.message,true)),300);});
  $('workspace-refresh').addEventListener('click',event=>{if(workspaceBusy())return;P.busy(event.currentTarget,()=>loadOrders(),'刷新中…').catch(error=>message('staff-message',error.message,true));});
  document.querySelectorAll('[data-order-stage]').forEach(button=>{button.addEventListener('click',()=>switchStage(button.dataset.orderStage));button.addEventListener('keydown',event=>{const index=orderStages.indexOf(button.dataset.orderStage);let target;if(event.key==='ArrowRight')target=orderStages[(index+1)%orderStages.length];else if(event.key==='ArrowLeft')target=orderStages[(index+orderStages.length-1)%orderStages.length];else if(event.key==='Home')target=orderStages[0];else if(event.key==='End')target=orderStages[orderStages.length-1];if(target){event.preventDefault();switchStage(target,true);}});});
  $('staff-filter').addEventListener('submit',event=>{event.preventDefault();if(workspaceBusy())return;resetOrderPage();loadOrders().catch(error=>message('staff-message',error.message,true));});
  $('staff-refresh').addEventListener('click',event=>P.busy(event.currentTarget,loadOrders,'刷新中…').catch(error=>message('staff-message',error.message,true)));
  if(embedded)window.addEventListener('message',event=>{if(event.origin!==location.origin||event.source!==window.parent||event.data?.type!=='xiayuan-haiou-cache-updated')return;if(!bindingCommitBusy)invalidateBindingPreview('海鸥同步数据已更新，请重新上传校验本批对应关系。');loadOrders().then(()=>{if(currentOrder&&$('staff-order-dialog').open)openOrder(currentOrder.id).catch(error=>detailError(error.message));}).catch(error=>message('staff-message',error.message,true));});
  setInterval(pollOpenBoundOrder,30000);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)pollOpenBoundOrder();});
  (async()=>{try{const session=await api('/api/peer/staff/session');staff=session.user;P.csrf=session.csrf_token;const {routes}=await api('/api/peer/catalog');P.routes=routes||[];$('staff-identity').textContent=staff.display_name+' · '+(staff.role==='admin'?'管理员':staff.role==='peer_operator'?'同行操作员':'员工');$('staff-client-entry').hidden=staff.role==='peer_operator';$('staff-operator-logout').hidden=staff.role!=='peer_operator';$('staff-boot').hidden=true;$('staff-workspace').hidden=false;if(staff.role==='admin')await loadCompanies();await loadBindingCompanies();await loadOrders();workspace.ready=true;document.dispatchEvent(new CustomEvent('peer-staff-ready',{detail:{role:staff.role}}));}catch(error){if(error.status===401||(!staff&&error.status===403)){location.assign('/login');}else{$('staff-boot').hidden=true;$('staff-workspace').hidden=false;message('staff-message',error.message,true);}}})();
})();
