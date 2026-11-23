/* Explicit, employee-reviewed XY choices. No matching by names or measurements. */
(() => {
  'use strict';
  const P=window.Portal, $=P.$, el=P.el, BASE='/api/peer/staff/haiou-picker';
  let role='', initialized=false, busy=false, generation=0, previewSequence=0, recentMode=true;
  let settings=null, orders=[], orderPage=1, orderTotal=0, orderPages=0, preview=null, mappingRoute='';
  const selected=new Map(), views=new Map(), PAGE_SIZE=20;
  const api=async(...args)=>{try{return await P.api(...args);}catch(error){if(error.status===401)location.assign('/login');throw error;}};
  const notify=(text='',error=false)=>P.message($('picker-message'),text,error);
  const company=()=>P.staffWorkspace?P.staffWorkspace.companyId:$('picker-company').value;
  const sourceTime=value=>{if(!value)return '未提供创建时间';const date=new Date(value);return Number.isNaN(date.valueOf())?String(value):date.toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false});};
  const inputTime=date=>new Date(date.getTime()+8*3600000).toISOString().slice(0,16);
  const countText=value=>Number(value)>0?value+' 箱':'箱数待确认';
  const route=id=>(settings?.routes||[]).find(item=>item.id===id);
  function recentHour(){const now=new Date();$('picker-start').value=inputTime(new Date(now.getTime()-3600000));$('picker-end').value=inputTime(now);}
  function times(){const start=$('picker-start').value,end=$('picker-end').value;if(!start||!end||start>end)throw new Error('请选择有效的起止时间，开始时间不能晚于结束时间。');return {start_at:start+':00+08:00',end_at:end+':59+08:00'};}
  function invalidate(text=''){previewSequence++;preview=null;$('picker-preview').replaceChildren();if(text)notify(text);}
  function updateCount(){const n=selected.size;$('picker-selected-count').textContent='已选 '+n+' 票';$('picker-preview-button').textContent=n?'核对已选 '+n+' 票对应关系':'核对已选对应关系';$('picker-preview-button').disabled=busy||!n;$('picker-selection-note').textContent='可绑定 '+orderTotal+' 票 · 已选 '+n+' 票 · 每批最多 100 票。选择跨页保留。';}
  function clearChoices(text=''){generation++;selected.clear();views.clear();invalidate(text);updateCount();}
  function refreshStamp(){const stamp=settings?.lastRefresh;$('picker-sync-status').textContent=stamp?.at?'上次成功抓取：'+sourceTime(stamp.at)+' · '+stamp.count+' 张候选':'尚无本公司成功抓取记录；列表显示已有候选。';$('picker-offline').hidden=!settings?.offline;}
  async function reloadCompany(clear=true,page=1){
    if(busy)return;
    if(recentMode&&clear)recentHour();
    if(clear){clearChoices();notify();}const seq=++generation,id=company();
    $('picker-query').disabled=!id;$('picker-sync').disabled=!id;
    if(!id){orders=[];orderTotal=0;orderPages=0;settings=null;$('picker-order-list').replaceChildren(el('p',{class:'empty'},'请先在工作区顶部选择一家同行公司，再逐票选择 XY 或使用 Excel 批量绑定。'));$('picker-mapping-body').replaceChildren();$('picker-sync-status').textContent='请选择同行公司。默认最近 1 小时，按每票预报线路筛选。';$('picker-offline').hidden=true;updateCount();return;}
    if(P.staffWorkspace&&!P.staffWorkspace.bindingCompanies.some(c=>c.id===id)){
      orders=[];orderTotal=0;orderPages=0;settings=null;$('picker-query').disabled=true;$('picker-sync').disabled=true;$('picker-offline').hidden=true;$('picker-mapping-body').replaceChildren();$('picker-sync-status').textContent='当前公司暂不具备海鸥绑定配置。';
      $('picker-order-list').replaceChildren(el('p',{class:'empty'},'此公司尚未配置海鸥客户 ID 与 TMS 代理商，或已停用。请在“全部预报”查看订单，配置完成后再绑定。'));updateCount();return;
    }
    try{
      times();$('picker-order-list').replaceChildren(el('p',{class:'muted'},'正在读取预报与线路对应关系…'));
      const configuration=await api(BASE+'/settings?'+new URLSearchParams({company_id:id}));
      const query=new URLSearchParams({view:'list',company_id:id,stage:'unbound',page:String(page),page_size:String(PAGE_SIZE)});
      if(P.staffWorkspace?.search)query.set('search',P.staffWorkspace.search);
      const data=await api('/api/peer/staff/orders?'+query);
      if(seq!==generation||id!==company())return;
      settings=configuration;orders=(data.orders||[]).filter(o=>o.companyId===id&&o.sourceMode==='haiou'&&!o.haiouBinding&&['pending','checking'].includes(o.status));
      orderPage=data.pagination?.page||page;orderTotal=data.pagination?.total??orders.length;orderPages=data.pagination?.pages??(orders.length?1:0);
      refreshStamp();renderMapping();renderOrders();
    }catch(error){if(seq===generation){notify(error.message,true);$('picker-order-list').replaceChildren(el('p',{class:'empty'},'读取未完成，请检查筛选条件后重试。'));}}
  }
  function renderMapping(){
    const target=$('picker-mapping-body'),channels=settings?.channels||[],routes=settings?.routes||[];
    if(role!=='admin'){target.replaceChildren(el('p',{class:'small muted picker-mapping-help'},'线路对应关系由管理员设置。未配置的线路会明确提醒，可手动切换海鸥渠道查看候选。'));return;}
    const select=el('select',{'aria-label':'配置 TMS 线路'},...routes.map(item=>el('option',{value:item.id},item.name)));
    if(routes.some(item=>item.id===mappingRoute))select.value=mappingRoute;
    const checks=el('div',{class:'picker-channel-checks'}),note=el('p',{class:'small muted picker-mapping-help'});
    function choices(){const current=route(select.value),mapped=current?.channelIds||[],available=new Map(channels.map(item=>[item.id,item]));for(const item of current?.channels||[])if(!available.has(item.id))available.set(item.id,{...item,retained:true});checks.replaceChildren(...Array.from(available.values()).map(item=>el('label',{},el('input',{type:'checkbox',value:item.id,checked:mapped.includes(item.id)}),item.name+' · '+item.id+(item.retained?'（原有对应，本公司缓存未出现）':''))));note.textContent='此对应关系供所有同行公司共用。原有渠道会完整展示，取消勾选才会移除。'+(channels.length?'新增渠道来自本公司已同步候选，可多选；不按名称猜配。':'本公司尚无可新增的海鸥渠道，请先同步候选。');}
    select.addEventListener('change',()=>{mappingRoute=select.value;choices();});
    const button=el('button',{type:'submit',class:'button secondary',disabled:!routes.length},'保存线路对应关系');
    const form=el('form',{},el('label',{class:'field'},el('span',{},'TMS 线路'),select),checks,note,button);
    form.addEventListener('submit',event=>{event.preventDefault();if(busy)return;P.busy(button,async()=>{
      const ids=Array.from(checks.querySelectorAll('input:checked')).map(node=>node.value);
      await api(BASE+'/mapping',{method:'PUT',body:{company_id:company(),route_id:select.value,channel_ids:ids}});
      clearChoices('线路对应关系已保存，请重新选择并核对 XY。');await reloadCompany(false);
    },'保存中…').catch(error=>notify(error.message,true));});
    target.replaceChildren(form);choices();
  }
  function renderOrders(){
    views.clear();const slice=orders,seq=generation;
    const rows=slice.map(order=>{
      const channels=el('select',{'aria-label':order.reference+' 海鸥线路'},el('option',{value:'auto'},'按预报线路（默认）'),el('option',{value:'all'},'全部海鸥线路'),...(settings?.channels||[]).map(item=>el('option',{value:item.id},item.name)));
      const search=el('input',{type:'search',placeholder:'搜索 XY / 收件人',maxlength:100,'aria-label':order.reference+' 搜索候选'});
      const choice=el('select',{class:'picker-xy-select','aria-label':order.reference+' 选择 XY 主单',disabled:true},el('option',{value:''},'正在读取候选…'));
      const note=el('p',{class:'picker-candidate-note'}),more=el('button',{type:'button',class:'text-button',hidden:true},'加载更多候选'),detail=el('div',{class:'picker-choice'});
      const view={order,channels,search,choice,note,more,detail,items:new Map(),page:1,request:0,generation:seq};views.set(order.id,view);
      let timer;search.addEventListener('input',()=>{clearTimeout(timer);timer=setTimeout(()=>loadCandidates(view),300);});
      channels.addEventListener('change',()=>{selected.delete(order.id);invalidate();updateCount();loadCandidates(view);});
      more.addEventListener('click',()=>loadCandidates(view,view.page+1,true));
      choice.addEventListener('change',()=>{
        const candidate=view.items.get(choice.value);
        if(candidate&&selected.size>=100&&!selected.has(order.id)){choice.value='';notify('每批最多选择 100 票，请分批处理。',true);return;}
        if(candidate)selected.set(order.id,candidate);else selected.delete(order.id);
        invalidate();updateCount();renderChoice(view);refreshOccupiedOptions();
      });
      renderChoice(view);
      return el('tr',{},el('td',{},el('strong',{},order.reference),el('button',{type:'button',class:'text-button picker-order-detail',onclick:()=>document.dispatchEvent(new CustomEvent('peer-open-order',{detail:{orderId:order.id}}))},'查看预报'),el('p',{class:'small muted'},order.recipient||'未填收件人'),el('p',{class:'small muted'},order.address||'未填地址'),P.badge(order.status)),el('td',{},P.routeName(order.routeId),el('p',{class:'small'},'原预报 '+order.totalPieces+' 箱')),el('td',{},el('div',{class:'picker-row-tools'},channels,search),choice,note,more),el('td',{},detail));
    });
    const table=P.table(['预报 / 收件信息','线路 / 原报箱数','选择海鸥 XY 主单','已选海鸥资料'],rows,'本公司暂无未绑定的待到货 / 集包中预报。');table.classList.add('picker-orders');
    const previous=el('button',{class:'button secondary',type:'button',disabled:orderPage===1,onclick:()=>reloadCompany(false,orderPage-1)},'上一页'),next=el('button',{class:'button secondary',type:'button',disabled:orderPage>=orderPages,onclick:()=>reloadCompany(false,orderPage+1)},'下一页');
    $('picker-order-list').replaceChildren(table,el('div',{class:'picker-pagination'},el('span',{class:'small muted'},'第 '+orderPage+' / '+Math.max(1,orderPages)+' 页 · '+orderTotal+' 票预报'),el('div',{},previous,next)));
    updateCount();let index=0;const work=async()=>{while(index<slice.length&&seq===generation){const order=slice[index++];await loadCandidates(views.get(order.id));}};Promise.all(Array.from({length:Math.min(4,slice.length)},work)).catch(error=>notify(error.message,true));
  }
  async function loadCandidates(view,page=1,append=false){
    if(!view||view.generation!==generation||!view.choice.isConnected)return;
    const request=++view.request;view.choice.disabled=true;view.note.textContent='正在按公司、创建时间与线路筛选…';
    try{
      const query=new URLSearchParams({order_id:view.order.id,...times(),channel_id:view.channels.value,search:view.search.value,page:String(page),page_size:'30'});
      const data=await api(BASE+'/candidates?'+query);
      if(view.generation!==generation||request!==view.request||!view.choice.isConnected)return;
      if(!append)view.items.clear();for(const candidate of data.candidates||[])view.items.set(candidate.id,candidate);
      view.page=page;const saved=selected.get(view.order.id);
      view.choice.replaceChildren(el('option',{value:''},view.items.size?'请选择 XY 主单':'暂无符合条件的 XY'),...Array.from(view.items.values()).map(item=>el('option',{value:item.id},item.sourceOrderNo+' · '+sourceTime(item.createdAt)+' · '+(item.recipient||'收件人未提供')+' · '+countText(item.boxCount))));
      if(saved){if(!view.items.has(saved.id)){view.items.set(saved.id,saved);view.choice.append(el('option',{value:saved.id},saved.sourceOrderNo+' · 已选，提交前将重新校验'));}view.choice.value=saved.id;}
      view.choice.disabled=false;view.more.hidden=!data.hasMore;view.more.disabled=false;
      const mapping=data.mapping,description=view.channels.value==='auto'?'自动线路：'+((mapping?.channelNames||[]).join('、')||'尚未配置'):'已手动选择海鸥线路';
      view.note.textContent=(data.warning?data.warning+' ':'')+description+' · 共 '+data.total+' 张，已显示 '+view.items.size+' 张';
      view.note.classList.toggle('picker-warn',Boolean(data.warning));renderChoice(view);refreshOccupiedOptions();
    }catch(error){if(view.generation===generation&&request===view.request&&view.choice.isConnected){view.choice.disabled=true;view.note.textContent=error.message;view.note.classList.add('picker-warn');view.more.hidden=true;}}
  }
  function refreshOccupiedOptions(){
    const occupied=new Map(Array.from(selected,([id,item])=>[item.id,id]));
    for(const [id,view] of views)for(const option of view.choice.options)option.disabled=Boolean(option.value&&occupied.has(option.value)&&occupied.get(option.value)!==id);
  }
  function renderChoice(view){
    const item=selected.get(view.order.id);if(!item){view.detail.replaceChildren(el('p',{class:'small muted'},'尚未选择'));return;}
    const mismatch=item.boxCount>0&&Number(item.boxCount)!==Number(view.order.totalPieces);
    view.detail.replaceChildren(el('strong',{},item.sourceOrderNo),el('p',{},'创建：'+sourceTime(item.createdAt)),el('p',{},'线路：'+(item.channelName||'未提供')),el('p',{},'收件人：'+(item.recipient||'未提供')),el('p',{},'地址：'+(item.address||'未提供')),el('p',{class:mismatch?'difference':''},countText(item.boxCount)+' · '+(item.statusName||'待确认')),el('p',{class:'muted'},'提交前统一核对差异；待实测订单仅关联号码。'));
  }
  async function synchronize(){
    if(busy||!company())return;
    const id=company();clearChoices('正在从海鸥抓取本公司候选…');busy=true;P.staffPickerBusy=true;lock(true);
    try{
      const result=await api(BASE+'/refresh',{method:'POST',body:{company_id:id}});
      if(id!==company())return;
      busy=false;await reloadCompany(false);notify('海鸥候选已刷新，本次读取 '+(result.count??result.fetched??0)+' 张。请逐票选择 XY。');
      document.dispatchEvent(new CustomEvent('peer-picker-cache-updated'));
    }catch(error){notify('候选刷新未完成：'+error.message+' 已有候选仍可按筛选条件查看。',true);}
    finally{busy=false;P.staffPickerBusy=false;lock(false);updateCount();}
  }
  function lock(locked){
    for(const node of $('staff-workspace').querySelectorAll('input,select,button')){
      if(locked){node.dataset.pickerWasDisabled=node.disabled?'1':'0';node.disabled=true;}
      else if(node.dataset.pickerWasDisabled!==undefined){node.disabled=node.dataset.pickerWasDisabled==='1';delete node.dataset.pickerWasDisabled;}
    }
  }
  function renderPreview(data){
    const rows=data.rows||[],target=$('picker-preview');target.replaceChildren(el('h3',{},'绑定前统一核对'),el('p',{class:'small muted'},'海鸥创建时间均为北京时间。原始预报独立保留；差异提醒不代表自动修改任何一边资料。'));
    const table=P.table(['客户参考号','原始预报','海鸥 XY 订单','核对结果'],rows.map(row=>{
      const f=row.forecast||{},c=row.candidate||{};
      return el('tr',{},el('td',{},el('strong',{},row.reference||'—')),el('td',{},el('p',{},f.recipient||'收件人未提供'),el('p',{class:'small'},f.address||'地址未提供'),el('p',{class:'small'},'邮编 '+(f.postalCode||'—')),el('p',{class:'small'},(f.routeName||P.routeName(f.routeId))+' · '+(f.totalPieces??row.totalPieces??'—')+' 箱')),el('td',{},el('strong',{},c.sourceOrderNo||row.sourceOrderNo||'—'),el('p',{class:'small'},sourceTime(c.createdAt)),el('p',{},c.recipient||'收件人未提供'),el('p',{class:'small'},c.address||'地址未提供'),el('p',{class:'small'},'邮编 '+(c.postalCode||'—')),el('p',{class:'small'},(c.channelName||'线路未提供')+' · '+countText(c.boxCount))),el('td',{},el('strong',{class:row.status==='error'?'picker-warn':''},row.status==='error'?'不能绑定':row.status==='already_bound'?'已绑定，本次跳过':'可确认'),el('ul',{class:'picker-differences'},...(row.differences||[]).map(text=>el('li',{},text))),...(row.messages||[]).map(text=>el('p',{class:'small muted'},text))));
    }));table.classList.add('picker-review-table');target.append(table);
    for(const error of data.errors||[])target.append(el('p',{class:'message error'},error.message||String(error)));
    if(!data.canCommit||!data.token){notify('本批尚未绑定，请处理上述问题后重新核对。',true);return;}
    if(!data.summary?.ready){notify('所选对应关系均已绑定，无需重复提交。');return;}
    preview={token:data.token,companyId:company(),expiresAt:data.expiresAt,needsAck:Boolean(data.needsDifferenceAcknowledgement)};
    const acknowledgement=el('input',{type:'checkbox',id:'picker-difference-ack'}),confirm=el('button',{type:'button',class:'button primary',disabled:preview.needsAck,onclick:()=>commit(confirm,acknowledgement.checked)},'确认批量绑定 '+data.summary.ready+' 票');
    if(preview.needsAck){target.append(el('label',{class:'picker-ack'},acknowledgement,el('span',{},'我已逐票核实上述资料差异，确认所选 XY 与对应预报一致，可以继续绑定。')));acknowledgement.addEventListener('change',()=>{confirm.disabled=!acknowledgement.checked;});}
    target.append(el('p',{class:'small muted'},'本次核对有效期 10 分钟；订单、候选或线路对应关系发生变化后需重新核对。'),confirm);notify('对应关系已核对，尚未执行绑定。请检查每票 XY 及资料差异后确认。');
  }
  async function review(){
    if(busy||!selected.size)return;
    const seq=++previewSequence,id=company(),selections=Array.from(selected,([order_id,item])=>({order_id,candidate_id:item.id}));
    $('picker-preview-button').disabled=true;
    try{const data=await api(BASE+'/preview',{method:'POST',body:{company_id:id,selections}});if(seq!==previewSequence||id!==company())return;renderPreview(data);}
    catch(error){if(seq===previewSequence)notify(error.message,true);}
    finally{updateCount();}
  }
  async function commit(button,acknowledged){
    if(busy||!preview)return;
    const snapshot=preview;if(snapshot.companyId!==company()){invalidate('公司已变化，请重新核对。');return;}
    busy=true;P.staffPickerBusy=true;lock(true);button.textContent='正在整批绑定…';
    try{
      const result=await api(BASE+'/commit',{method:'POST',body:{company_id:snapshot.companyId,token:snapshot.token,acknowledge_differences:acknowledged}});
      if(P.staffWorkspace)P.staffWorkspace.applyOrders(result.orders);
      clearChoices();busy=false;await reloadCompany(false);
      const s=result.summary||{};$('picker-preview').replaceChildren(el('div',{class:'picker-result'},el('strong',{},'本批已完成：新绑定 '+(s.bound||0)+' 票，已绑定跳过 '+(s.alreadyBound||0)+' 票。'),el('p',{class:'small'},'已锁定预报 '+(s.started||0)+' 票；完整实测已同步 '+(s.importedActual||0)+' 票。其余订单已关联 XY，等待海鸥完整实测。')));
      notify('批量绑定已保存。');document.dispatchEvent(new CustomEvent('peer-picker-bound'));
      if(window.parent!==window)window.parent.postMessage({type:'xiayuan-peer-orders-changed'},location.origin);
    }catch(error){invalidate('本批未完成：'+error.message+' 请重新核对后提交。');notify('本批未完成：'+error.message,true);}
    finally{busy=false;P.staffPickerBusy=false;lock(false);updateCount();}
  }
  $('picker-company').addEventListener('change',()=>document.dispatchEvent(new CustomEvent('peer-workspace-company',{detail:{companyId:$('picker-company').value}})));
  $('picker-filter').addEventListener('submit',event=>{event.preventDefault();reloadCompany(true);});
  for(const id of ['picker-start','picker-end'])$(id).addEventListener('input',()=>{if(busy)return;recentMode=false;clearChoices('时间范围已变化，请点击“筛选已有候选”重新读取。');$('picker-order-list').replaceChildren(el('p',{class:'empty'},'时间范围已变化，请重新筛选候选。'));});
  $('picker-recent').addEventListener('click',()=>{recentMode=true;recentHour();reloadCompany(true);});
  $('picker-sync').addEventListener('click',synchronize);$('picker-preview-button').addEventListener('click',review);
  document.addEventListener('peer-picker-reload',()=>{if(initialized&&!busy)reloadCompany(true);});
  document.addEventListener('peer-workspace-filter',event=>{
    if(!initialized||busy)return;
    const id=event.detail?.companyId||'';if(Array.from($('picker-company').options).some(o=>o.value===id))$('picker-company').value=id;else $('picker-company').value='';
    clearChoices();notify();orders=[];orderTotal=0;orderPages=0;settings=null;$('picker-query').disabled=true;$('picker-sync').disabled=true;updateCount();
    $('picker-order-list').replaceChildren(el('p',{class:'empty'},id?'正在读取所选公司的预报…':'请先在工作区顶部选择一家同行公司，再逐票选择 XY 或使用 Excel 批量绑定。'));
  });
  document.addEventListener('peer-workspace-orders',event=>{
    if(!initialized||busy||!event.detail?.reloadPicker)return;
    const id=event.detail.companyId||'';if(Array.from($('picker-company').options).some(o=>o.value===id))$('picker-company').value=id;else $('picker-company').value='';
    reloadCompany(true);
  });
  document.addEventListener('peer-staff-ready',async event=>{
    if(initialized)return;initialized=true;role=event.detail.role;recentHour();
    try{
      const items=P.staffWorkspace?P.staffWorkspace.bindingCompanies:(await api('/api/peer/staff/haiou-bind/companies')).companies||[];
      $('picker-company').replaceChildren(el('option',{value:''},'请选择同行公司'),...items.map(item=>el('option',{value:item.id},item.name+' · '+item.haiou_customer_id)));
      const id=company();if(items.some(item=>item.id===id))$('picker-company').value=id;$('picker-company').disabled=false;await reloadCompany(true);
    }catch(error){notify('读取公司失败：'+error.message,true);}
  });
})();
