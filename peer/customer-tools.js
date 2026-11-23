/* Customer-only read views. No staff routes, writes or persisted tool state. */
(() => {
  'use strict';
  const P=window.Portal,$=P.$,el=P.el;
  let generation=0,identity=null,remoteSequence=0,contactsSequence=0,planSequence=0,contacts=null;
  const routeNames={sea:'海运',rail:'铁路',air:'特快空运',truck:'卡航',air_economy:'经济空运'},routeOrder=Object.keys(routeNames);
  const active=(ticket)=>identity!==null&&ticket===generation;
  const result=(id,text,error=false)=>{$(id).replaceChildren(el('p',{class:error?'message error':'notice'},text));};
  const text=value=>typeof value==='string'?value:'';
  function currentMonth(){const parts=new Intl.DateTimeFormat('en',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit'}).formatToParts(new Date());return parts.find(p=>p.type==='year').value+'-'+parts.find(p=>p.type==='month').value;}
  const validMonth=value=>/^(20\d{2}|2100)-(0[1-9]|1[0-2])$/.test(value);
  function clear(){
    generation++;identity=null;remoteSequence++;contactsSequence++;planSequence++;contacts=null;
    $('remote-check-form').reset();$('contacts-search').value='';$('contacts-carrier').replaceChildren(el('option',{value:''},'全部承运商'));
    result('remote-result','填写国家和邮编后查询。');$('contacts-result').replaceChildren();
    $('plan-month').value=currentMonth();$('plan-stats').replaceChildren();$('plan-calendar').replaceChildren();$('plan-summary').textContent='';P.message($('plan-message'),'');
    for(const id of ['contacts-refresh','plan-refresh'])$(id).disabled=false;
    const button=$('remote-check-form').querySelector('button');button.disabled=false;button.textContent='查询偏远邮编';
  }
  $('remote-check-form').addEventListener('submit',async event=>{
    event.preventDefault();if(!identity)return;
    const ticket=generation,sequence=++remoteSequence,button=event.currentTarget.querySelector('button');
    const country=$('remote-country').value.trim(),postcode=$('remote-postcode').value.trim();
    if(!country||!postcode){result('remote-result','请填写国家和邮编。',true);return;}
    button.disabled=true;button.textContent='查询中…';result('remote-result','正在查询偏远邮编…');
    try{
      const query=new URLSearchParams({country,postcode}),data=await P.api('/api/peer/tools/remote-check?'+query);
      if(!active(ticket)||sequence!==remoteSequence)return;
      const target=$('remote-result');target.replaceChildren(el('p',{class:'small muted'},[text(data.country)||country,text(data.postcode)||postcode].join(' · ')));
      if(data.available===false||data.has_data===false||typeof data.is_remote!=='boolean'){
        target.append(el('p',{class:'notice'},text(data.message)||'暂无该国家可用的偏远邮编资料，暂不能判定。'));return;
      }
      if(data.is_remote){
        target.append(el('p',{class:'oms-query-outcome remote'},'该邮编属于偏远地区'),el('p',{class:'small muted'},'命中的承运商：'));
        const carriers=Array.isArray(data.remote_carriers)?data.remote_carriers.filter(c=>typeof c==='string'):[];
        target.append(el('div',{class:'oms-carrier-tags'},carriers.length?carriers.map(c=>el('span',{class:'oms-carrier-tag'},c+' · 偏远')):el('span',{},'请联系工作人员核对承运商。')));
      }else target.append(el('p',{class:'oms-query-outcome ordinary'},'该邮编未命中偏远规则'),el('p',{class:'small muted'},'查询结果以当前承运商偏远邮编资料为依据。'));
    }catch(error){if(active(ticket)&&sequence===remoteSequence)result('remote-result',error.message,true);}
    finally{if(active(ticket)&&sequence===remoteSequence){button.disabled=false;button.textContent='查询偏远邮编';}}
  });
  function renderContacts(){
    if(contacts===null)return;
    const carrier=$('contacts-carrier').value,search=$('contacts-search').value.trim().toLocaleLowerCase(),target=$('contacts-result');
    const groups=Object.entries(contacts).filter(([name])=>!carrier||name===carrier).map(([name,items])=>[name,items.filter(item=>!search||(text(item.country_cn)+' '+text(item.country_code)).toLocaleLowerCase().includes(search))]).filter(([,items])=>items.length);
    target.replaceChildren();
    if(!groups.length){result('contacts-result',Object.keys(contacts).length?'没有符合条件的承运商电话。':'暂无承运商联系电话，请联系工作人员。');return;}
    target.append(el('p',{class:'small muted'},'共 '+groups.reduce((total,[,items])=>total+items.length,0)+' 条联系电话'),el('div',{class:'oms-contact-groups'},groups.map(([name,items])=>el('section',{class:'oms-contact-group'},el('h3',{},name),el('div',{class:'oms-contact-list'},items.map(item=>{
      const phone=text(item.phone),href=/^[+\d][\d ()-]{3,30}$/.test(phone)?'tel:'+phone.replace(/[^\d+]/g,''):null;
      return el('div',{class:'oms-contact-item'},el('div',{},el('strong',{},text(item.country_cn)||text(item.country_code)),el('span',{class:'small muted'},text(item.country_code))),el('div',{class:'oms-contact-number'},href?el('a',{href},phone):el('span',{},phone||'—'),item.note?el('p',{class:'small muted'},text(item.note)):null));
    }))))));
  }
  async function loadContacts(){
    if(!identity)return;
    const ticket=generation,sequence=++contactsSequence,button=$('contacts-refresh');button.disabled=true;
    result('contacts-result','正在读取承运商联系电话…');
    try{
      const data=await P.api('/api/peer/tools/carrier-contacts');
      if(!active(ticket)||sequence!==contactsSequence)return;
      const source=data.contacts&&typeof data.contacts==='object'&&!Array.isArray(data.contacts)?data.contacts:{};
      const preferred=['UPS','DPD','DHL','FEDEX','GLS','菜鸟国际'];
      contacts=Object.fromEntries(Object.entries(source).filter(([,items])=>Array.isArray(items)).sort(([a],[b])=>{
        const ai=preferred.indexOf(a),bi=preferred.indexOf(b);return (ai<0?99:ai)-(bi<0?99:bi)||a.localeCompare(b,'zh-CN');
      }).map(([name,items])=>[name,items.filter(item=>item&&typeof item==='object')]));
      const selected=$('contacts-carrier').value;
      $('contacts-carrier').replaceChildren(el('option',{value:''},'全部承运商'),...Object.keys(contacts).map(name=>el('option',{value:name},name)));
      if(Object.hasOwn(contacts,selected))$('contacts-carrier').value=selected;
      renderContacts();
    }catch(error){if(active(ticket)&&sequence===contactsSequence){contacts=null;result('contacts-result',error.message,true);}}
    finally{if(active(ticket)&&sequence===contactsSequence)button.disabled=false;}
  }
  function planItems(data,month){
    const seen=new Set();return (Array.isArray(data.items)?data.items:[]).filter(item=>{
      if(!item||!routeOrder.includes(item.route)||typeof item.date!=='string'||!item.date.startsWith(month+'-')||!/^\d{4}-\d{2}-\d{2}$/.test(item.date))return false;
      const date=new Date(item.date+'T00:00:00Z');if(Number.isNaN(date.valueOf())||date.toISOString().slice(0,10)!==item.date)return false;
      const key=item.date+'|'+item.route;if(seen.has(key))return false;seen.add(key);return true;
    });
  }
  function renderPlan(data,month){
    const items=planItems(data,month),counts=Object.fromEntries(routeOrder.map(route=>[route,items.filter(item=>item.route===route).length]));
    const truckDeparture=(data.route_date_labels?.truck||(month>='2026-11'?'卡航发车':'卡航出库'))==='卡航发车';
    $('plan-stats').replaceChildren(...routeOrder.map(route=>el('div',{class:'oms-plan-stat '+route},el('span',{},routeNames[route]),el('strong',{},counts[route]),el('small',{},route==='truck'&&truckDeparture?'本月发车次数':'本月出库次数'))));
    const calendar=$('plan-calendar');calendar.replaceChildren();
    if(!items.length){P.message($('plan-message'),data.available===false?'出库计划暂不可用，请稍后重试或联系工作人员。':'该月暂无出库计划。');$('plan-summary').textContent='';return;}
    P.message($('plan-message'),'');
    for(const name of ['日','一','二','三','四','五','六'])calendar.append(el('div',{class:'oms-calendar-week'},'周'+name));
    const [year,number]=month.split('-').map(Number),first=new Date(Date.UTC(year,number-1,1)).getUTCDay(),days=new Date(Date.UTC(year,number,0)).getUTCDate();
    for(let index=0;index<first;index++)calendar.append(el('div',{class:'oms-calendar-blank','aria-hidden':'true'}));
    for(let day=1;day<=days;day++){
      const date=month+'-'+String(day).padStart(2,'0'),routes=routeOrder.filter(route=>items.some(item=>item.date===date&&item.route===route));
      calendar.append(el('div',{class:'oms-calendar-day','aria-label':date+(routes.length?'，'+routes.map(route=>routeNames[route]+(route==='truck'?'':'计划出库')).join('、'):'，暂无计划')},el('time',{datetime:date},day),el('div',{class:'oms-plan-tags'},routes.map(route=>el('span',{class:'oms-plan-tag '+route},routeNames[route])))));
    }
    $('plan-summary').textContent='本月共 '+items.length+(counts.truck&&truckDeparture?' 次计划 · ':' 次计划出库 · ')+routeOrder.map(route=>routeNames[route]+' '+counts[route]+' 次').join(' · ');
  }
  async function loadPlan(){
    if(!identity)return;
    const month=$('plan-month').value,ticket=generation,sequence=++planSequence;
    if(!validMonth(month)){$('plan-refresh').disabled=false;P.message($('plan-message'),'请选择有效的计划月份。',true);$('plan-stats').replaceChildren();$('plan-calendar').replaceChildren();$('plan-summary').textContent='';return;}
    const button=$('plan-refresh');button.disabled=true;P.message($('plan-message'),'正在读取 '+month+' 出库计划…');$('plan-stats').replaceChildren();$('plan-calendar').replaceChildren();$('plan-summary').textContent='';
    try{const data=await P.api('/api/peer/tools/outbound-plan?month='+encodeURIComponent(month));if(active(ticket)&&sequence===planSequence)renderPlan(data,month);}
    catch(error){if(active(ticket)&&sequence===planSequence)P.message($('plan-message'),error.message,true);}
    finally{if(active(ticket)&&sequence===planSequence)button.disabled=false;}
  }
  function shiftMonth(delta){const value=$('plan-month').value;if(!validMonth(value)){$('plan-month').value=currentMonth();return loadPlan();}const [year,month]=value.split('-').map(Number),date=new Date(Date.UTC(year,month-1+delta,1)),next=date.toISOString().slice(0,7);if(validMonth(next)){$('plan-month').value=next;loadPlan();}}
  $('contacts-carrier').addEventListener('change',renderContacts);$('contacts-search').addEventListener('input',renderContacts);$('contacts-refresh').addEventListener('click',loadContacts);
  $('plan-month').addEventListener('change',loadPlan);$('plan-refresh').addEventListener('click',loadPlan);$('plan-previous').addEventListener('click',()=>shiftMonth(-1));$('plan-next').addEventListener('click',()=>shiftMonth(1));$('plan-current').addEventListener('click',()=>{$('plan-month').value=currentMonth();loadPlan();});
  clear();
  window.CustomerTools={clear,setSession(user){clear();identity=String(user.company_id)+'|'+String(user.id);},open(name){if(name==='contacts'&&contacts===null)loadContacts();if(name==='plan')loadPlan();}};
})();
