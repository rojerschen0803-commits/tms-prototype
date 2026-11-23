// Ship123 打单管理 — 前端逻辑
(function() {
'use strict';

// ============ 状态 ============
const state = {
  page: 1,
  pageSize: 10000, // 一页显示全部订单（取消分页）
  keyword: '',
  searchType: 'order', // 'order' | 'tracking'
  status: 'draft', // 默认选定草稿界面
  routeType: '',
  productCode: '',
  carrier: '',
  vendor: '',        // v14.9.10：承运商筛选按「厂商-承运商」配对，所以要带厂商
  items: [],
  total: 0,
  totalBoxes: 0,
  selectedIds: new Set(),
  products: [], // 缓存的物流产品列表
  statusCounts: {},
  statusBoxes: {},   // 各状态的箱数总和
  routeBoxes: {},    // 各线路的箱数总和
  routeCounts: {},
  carrierBoxes: {},  // 各承运商的箱数总和（旧口径，保留）
  vendorCarrierBoxes: {},  // v14.9.10：'<厂商>|<承运商>' -> 箱数
  vendorCarrierCounts: {},
  remoteCount: 0,
  remoteBoxes: 0,
  unreachableCount: 0,
  unreachableBoxes: 0,
  calcFailedCount: 0,
  calcFailedBoxes: 0,
  nonOversizeCount: 0,
  nonOversizeBoxes: 0,
  submitFrom: '',    // 提交时间范围筛选（开始）
  submitTo: '',      // 提交时间范围筛选（结束）
  remote: '',        // 偏远筛选（'1' 表示只看偏远）
  unreachable: '',   // 不可达筛选（'1' 表示只看不可达；v15.3.19）
  calcFailed: '',    // 试算失败筛选（'1' 表示只看物流产品为空的）
  nonOversize: '',   // 非超大件筛选（'1' = 整票没有超大件/超长/超重箱）
  handoffOrderNos: [], // 从TMS交接的本批订单，按主单号精确筛选。
  agentId: '',
  agentOptions: [],
  agentFilterLabel: '',
  // v14.9.8 编辑弹窗：quotes 报价矩阵（vendor|code -> row）、quotesCheapest 最低价那一条、
  // editOrder 当前编辑的订单、productAuto=true 表示下拉里的产品是系统默认选的最低价
  // （不是人工选定 —— 保存时不上锁，见 gatherFormData / api_update_order）。
  quotes: {},
  quotesCheapest: null,
  editOrder: null,
  productAuto: false,
  orderNos: [],      // v15.0.28：只看这一批订单号（货柜详情打开的打单面板），空 = 全部
};

// ============ 嵌入模式（v15.0.28）============
// 货柜详情的「🖨 打单」用 iframe 打开本页：/ship123?embed=1&order_nos=A,B,C[&status=draft][&theme=dark]
//   · 只看这一柜（这一批）单 —— 列表、统计卡片、筛选胶囊的计数都按 order_nos 这一个范围算（后端同参）；
//   · 编辑（含包裹明细）/ 试算结果 / 保存并提交 / 批量打单（ShipOS 逐箱选发件地址）/ 面单
//     全是本页原样的流程，货柜详情那边不另写一套；
//   · 收起顶栏里会跳出本页的按钮（返回首页 / 退出 / 导入 / 新建）—— 外层面板有自己的标题和关闭。
// v15.2.0：非嵌入的 ?from=tms&order_nos=…（OMS_demo 的「TMS 交接」链接）走 applyTmsHandoff，不在这里读。
const PAGE_QS = new URLSearchParams(location.search);
const EMBED = PAGE_QS.get('embed') === '1';
state.orderNos = EMBED ? (PAGE_QS.get('order_nos') || '').split(/[,\s]+/).map(s => s.trim()).filter(Boolean) : [];
if (EMBED && PAGE_QS.has('status')) state.status = PAGE_QS.get('status') || '';
if (EMBED) {
  document.body.classList.add('s123-embed');
  // 外层面板的「🔄 刷新」直接调它（同源 iframe）
  window.s123Reload = () => loadOrders();
}

// ============ 工具函数 ============
function $(sel) { return document.querySelector(sel); }
function $$$(sel) { return document.querySelectorAll(sel); }
function fmtDateTime(s) {
  if (!s) return '-';
  const d = new Date(s.replace(' ', 'T'));
  if (isNaN(d)) return s;
  return `${d.getMonth()+1}月${d.getDate()}日 ${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`;
}
function toast(msg, type='ok') {
  const el = document.createElement('div');
  el.className = `toast-item ${type}`;
  el.textContent = msg;
  $('#toast').appendChild(el);
  setTimeout(() => el.remove(), 3000);
}
async function api(url, opts={}) {
  const submittingIds = submissionIdsForRequest(url, opts);
  submittingIds.forEach(id => receiptPolling.submitting.add(id));
  if (submittingIds.length) scheduleReceiptRefresh(true);
  try {
  const res = await fetch(url, { headers: { 'Content-Type': 'application/json' }, ...opts });
  if (res.status === 401) { location.href = '/login'; return; }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    // 带上状态码与响应体：有的调用方要读错误响应里的结构化字段
    // （v15.0.26：提交 shipos 单没选发件地址时回 400 + need_sender + 逐箱清单）
    const err = new Error(data.error || `HTTP ${res.status}`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
  } finally {
    submittingIds.forEach(id => receiptPolling.submitting.delete(id));
    if (submittingIds.length) scheduleReceiptRefresh();
  }
}

function submissionIdsForRequest(url, options) {
  if (String(options.method || 'GET').toUpperCase() !== 'POST') return [];
  const single = /^\/api\/ship123\/orders\/(\d+)\/submit$/.exec(String(url));
  if (single) return [Number(single[1])];
  if (url !== '/api/ship123/orders/batch-submit') return [];
  try {
    const payload = JSON.parse(options.body || '{}');
    return [...new Set((payload.ids || []).map(Number).filter(id => Number.isInteger(id) && id > 0))];
  } catch { return []; }
}

// ============ 主题 ============
function initTheme() {
  // 嵌入模式跟外层页面的深浅色走（只套用，不写回 localStorage）
  const saved = (EMBED && PAGE_QS.get('theme')) || localStorage.getItem('theme');
  if (saved) document.documentElement.setAttribute('data-theme', saved);
  $('#themeToggle').onclick = () => {
    const cur = document.documentElement.getAttribute('data-theme');
    const next = cur === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    localStorage.setItem('theme', next);
    $('#themeToggle').textContent = next === 'dark' ? '☀️' : '🌙';
  };
  if (saved === 'dark') $('#themeToggle').textContent = '☀️';
}

// ============ 用户 ============
async function initUser() {
  try {
    const me = await api('/api/me');
    if (!me.username) { location.href = '/login'; return; }
    // v15.1.2：「🏭 打单厂商」只有管理员能改（后端同样只认管理员）
    const vs = document.getElementById('btnVendorSwitches');
    if (vs) vs.hidden = me.role !== 'admin';
  } catch { location.href = '/login'; }
  $('#btnLogout').onclick = async () => {
    await api('/api/logout', { method: 'POST' });
    location.href = '/login';
  };
}

// ============ 加载物流产品 ============
// v14.8：物流产品按**厂商**拉取（二级联动的第二级）。
// state.products 仍保留 ship123 那一份 —— 列表页的承运商筛选等老代码还在用它。
const VENDORS = [{ code: 'ship123', label: 'Ship123' }, { code: 'shipos', label: 'ShipOS' },
                 { code: 'dpdpl', label: 'DPD波兰' }];
// v15.1.0：**能选**的厂商以后端为准（/api/ship123/vendors）—— DPD 波兰默认关闭，开没开看服务器 config.json；
// v15.1.2 起还要看「🏭 打单厂商」的开关。
// VENDORS 是全量的显示名（存量 DPD 单在 DPD 关掉以后也得显示成「DPD波兰」）；没拉到之前按老两家算。
let ENABLED_VENDORS = new Set(['shipos']);
async function loadVendors() {
  try {
    const d = await api('/api/ship123/vendors');
    const codes = ((d && d.items) || []).map(v => v.code);
    if (codes.length) ENABLED_VENDORS = new Set(codes);
  } catch (e) {
    console.warn('加载厂商列表失败:', e);
  }
}
// 下拉里能选的厂商；cur = 这一单现在的厂商 —— 关掉的厂商也要留在下拉里，
// 否则 <select> 静默吃掉它的 value，随手一保存就把 DPD 单改成了 ship123。
function selectableVendors(cur) {
  return VENDORS.filter(v => ENABLED_VENDORS.has(v.code) || v.code === cur);
}
// 新建订单默认的厂商：第一家开着的（v15.1.2：Ship123 关掉之后不能再默认它）
function defaultVendor() {
  const v = VENDORS.find(x => ENABLED_VENDORS.has(x.code));
  return v ? v.code : 'ship123';
}

// 厂商码 -> 展示名。v14.9.12：提交相关的提示原来一律写死「Ship123」——
// 操作员明明选了 ShipOS，界面却说「正在提交 Ship123…」，看起来就是「固定提交给 ship123」。
// （后端早就按厂商分发了，是这几句文案在误导。）
function vendorLabel(code) {
  const v = String(code || '').trim() || 'ship123';
  const hit = VENDORS.find(x => x.code === v);
  return hit ? hit.label : v;
}

async function loadProducts(vendor) {
  vendor = vendor || defaultVendor();
  try {
    const data = await api('/api/ship123/products?vendor=' + encodeURIComponent(vendor));
    state.productsByVendor = state.productsByVendor || {};
    state.productsByVendor[vendor] = data.items || [];
    if (vendor === 'ship123') state.products = data.items || [];
    return data.items || [];
  } catch (e) {
    console.warn('加载物流产品失败:', e);
    return [];
  }
}

// ============ 多厂商报价矩阵（v14.8）============
// 后端把「所有厂商 × 所有产品」的价格算好存在 ship123_order_quotes 里，
// 这里一次性拉回来做本地命中 —— 换厂商/产品**不再外呼**，直接显示已算好的价。
async function loadQuotes(orderId) {
  if (!orderId) return;
  try {
    const d = await api('/api/ship123/orders/' + orderId + '/quotes');
    _absorbQuotes(d);   // v14.9.11：只进 state，不再往界面上铺比价列表
  } catch (e) {
    console.warn('加载报价矩阵失败:', e);
  }
}

// 把 /quotes 或 /quote-one 的返回吃进本地状态（两处形状一致：items + cheapest）
function _absorbQuotes(d) {
  state.quotes = {};
  ((d && d.items) || []).forEach(function (q) {
    state.quotes[q.vendor + '|' + q.product_code] = q;
  });
  state.quotesCheapest = (d && d.cheapest) || null;
}

function quoteOf(vendor, code) {
  return (state.quotes || {})[vendor + '|' + code] || null;
}

// 「这条路本来就不通」（v14.9.7 的负缓存产出）≠「该通却没通」。
// 判据只有这一份 —— 矩阵、试算结果弹窗、选中项那一行都用它，免得三处口径漂移。
function _isNaQuote(q) {
  return String((q && q.error) || '').indexOf('[不适用]') === 0;
}

// 建 <option> 时把产品名/承运商挂成 data-*，保存时直接读。
// ⚠️ 原来 gatherFormData 是从 option **文本里猜**的（按 ' - ' 和 ' (' 切字符串）：
//    伪产品的文本里没有 ' - '（「📦 混合（按箱最优）」），切出来 product_name=''、
//    carrier='📦 混合（按箱最优）' —— 编辑这种单随手一保存就把产品名擦掉、
//    承运商写成一串带 emoji 的垃圾。v14.9.8 需求②会主动选中这个伪产品，所以必须先修。
function _productOptionHtml(p, selectedCode) {
  const code = p.product_code;
  const name = p.product_name || '';
  const carrier = p.carrier || '';
  const mark = p.oversize ? '🚚 ' : (code === 'SHIPOS_PER_BOX' ? '📦 ' : '');
  const label = code === 'SHIPOS_PER_BOX'
    ? (mark + (name || '混合（按箱最优）'))
    : (mark + carrier + ' - ' + name + ' (' + code + ')');
  return '<option value="' + escapeHtml(code) + '"'
       + ' data-name="' + escapeHtml(name) + '" data-carrier="' + escapeHtml(carrier) + '"'
       + (selectedCode === code ? ' selected' : '') + '>' + escapeHtml(label) + '</option>';
}

function _priorityShiposProducts(items, order, selectedVendor) {
  const list = Array.isArray(items) ? items.slice() : [];
  if (!order || String(selectedVendor || order.vendor || 'shipos') !== 'shipos') return list;
  const rg = order.terminal_route_group;
  const isOs = !!order.terminal_is_oversize;
  if (isOs && ['sea', 'rail'].includes(rg)) {
    return list.sort((a, b) => Number(String(a.product_code) !== '4807')
      - Number(String(b.product_code) !== '4807'));
  }
  if (!isOs && ['truck', 'economy_air'].includes(rg)) {
    const priority = new Set(['4423', '4444', '423', '444']);
    return list.sort((a, b) => Number(!priority.has(String(a.product_code)))
      - Number(!priority.has(String(b.product_code))));
  }
  return list;
}

// 下拉里没有这个产品码就补一个 option，然后选中它。
// 为什么必须有：矩阵里会出现**不在厂商产品列表里**的码 —— shipos 的「混合（按箱最优）」
// （SHIPOS_PER_BOX，逐箱产品存在 box_details 里）、订单上锁定的、上游已下架的老产品。
// <select> 对不存在的 value 是**静默**吃掉的（value 变成 ''，不报错），所以点比价列表里
// 「混合」那一行以前什么都不会发生（v14.9.3 起的哑 bug，这次顺手修掉）。
function ensureProductOption(psel, code, name, carrier) {
  if (!psel || !code) return false;
  const has = Array.prototype.some.call(psel.options, function (o) { return o.value === code; });
  if (!has) {
    const o = document.createElement('option');
    o.value = code;
    o.dataset.name = name || '';
    o.dataset.carrier = carrier || '';
    o.textContent = (code === 'SHIPOS_PER_BOX' ? '📦 ' : '')
      + (code === 'SHIPOS_PER_BOX' ? (name || '混合（按箱最优）')
                                   : ((carrier ? carrier + ' - ' : '') + (name || code) + ' (' + code + ')'));
    psel.insertBefore(o, psel.options[1] || null);
  }
  psel.value = code;
  return psel.value === code;
}

// ⚠️ v14.9.11：这里原来有个 renderQuoteMatrix() —— 把「所有厂商 × 所有产品」的价格
// 铺成一排 chip（14.9.8 收进了默认折叠的 <details>）。**按需求整块删除**，
// 编辑订单弹窗不再显示各厂商比价。
// 比价没有消失，只是不在这个弹窗里了：
//   · 选中产品自己的价 → 下拉正下方的 #freightPreview（含「只重算该产品」）；
//   · 最低价是哪一个   → #autoPickNote（未锁定的单会自动选中它；锁定的单给「改用」）；
//   · 完整的逐箱 × 逐产品矩阵 → 订单列表那一行的「试算结果」弹窗（showQuoteResult）。
// `loadQuotes()` 仍然要调：state.quotes 给「选中产品的价」做本地命中（不再外呼），
// state.quotesCheapest 给「默认选中最低价」用 —— 只是拉回来不往界面上铺了。

// 切到指定厂商 + 产品（价格已经在 state.quotes 里，不再外呼）。
// 比价列表删掉之后仍有两个调用方：applyCheapestDefault() 的自动选中、
// 以及锁定单那句提示里的「改用 / 再试一次」链接。
// `auto=true` 表示这是**系统默认选中最低价**，不是人工选定 —— 保存时不上锁（见 gatherFormData）。
window.pickQuotedProduct = async function (vendor, code, auto) {
  state.productAuto = !!auto;
  const vsel = document.getElementById('mVendor');
  if (vsel && vsel.value !== vendor) {
    vsel.value = vendor;
    await onVendorChange();
  }
  const psel = document.getElementById('mProduct');
  if (!psel) return;
  const q = quoteOf(vendor, code) || {};
  // 伪产品 / 已下架产品不在下拉里 —— 先补一个 option 再选，否则 select 会静默吃掉
  ensureProductOption(psel, String(code), q.product_name || '', q.carrier || '');
  await window.onProductChange(window.__currentOrderId || null, true);
};

// 第二级联动：换厂商就重拉该厂商的产品，并清空已选产品（两家的产品码不通用）
async function onVendorChange() {
  const vsel = document.getElementById('mVendor');
  const psel = document.getElementById('mProduct');
  if (!vsel || !psel) return;
  const vendorSel = vsel.value || 'ship123';
  // ⚠️ 每次换厂商都**重新拉一次**，不吃缓存：
  //    原来写的是 (cache[vendor]) || await loadProducts(...)，而 JS 里**空数组是 truthy** ——
  //    只要那次拉取失败过一次把 [] 写进缓存，之后再怎么切厂商都会拿到空列表，
  //    表现就是「产品下拉停在原样/变空」。这接口很轻，直接拉最稳。
  psel.disabled = true;
  psel.innerHTML = '<option value="">加载中…</option>';
  let items = [];
  try {
    items = await loadProducts(vendorSel);
  } catch (e) {
    console.warn('切换厂商失败:', e);
  }
  if (!Array.isArray(items)) items = [];
  items = _priorityShiposProducts(items, state.editOrder, vendorSel);
  if (!items.length) {
    psel.innerHTML = '<option value="">该厂商暂无可用产品</option>';
    toast('厂商「' + vendorSel + '」没有拉到物流产品，请刷新重试', 'err');
  } else {
    // v14.9.8：产品名/承运商挂 data-*（见 _productOptionHtml 的注释）；
    // shipos 的伪产品「混合（按箱最优）」只要矩阵里有这一行就补进下拉 ——
    // 它常常**就是最低价**，不补的话需求②的默认选中会落空（select 静默吃掉不存在的 value）。
    const _pb = (vendorSel === 'shipos') ? quoteOf('shipos', 'SHIPOS_PER_BOX') : null;
    const _opts = (_pb ? [{ product_code: 'SHIPOS_PER_BOX',
                            product_name: _pb.product_name || '混合（按箱最优）',
                            carrier: _pb.carrier || '混合' }] : []).concat(items);
    psel.innerHTML = '<option value="">请选择物流产品</option>'
      + _opts.map(function (p) { return _productOptionHtml(p, ''); }).join('');
  }
  psel.disabled = false;
  const pv = document.getElementById('freightPreview');
  if (pv) pv.style.display = 'none';
}

// ============ 统计卡片 ============
const STAT_CARD_DEFS = {
  draft:      { label: '草稿',    cls: 'accent-green' },
  submitted:  { label: '已提交',  cls: 'accent-blue' },
  confirmed:  { label: '已确认',  cls: 'accent-purple' },
  shipped:    { label: '已发货',  cls: 'accent-teal' },
  delivered:  { label: '已送达',  cls: 'accent-olive' },
  error:      { label: '异常',    cls: 'accent-red' },
  // v15.3.15：面单作废 → 重打 / 上传新面单 → 已完成
  completed:  { label: '已完成',  cls: 'accent-blue' },
  cancelled:  { label: '已作废',  cls: 'accent-red' },
};

function calcTotalFreight() {
  const map = {};
  (state.items || []).forEach(o => {
    // v14 修 B16：带 freight_error 的单，金额是「预估」或干脆没试算出来，
    // 不能算进合计 —— 否则台账层面显示的是一个编出来的总数。
    if (o.freight_cost && !o.freight_error) {
      const curr = o.freight_currency || 'EUR';
      map[curr] = (map[curr] || 0) + (parseFloat(o.freight_cost) || 0);
    }
  });
  const parts = Object.entries(map).map(([k, v]) => `${k}${v.toFixed(2)}`);
  return parts.length ? parts.join(' + ') : '—';
}

let receiptSummaryIncremental = false;
function setReceiptSummaryHTML(element, html) {
  if (!element) return;
  if (!receiptSummaryIncremental) { element.innerHTML = html; return; }
  const incoming = document.createElement('div');
  incoming.innerHTML = html;
  const key = (node, index) => node.tagName + '|' + (node.id ||
    (node.hasAttribute('data-agent-id') ? 'agent:' + node.getAttribute('data-agent-id') :
      node.getAttribute('onclick') || index));
  const old = new Map(Array.from(element.children).map((node, index) => [key(node, index), node]));
  let cursor = element.firstElementChild;
  Array.from(incoming.children).forEach((fresh, index) => {
    const identity = key(fresh, index);
    let node = old.get(identity);
    if (node) {
      old.delete(identity);
      if (!node.contains(document.activeElement) || node === document.activeElement) {
        if (node.innerHTML !== fresh.innerHTML) node.replaceChildren(...Array.from(fresh.childNodes));
        for (const attribute of Array.from(node.attributes)) if (!fresh.hasAttribute(attribute.name)) node.removeAttribute(attribute.name);
        for (const attribute of Array.from(fresh.attributes)) if (node.getAttribute(attribute.name) !== attribute.value) node.setAttribute(attribute.name, attribute.value);
      }
    } else node = fresh;
    if (node !== cursor) element.insertBefore(node, cursor);
    cursor = node.nextElementSibling;
  });
  for (const node of old.values()) if (!node.contains(document.activeElement)) node.remove();
}
function renderStats() {
  const counts = state.statusCounts || {};
  const total = state.total;
  const ordered = ['draft','submitted','confirmed','shipped','delivered','error'];
  const activeCards = ordered
    .filter(k => (counts[k] || 0) > 0)
    .map(k => ({ key: k, ...STAT_CARD_DEFS[k] }));

  const totalFreightStr = calcTotalFreight();

  setReceiptSummaryHTML($('#statsRow'), `
    <div class="stat-card accent-blue" style="cursor:pointer;" onclick="setStatusFilter('')">
      <div class="stat-num">${total}<span style="font-size:14px;font-weight:600;">单 · ${state.totalBoxes}箱</span></div>
      <div class="stat-label">全部订单</div>
    </div>
    ${activeCards.map(d => `
      <div class="stat-card ${d.cls}" style="cursor:pointer;" onclick="setStatusFilter('${d.key}')">
        <div class="stat-num">${counts[d.key] || 0}<span style="font-size:14px;font-weight:600;">单 · ${state.statusBoxes[d.key] || 0}箱</span></div>
        <div class="stat-label">${d.label}</div>
      </div>
    `).join('')}
    <div class="stat-card accent-purple" title="当前页面订单的总运费动态汇总">
      <div class="stat-num" style="font-size:18px;font-family:var(--mono);">${totalFreightStr}</div>
      <div class="stat-label">💰 页面总运费</div>
    </div>
  `);
}
window.setStatusFilter = (key) => {
  state.status = state.status === key ? '' : key;
  state.page = 1;
  renderStatusChips();
  updateBatchBar(); // 切换筛选后立即刷新按钮状态
  loadOrders();
};

// ============ 代理商筛选 ============
function updateAgentFilterUrl() {
  const url = new URL(location.href);
  if (state.agentId === '') url.searchParams.delete('agent_id');
  else url.searchParams.set('agent_id', state.agentId);
  history.replaceState(null, '', url.pathname + url.search + url.hash);
}

function renderAgentChips() {
  const el = $('#agentChips');
  if (!el) return;
  const options = [...state.agentOptions];
  const labelOf = agent => String(agent.name || agent.full_name || '').trim() || (agent.id === 0 ? '虾远' : `代理商 ID${agent.id}`);
  const selected = options.find(agent => String(agent.id) === state.agentId);
  if (selected) state.agentFilterLabel = labelOf(selected);
  if (state.agentId !== '' && !selected) {
    options.push({ id: Number(state.agentId), name: state.agentFilterLabel || (state.agentId === '0' ? '虾远' : `代理商 ID${state.agentId}`), count: 0, boxes: 0 });
  }
  const names = new Map();
  for (const agent of options) {
    const name = labelOf(agent);
    names.set(name, (names.get(name) || 0) + 1);
  }
  const count = options.reduce((sum, agent) => sum + (agent.count || 0), 0);
  const boxes = options.reduce((sum, agent) => sum + (agent.boxes || 0), 0);
  setReceiptSummaryHTML(el, `<span style="font-size:12px;color:var(--text-3);font-weight:600;">代理商:</span>`
    + `<button class="chip ${state.agentId === '' ? 'active' : ''}" data-agent-id="" onclick="setAgentFilter(this.dataset.agentId)">全部代理商<span class="chip-count">${count}单·${boxes}箱</span></button>`
    + options.map(agent => {
      const id = String(agent.id);
      const name = labelOf(agent);
      const label = names.get(name) > 1 || name === '全部代理商' ? `${name}（ID${id}）` : name;
      return `<button class="chip ${state.agentId === id ? 'active' : ''}" data-agent-id="${escapeHtml(id)}" onclick="setAgentFilter(this.dataset.agentId)">${escapeHtml(label)}<span class="chip-count">${agent.count || 0}单·${agent.boxes || 0}箱</span></button>`;
    }).join(''));
}

window.setAgentFilter = (value) => {
  const id = String(value ?? '');
  if (id !== '' && !/^(0|[1-9]\d*)$/.test(id)) return;
  clearTimeout(searchTimer);
  state.agentId = state.agentId === id ? '' : id;
  state.agentFilterLabel = '';
  state.page = 1;
  state.selectedIds.clear();
  updateAgentFilterUrl();
  renderAgentChips();
  updateBatchBar();
  return loadOrders();
};

// ============ 状态筛选 chips ============
function renderStatusChips() {
  const defs = [
    { key: '', label: '全部' },
    { key: 'draft', label: '草稿' },
    { key: 'submitted', label: '已提交' },
    { key: 'completed', label: '已完成' },
    { key: 'cancelled', label: '已作废' },
    { key: 'error', label: '异常' },
  ];
  const totalCount = state.total;
  const totalBoxes = state.totalBoxes;
  setReceiptSummaryHTML($('#statusChips'), defs.map(d => {
    const cnt = d.key ? (state.statusCounts?.[d.key] || 0) : totalCount;
    const boxes = d.key ? (state.statusBoxes?.[d.key] || 0) : totalBoxes;
    return `
    <button class="chip ${state.status === d.key ? 'active' : ''}" onclick="setStatusFilter('${d.key}')">
      ${d.label}<span class="chip-count">${cnt}单·${boxes}箱</span>
    </button>
  `;
  }).join(''));
}

// ============ 线路筛选 ============
const ROUTE_TYPES = ['海运', '铁路', '空运', '卡航', '快铁'];
function renderRouteChips() {
  const el = $('#routeChips');
  if (!el) return;
  const totalBoxes = state.totalBoxes;
  setReceiptSummaryHTML(el, `
    <span style="font-size:12px;color:var(--text-3);font-weight:600;">线路:</span>
    <button class="chip ${state.routeType === '' ? 'active' : ''}" onclick="setRouteFilter('')">全部<span class="chip-count">${state.total}单·${totalBoxes}箱</span></button>
    ${ROUTE_TYPES.map(r => {
      const boxes = state.routeBoxes?.[r] || 0;
      const count = state.routeCounts?.[r] || 0;
      return `<button class="chip ${state.routeType === r ? 'active' : ''}" onclick="setRouteFilter('${r}')">${r}<span class="chip-count">${count}单·${boxes}箱</span></button>`;
    }).join('')}
  `);
}
window.setRouteFilter = (r) => {
  state.routeType = state.routeType === r ? '' : r;
  state.page = 1;
  renderRouteChips();
  loadOrders();
};

// ============ 承运商（厂商-承运商）============
// v14.9.10 需求：订单列表里的承运商要带上平台厂商，比如 ship123-DHL。
// 为什么这不是纯装饰：实测库里 **DPD 和 DHL 两家都有** ——
// ship123-DPD 775 单 / shipos-DPD 67 单、shipos-DHL 23 单 / ship123-DHL 2 单。
// 只写 "DPD" 看不出这单走的是哪个平台，而两家的出单方式、面单来源、对账口径都不同。
function vendorCarrierLabel(vendor, carrier) {
  const v = String(vendor || '').trim() || defaultVendor();
  const c = String(carrier || '').trim();
  return c ? (v + '-' + c) : v;    // 还没试算出产品的草稿只显示厂商
}

function renderCarrierChips() {
  // v14.9.10：胶囊按「厂商-承运商」配对，而且**从真实数据来**。
  // 原来是 state.products.map(p => p.carrier) —— 那是 **ship123 的产品列表**，
  // 于是 shipos 独有的承运商（GEL / DSV / 混合）永远没有胶囊、点都点不到；
  // 反过来，产品表里有而库里一单都没有的承运商会挂一个「0箱」的死胶囊。
  const map = { ...(state.vendorCarrierBoxes || {}) };
  // Keep the selected carrier available for cancelling even when its result is empty.
  if (state.carrier) map[`${state.vendor || 'ship123'}|${state.carrier}`] ??= 0;
  const rows = Object.keys(map).map(k => {
    const i = k.indexOf('|');
    return { vendor: k.slice(0, i), carrier: k.slice(i + 1), boxes: map[k], count: state.vendorCarrierCounts?.[k] || 0 };
  }).filter(r => r.carrier).sort((a, b) => b.boxes - a.boxes);
  if (!rows.length) { setReceiptSummaryHTML($('#carrierChips'), ''); return; }
  setReceiptSummaryHTML($('#carrierChips'), rows.map(r => {
    const on = (state.vendor === r.vendor && state.carrier === r.carrier);
    const label = vendorCarrierLabel(r.vendor, r.carrier);
    return `<button class="chip ${on ? 'active' : ''}"`
      + ` onclick="setCarrierFilter(${jsLit(r.vendor)}, ${jsLit(r.carrier)})"`
      + ` title="${escapeHtml(label)}：${r.boxes} 箱">${escapeHtml(label)}`
      + `<span class="chip-count">${r.count}单·${r.boxes}箱</span></button>`;
  }).join(''));
}
window.setCarrierFilter = (vendor, carrier) => {
  const on = (state.vendor === vendor && state.carrier === carrier);
  state.vendor = on ? '' : vendor;      // 再点一下取消筛选
  state.carrier = on ? '' : carrier;
  state.page = 1;
  renderCarrierChips();
  loadOrders();
};

// ============ 偏远筛选 ============
function renderRemoteChip() {
  setReceiptSummaryHTML($('#remoteChips'), `
    <button class="chip ${state.remote === '1' ? 'active' : ''}" onclick="setRemoteFilter()">偏远<span class="chip-count">${state.remoteCount}单·${state.remoteBoxes}箱</span></button>
    <button class="chip ${state.unreachable === '1' ? 'active' : ''}" onclick="setUnreachableFilter()" title="不可达：该物流商根本不派送这个邮编（工具 → 不可达邮编里维护）">不可达<span class="chip-count">${state.unreachableCount}单·${state.unreachableBoxes}箱</span></button>
    <button class="chip ${state.nonOversize === '1' ? 'active' : ''}" onclick="setNonOversizeFilter()">非超大件<span class="chip-count">${state.nonOversizeCount}单·${state.nonOversizeBoxes}箱</span></button>
  `);
}
window.setRemoteFilter = () => {
  state.remote = state.remote === '1' ? '' : '1';
  state.page = 1;
  renderRemoteChip();
  loadOrders();
};

// 不可达筛选（v15.3.19）：与「偏远」是两个独立开关 —— 一条邮编可以既偏远（某家加偏远费）
// 又不可达（另一家根本不派送），两个都点上就是「两者都命中」的单。
// ⚠️ 必须挂在 window 上：这份 app.js 整体是个 IIFE，胶囊上的内联 onclick 只找得到 window.*。
window.setUnreachableFilter = () => {
  state.unreachable = state.unreachable === '1' ? '' : '1';
  state.page = 1;
  renderRemoteChip();
  loadOrders();
};
window.setNonOversizeFilter = () => {
  state.nonOversize = state.nonOversize === '1' ? '' : '1';
  state.page = 1;
  renderRemoteChip();
  loadOrders();
};

// ============ 试算失败筛选 ============
function renderCalcFailedChip() {
  setReceiptSummaryHTML($('#calcFailedChips'), `
    <button class="chip ${state.calcFailed === '1' ? 'active' : ''}" onclick="setCalcFailedFilter()">试算失败<span class="chip-count">${state.calcFailedCount}单·${state.calcFailedBoxes}箱</span></button>
  `);
}
window.setCalcFailedFilter = () => {
  state.calcFailed = state.calcFailed === '1' ? '' : '1';
  state.page = 1;
  renderCalcFailedChip();
  loadOrders();
};

// ============ 订单列表 ============
let orderLoadSequence = 0;
let orderListRequest = null;
const receiptPolling = { timer: null, submitting: new Set(), started: false };
function receiptPageActive() {
  return !document.hidden;
}
function receiptRefreshNeeded() {
  // calc_pending（v15.0.28 后台试算队列里的单）也算「还会变」：算完运费自动出现，不用手点刷新
  return state.items.some(order => receiptPolling.submitting.has(order.id) || !!order.calc_pending ||
    !!(order.receipt_sync && order.receipt_sync.pending) ||
    (order.packages || []).some(pkg => !!(pkg.receipt_sync && pkg.receipt_sync.pending)));
}
function scheduleReceiptRefresh(immediate=false) {
  clearTimeout(receiptPolling.timer);
  receiptPolling.timer = null;
  if (!receiptPolling.started) return;
  const needed = receiptRefreshNeeded();
  if (!needed || !receiptPageActive() || orderListRequest) return;
  receiptPolling.timer = setTimeout(() => {
    receiptPolling.timer = null;
    if (receiptPageActive() && receiptRefreshNeeded()) loadOrders({ background: true });
  }, immediate ? 0 : (typeof document.hasFocus !== 'function' || document.hasFocus()) ? 3000 : 10000);
}
function initReceiptPolling() {
  if (receiptPolling.started) return;
  receiptPolling.started = true;
  document.addEventListener('visibilitychange', () => scheduleReceiptRefresh(!document.hidden));
  window.addEventListener('focus', () => scheduleReceiptRefresh(true));
  window.addEventListener('blur', () => scheduleReceiptRefresh());
  window.addEventListener('pagehide', () => {
    clearTimeout(receiptPolling.timer);
    if (orderListRequest) orderListRequest.controller.abort();
  });
  scheduleReceiptRefresh();
}
async function loadOrders({ background=false }={}) {
  if (background && orderListRequest) return;
  if (orderListRequest) orderListRequest.controller.abort();
  const sequence = ++orderLoadSequence;
  const controller = typeof AbortController === 'function' ? new AbortController() : { signal: undefined, abort() {} };
  orderListRequest = { sequence, controller };
  clearTimeout(receiptPolling.timer);
  const params = new URLSearchParams({
    page: state.page, page_size: state.pageSize,
    keyword: state.keyword, status: state.status,
    product_code: state.productCode, carrier: state.carrier, vendor: state.vendor,
    search_type: state.searchType, route_type: state.routeType,
    submit_from: state.submitFrom, submit_to: state.submitTo,
    remote: state.remote, unreachable: state.unreachable, calc_failed: state.calcFailed,
    non_oversize: state.nonOversize,
    // v15.0.28 嵌入范围（货柜详情面板）优先；其次 v15.2.0 从 TMS 交接过来的这一批
    order_nos: (state.orderNos.length ? state.orderNos : state.handoffOrderNos).join(','),
    agent_id: state.agentId,
    _t: Date.now(),
  });
  try {
  const data = await api(`/api/ship123/orders?${params}`, { signal: controller.signal });
  if (sequence !== orderLoadSequence || !data) return;
  state.items = data.items || [];
  state.total = data.total || 0;
  state.totalBoxes = data.total_boxes || 0;
  state.statusCounts = data.status_counts || {};
  state.statusBoxes = data.status_boxes || {};
  state.routeBoxes = data.route_boxes || {};
  state.routeCounts = data.route_counts || {};
  state.carrierBoxes = data.carrier_boxes || {};
  state.vendorCarrierBoxes = data.vendor_carrier_boxes || {};
  state.vendorCarrierCounts = data.vendor_carrier_counts || {};
  state.remoteCount = data.remote_count || 0;
  state.remoteBoxes = data.remote_boxes || 0;
  state.unreachableCount = data.unreachable_count || 0;
  state.unreachableBoxes = data.unreachable_boxes || 0;
  state.calcFailedCount = data.calc_failed_count || 0;
  state.calcFailedBoxes = data.calc_failed_boxes || 0;
  state.nonOversizeCount = data.non_oversize_count || 0;
  state.nonOversizeBoxes = data.non_oversize_boxes || 0;
  state.agentOptions = data.agent_options || [];
  if (Object.hasOwn(data, 'selected_agent_id')) {
    const agentId = data.selected_agent_id == null ? '' : String(data.selected_agent_id);
    if (state.agentId !== agentId) {
      state.agentId = agentId;
      updateAgentFilterUrl();
    }
  }
  if (!background) state.selectedIds.clear();
  receiptSummaryIncremental = background;
  try {
  renderAgentChips();
  renderStats();
  renderStatusChips();
  renderRouteChips();
  renderCarrierChips();
  renderRemoteChip();
  renderCalcFailedChip();
  renderPagination(data.total_pages || 1);
  } finally { receiptSummaryIncremental = false; }
  renderTable({ incremental: background });
  updateBatchBar();
  scheduleEmbedRefresh();
  } catch (error) {
    if (error.name !== 'AbortError' && !background) throw error;
  } finally {
    if (orderListRequest && orderListRequest.sequence === sequence) {
      orderListRequest = null;
      scheduleReceiptRefresh();
    }
  }
}

// v15.0.28：嵌入模式下列表里还有「试算中」的单 → 8 秒后自己再拉一次，算完的运费自动出现。
// 但只在**没勾选、没开弹窗**的时候刷（loadOrders 会清空勾选，弹窗里可能正在编辑），否则顺延。
let _embedRefreshTimer = null;
function scheduleEmbedRefresh() {
  if (!EMBED) return;
  clearTimeout(_embedRefreshTimer);
  if (!state.items.some(o => o.calc_pending)) return;
  _embedRefreshTimer = setTimeout(() => {
    const busy = state.selectedIds.size > 0 || ['modalRoot', 'senderModalRoot', 'senderMgrRoot']
      .some(id => { const el = document.getElementById(id); return el && el.innerHTML.trim(); });
    if (busy) { scheduleEmbedRefresh(); return; }
    loadOrders().catch(() => {});
  }, 8000);
}

const STATUS_MAP = {
  draft: { label: '草稿', cls: 'status-draft' },
  submitted: { label: '已提交', cls: 'status-submitted' },
  confirmed: { label: '已确认', cls: 'status-confirmed' },
  shipped: { label: '已发货', cls: 'status-shipped' },
  delivered: { label: '已送达', cls: 'status-delivered' },
  // v15.3.15：cancelled = 面单已作废（等重打 / 上传新面单）；completed = 面单已到手、打单完成
  cancelled: { label: '已作废', cls: 'status-cancelled' },
  completed: { label: '已完成', cls: 'status-completed' },
  error: { label: '异常', cls: 'status-error' },
};

// 国家代码 → 中文名映射
const COUNTRY_NAME_MAP = {
  'FR': '法国', 'DE': '德国', 'GB': '英国', 'US': '美国', 'IT': '意大利',
  'ES': '西班牙', 'NL': '荷兰', 'BE': '比利时', 'AT': '奥地利', 'PL': '波兰',
  'CZ': '捷克', 'SE': '瑞典', 'DK': '丹麦', 'FI': '芬兰', 'PT': '葡萄牙',
  'IE': '爱尔兰', 'LU': '卢森堡', 'HU': '匈牙利', 'SK': '斯洛伐克',
  'SI': '斯洛文尼亚', 'HR': '克罗地亚', 'RO': '罗马尼亚', 'BG': '保加利亚',
  'LT': '立陶宛', 'LV': '拉脱维亚', 'EE': '爱沙尼亚', 'GR': '希腊',
  'CY': '塞浦路斯', 'MT': '马耳他', 'CH': '瑞士', 'NO': '挪威',
  'CA': '加拿大', 'AU': '澳大利亚', 'NZ': '新西兰', 'JP': '日本',
  'KR': '韩国', 'SG': '新加坡', 'CN': '中国', 'HK': '中国香港',
  'TW': '中国台湾', 'MO': '中国澳门', 'MX': '墨西哥', 'BR': '巴西',
  'IN': '印度', 'TH': '泰国', 'MY': '马来西亚', 'PH': '菲律宾',
  'VN': '越南', 'ID': '印度尼西亚', 'RU': '俄罗斯', 'UA': '乌克兰',
  'TR': '土耳其', 'IL': '以色列', 'AE': '阿联酋', 'SA': '沙特阿拉伯',
  'ZA': '南非', 'EG': '埃及', 'AR': '阿根廷', 'CL': '智利',
  'CO': '哥伦比亚', 'PE': '秘鲁', 'EC': '厄瓜多尔',
};
function getCountryName(code) {
  return COUNTRY_NAME_MAP[(code || '').toUpperCase()] || (code || '-');
}

// ============ 列定义（v15.0.16：列宽只在这里出现一次）============
/* 为什么要有这张表 —— 列宽原来**压根没有定义**，靠 `table-layout: auto` 让浏览器
   按内容猜，另外在共享的 style.css 里还有三条**按位置**写的规则
   （`.order-table td:nth-child(10/11/12)`）。两件事都出过问题：

   ① 按位置写的规则会随着加列**整体错位**。这张表的列数半年加过两次
      （14.9.10 的「厂商-承运商」、15.0.15 的「代理商」），于是上一版起
      `max-width:170px + 省略号` 落到了「运费」头上、`text-align:right` 落到了
      「操作」头上 —— 而且那三条规则其实是给**柜子详情页那张表**写的
      （两张表共用 `.order-table` 和 `id="orderTable"`）。
      => 列宽从此按**列名**定义、由 renderTable 下发到 <th>，列怎么挪都不会错。

   ② `table-layout: auto` 下，**一行里最长的那格决定整列宽度**。实测生产库
      100 单/视图（CJK 按 2 个字符位算，脚本见 verify/ship123_columns_check.py 的注释）：

        列              中位  p95   最长   最多行
        订单号           13   13    13     2
        代理商            4    4     4     1
        厂商-承运商       11   11    17     1
        国家              6    6    25     1   ← 偏远徽标 `偏远·DHL,DHL Paket`
        物流产品         12   13    41     1   ← `混合（1×德国-DHL-泛欧 + …）`
        分箱号           15   15    16    33
        运单号           14   14    88    33   ← 出单失败原因
        重量/件数        13   14    15     1
        运费              8    9     9     1
        异常原因         38  144   393     1

      长尾比 p95 宽 6 倍。于是「这一页里恰好有一单出单失败」就能把运单号列拽到
      6 倍宽，把订单号、分箱号这些**标识类**列挤到换行 —— 翻页时列宽还会跟着变。
      => 宽度按 p95 定，长尾交给省略号（带 title）或列内换行；
         `table-layout: fixed` 让声明的宽度说话，翻页不再跳。

   取舍写在这儿：标识类列（订单号/分箱号/运单号）**宁可横向滚动也不许换行** ——
   换行的单号比滚动条难用得多。富余宽度全给「物流产品」（flex 列），它是唯一
   「越宽越有用」的列。整表最小宽度由 tableMinWidth() 从本表算出（1512px @全部/草稿），
   窄屏时 .order-table-wrap 横向滚动。 */
function validTerminalTracking(value) {
  const tracking = String(value || '').trim();
  return tracking.length > 0 && tracking.length <= 300 && !/^STB/i.test(tracking) && !/[\s\x00,;、，；]/.test(tracking);
}

function isTerminalBoxAwaitingReview(box) {
  // v15.3.15：人工上传面单的箱不等运单号（terminal_manual）—— 作废重打之后箱上还留着
  // 对方订单号与 terminal_attempt（terminal_reset 故意留的），不排掉它这一行会一直挂着核对按钮。
  return !!(box && box.printed && !box.voided && !box.terminal_voided && !box.terminal_manual &&
    String(box.terminal_attempt || '').trim() &&
    String(box.shipos_orderid || box.ship123_order_id || '').trim() && !validTerminalTracking(box.tracking_no));
}

function needsTerminalBoxReview(order) {
  if (!order || order.status === 'cancelled' || !Array.isArray(order.box_details)) return false;
  return order.box_details.some(isTerminalBoxAwaitingReview);
}

function reconcileOrderRows(tbody, html) {
  const incoming = document.createElement('tbody');
  incoming.innerHTML = html;
  const rows = new Map(Array.from(tbody.children).map(row => [row.dataset.orderId, row]));
  const scrolls = Array.from(document.querySelectorAll('.order-table-wrap')).map(node => [node, node.scrollLeft, node.scrollTop]);
  const scrollX = window.scrollX, scrollY = window.scrollY;
  let cursor = tbody.firstElementChild;
  for (const fresh of Array.from(incoming.children)) {
    const id = fresh.dataset.orderId;
    let row = rows.get(id);
    if (row && id) {
      rows.delete(id);
      if (row.style.cssText !== fresh.style.cssText) row.style.cssText = fresh.style.cssText;
      Array.from(fresh.children).forEach((cell, index) => {
        const current = row.children[index];
        if (!current || current.classList.contains('col-check') || current.contains(document.activeElement)) return;
        if (current.innerHTML !== cell.innerHTML) current.replaceChildren(...Array.from(cell.childNodes));
      });
      const checkbox = row.querySelector('.row-check');
      if (checkbox) checkbox.checked = state.selectedIds.has(Number(id));
    } else row = fresh;
    if (row !== cursor) tbody.insertBefore(row, cursor);
    cursor = row.nextElementSibling;
  }
  for (const row of rows.values()) {
    if (!row.contains(document.activeElement)) row.remove();
  }
  for (const [node, left, top] of scrolls) { node.scrollLeft = left; node.scrollTop = top; }
  if (window.scrollX !== scrollX || window.scrollY !== scrollY) window.scrollTo(scrollX, scrollY);
}

const COL = {
  check:         { title: '<input type="checkbox" id="checkAllTop">', width: '36px' },
  order_no:      { title: '订单号',      width: '122px' },   // 13 位单号（等宽 ≈98px）+ 下面一行线路徽标
  agent:         { title: '代理商',      width: '82px' },    // 简称 2~4 字 + 人工指定的 ✎
  carrier:       { title: '厂商-承运商',  width: '130px' },   // 最长 `ship123-DHL PAKET`
  country:       { title: '国家',        width: '102px' },   // 国名胶囊；偏远徽标换到第二行
  product:       { title: '物流产品',    flex: true, minWidth: '140px' },  // 富余宽度给它
  packages:      { title: '分箱号',      width: '146px' },   // `XY12853008873-10` 16 位
  tracking_no:   { title: '运单号',      width: '150px' },   // p95 14 位；出单失败原因在列内换行
  weight_boxes:  { title: '重量/件数',   width: '120px' },   // `251.28kg / 11件`（带空格，所以留 nowrap + 多给 4px）
  freight:       { title: '运费',        width: '102px' },   // `EUR125.55` + 预估/失败提示行
  created_at:    { title: '创建时间',    width: '110px' },   // `10月23日 17:05`
  error_reasons: { title: '报错原因',    flex: true, minWidth: '220px' },  // 异常视图的主内容
  // 操作列按**本视图真有几个按钮**定宽（按钮 = 文字 + 16px 内边距 + 4px 外边距）。
  // v15.3.1 起第 3 个按钮起收进「更多 ▾」（rowActionsHtml），所以只数**留在外面的两个 + 更多**：
  //   草稿行：提交43 + 编辑43 + 更多56 = 142 → 166；「补打剩余 N 件」更宽，table-layout:auto 会撑开。
  // 「全部」视图里混着草稿行，所以也按草稿行算。
  actions:       { title: '操作',        width: '180px' },
};

/** 取一列的定义（**复制一份**，带上 key）。`over` 用来按视图改标题/宽度。 */
function col(key, over) {
  return Object.assign({ key: key }, COL[key], over || {});
}

/** <th> 的 style —— 必须拼成**一个** style 属性。
 *  原来是 `${c.width ? 'style=…' : ''} ${c.minWidth ? 'style=…' : ''}`：
 *  同时给了 width 和 minWidth 时会吐出**两个 style=**，HTML 解析器只认第一个、
 *  后一个被静默丢掉。以前没人踩到只是因为当时没有一列同时写两个值。 */
function thStyle(c) {
  const parts = [];
  if (c.width) parts.push(`width:${c.width}`);
  if (c.minWidth) parts.push(`min-width:${c.minWidth}`);
  if (c.maxWidth) parts.push(`max-width:${c.maxWidth}`);
  return parts.length ? ` style="${parts.join(';')}"` : '';
}

/** 整表最小宽度 = 各固定列之和 + flex 列的下限。
 *  **从列定义算出来**，不写死在 CSS 里 —— 写死的话加一列就过期，
 *  而 table-layout:fixed 在容器比它窄时会把所有列按比例压扁（内容被裁）。 */
function tableMinWidth(cfg) {
  return cfg.columns.reduce(
    (sum, c) => sum + (parseInt((c.flex ? c.minWidth : c.width) || '0', 10) || 0), 0);
}

/** 给这一格打上 `col-<列名>` 类 —— CSS 以后按列名排版，不再数 nth-child。 */
function colTd(html, key) {
  return html.replace(/<td(\s+class="([^"]*)")?/,
    (_m, _attr, cls) => `<td class="col-${key}${cls ? ' ' + cls : ''}"`);
}

// ============ VIEW_CONFIG (统一页面配置表) ============
const VIEW_CONFIG = {
  all: {
    columns: [
      col('check'), col('order_no'), col('agent'), col('carrier'), col('country'),
      col('product'), col('packages'), col('tracking_no'), col('weight_boxes'),
      col('freight'), col('created_at'), col('actions'),
    ],
    batchButtons: ['copy', 'submit', 'labels', 'delete']
  },
  draft: {
    columns: [
      col('check'), col('order_no'), col('agent'), col('carrier'), col('country'),
      col('product'), col('packages'), col('tracking_no'), col('weight_boxes'),
      col('freight'), col('created_at'), col('actions'),
    ],
    batchButtons: ['copy', 'submit', 'delete']
  },
  submitted: {
    columns: [
      col('check'), col('order_no'), col('agent'), col('carrier'), col('country'),
      col('product'), col('packages'), col('tracking_no'), col('weight_boxes'),
      col('freight'),
      // 已提交视图这一列显示「提交时间」，且列头上还挂着日期范围徽标
      col('created_at', { title: '提交时间', width: '124px' }),
      // 已提交行：详情43 + 📄面单57 留在外面（最常用），试算结果 / 删除 进「更多 ▾」= 156 → 180
      col('actions', { width: '180px' }),
    ],
    batchButtons: ['copy', 'labels', 'delete']
  },
  // v15.3.15：已完成（面单在手，含人工上传的）与已作废（等重打 / 上传新面单）
  completed: {
    columns: [
      col('check'), col('order_no'), col('agent'), col('carrier'), col('country'),
      col('product'), col('packages'), col('tracking_no'), col('weight_boxes'),
      col('freight'), col('created_at', { title: '提交时间', width: '124px' }),
      col('actions', { width: '180px' }),
    ],
    batchButtons: ['copy', 'labels', 'delete']
  },
  cancelled: {
    columns: [
      col('check'), col('order_no'), col('agent'), col('carrier'), col('country'),
      col('product'), col('packages'), col('weight_boxes'),
      col('freight'), col('created_at', { title: '提交时间', width: '124px' }),
      col('actions', { width: '208px' }),
    ],
    batchButtons: ['copy', 'delete']
  },
  error: {
    columns: [
      col('check'), col('order_no'), col('agent'), col('country'),
      col('error_reasons'), col('packages'), col('weight_boxes'), col('created_at'),
      // 异常行：✏️修改地址66 + 试算结果66 留在外面，删除进「更多 ▾」= 188 → 208
      col('actions', { width: '208px' }),
    ],
    batchButtons: ['copy', 'move_draft', 'delete']
  }
};

// ============ 操作列：「更多 ▾」折叠（v15.3.1） ============
// 需求：「操作列按钮超过两个（提交、编辑）时，第三个按钮变成更多下拉选择」。
// 前两个直接显示，第 3 个起进菜单；只有两个及以内的行**不出现**「更多」。
// 菜单用 position:fixed（样式在 static/style.css 的 .action-more-menu）：.order-table-wrap 是
// overflow:auto，absolute 子菜单会被表格容器裁掉，最后几行根本点不到。
const ROW_ACTIONS_VISIBLE = 2;

/** 把本行的按钮 HTML 数组变成「前两个 + 更多 ▾」。 */
function rowActionsHtml(items) {
  const head = items.slice(0, ROW_ACTIONS_VISIBLE).join('');
  const rest = items.slice(ROW_ACTIONS_VISIBLE);
  if (!rest.length) return head;
  return head + `<span class="action-more">`
    + `<button type="button" class="btn btn-sm btn-ghost action-more-btn" aria-haspopup="menu" aria-expanded="false" onclick="toggleActionMore(event)">更多 ▾</button>`
    + `<span class="action-more-menu" role="menu" hidden>`
    + rest.map(h => `<span class="action-more-item" role="none">${h}</span>`).join('')
    + `</span></span>`;
}

let _openActionMore = null;

function closeActionMore() {
  if (!_openActionMore) return;
  _openActionMore.menu.hidden = true;
  _openActionMore.btn.setAttribute('aria-expanded', 'false');
  _openActionMore = null;
}

function toggleActionMore(ev) {
  // 列表会整表重建，所以每次点击都从事件目标重新找节点，不缓存「哪一行的菜单」。
  ev.stopPropagation();
  const btn = ev.currentTarget;
  const wrap = btn.closest('.action-more');
  const menu = wrap && wrap.querySelector('.action-more-menu');
  if (!menu) return;
  if (_openActionMore && _openActionMore.menu === menu) { closeActionMore(); return; }
  closeActionMore();
  menu.hidden = false;
  menu.style.visibility = 'hidden';
  const r = btn.getBoundingClientRect();
  const mw = menu.offsetWidth;
  const mh = menu.offsetHeight;
  const left = Math.max(8, Math.min(r.right - mw, window.innerWidth - mw - 8));
  let top = r.bottom + 4;
  if (top + mh > window.innerHeight - 8) top = Math.max(8, r.top - mh - 4);  // 最后几行往上翻
  menu.style.left = left + 'px';
  menu.style.top = top + 'px';
  menu.style.visibility = '';
  btn.setAttribute('aria-expanded', 'true');
  menu.onclick = () => closeActionMore();   // 点菜单项先跑它自己的 onclick，再收起
  _openActionMore = { btn, menu };
}

// 页面的按钮走 inline onclick（全局作用域求值），IIFE 里的函数必须显式挂到 window，
// 否则点了静默没反应 —— 与 test_frontend_wiring.py 拦的是同一类问题。
window.toggleActionMore = toggleActionMore;

document.addEventListener('click', ev => {
  if (!_openActionMore) return;
  if (_openActionMore.menu.contains(ev.target) || _openActionMore.btn.contains(ev.target)) return;
  closeActionMore();
});
document.addEventListener('keydown', ev => { if (ev.key === 'Escape') closeActionMore(); });
window.addEventListener('resize', closeActionMore);
window.addEventListener('scroll', closeActionMore, true);

function renderTable({ incremental=false }={}) {
  const curStatus = state.status || 'all';
  const viewKey = (curStatus === 'submitted' || curStatus === 'confirmed' || curStatus === 'shipped' || curStatus === 'delivered')
    ? 'submitted'
    : (VIEW_CONFIG[curStatus] ? curStatus : 'all');
  const cfg = VIEW_CONFIG[viewKey];

  // 1. 动态渲染 <thead>
  // v15.0.16：整表最小宽度按本视图的列定义算（table-layout:fixed 在容器更窄时
  // 会把所有列按比例压扁、内容被裁 —— 给足 min-width，让外层 wrap 去横向滚动）。
  const _tbl = $('#orderTable');
  if (_tbl) _tbl.style.minWidth = tableMinWidth(cfg) + 'px';

  const thead = $('#orderTableHead');
  if (thead && !incremental) {
    thead.innerHTML = `
      <tr>
        ${cfg.columns.map(c => {
          // 列宽只从列定义来，且**只拼一个 style 属性**（见 thStyle 的注释）；
          // class="col-<列名>" 让 CSS 按列名排版，不再数 nth-child。
          // 已提交视图的「提交时间」列：可点击 + 范围 label，宽度走同一个 thStyle ——
          // 原来这条分支只认 minWidth、把 width 丢了，于是这一列和别的视图不一样宽。
          if (c.key === 'created_at' && viewKey === 'submitted') {
            return `<th class="col-${c.key} date-col-head" id="submitDateHead"${thStyle(c)}>${c.title} 📅 <span class="date-range-label empty" id="submitDateLabel"></span></th>`;
          }
          // v15.0.34：多选后这一格变成「改厂商」下拉（已提交视图不能改厂商，不给）。
          // v15.2.0（OMS_demo 合入）：没勾选时列头标题本身是「⇄ 切换承运商」入口 —— 勾选订单后按所选承运商
          //   逐单重新试算、取整票最低价的产品（/api/ship123/orders/switch-carrier）；勾选后这一格换成上面那个
          //   下拉（用已有试算结果改厂商），「⇄ 切换承运商」则在批量操作栏里。
          if (c.key === 'carrier') {
            const switchLink = `<button type="button" class="carrier-switch-link" onclick="openCarrierSwitch()" title="勾选订单后切换承运商，并试算最低运费">${c.title} ⇄</button>`;
            return `<th class="col-${c.key}"${thStyle(c)}>${viewKey !== 'submitted' ? vendorPickHead(c.title, switchLink) : switchLink}</th>`;
          }
          return `<th class="col-${c.key}"${thStyle(c)}>${c.title}</th>`;
        }).join('')}
      </tr>
    `;
    if ($('#checkAllTop')) {
      $('#checkAllTop').onchange = () => {
        const checked = $('#checkAllTop').checked;
        state.items.forEach(o => {
          if (checked) state.selectedIds.add(o.id);
          else state.selectedIds.delete(o.id);
        });
        renderTable();
        updateBatchBar();
      };
    }
    // 绑定「提交时间」列头点击（打开日期范围选择器）
    if (viewKey === 'submitted' && $('#submitDateHead')) {
      $('#submitDateHead').onclick = () => openDateRange();
      updateSubmitDateLabel();
    }
    syncVendorPickHead();
  }

  // 2. 动态渲染 <tbody>
  const tbody = $('#orderTableBody');
  if (!state.items.length) {
    tbody.innerHTML = `<tr><td colspan="${cfg.columns.length}"><div class="empty"><div class="empty-icon">📦</div><div>暂无订单</div></div></td></tr>`;
    return;
  }

  const bodyHtml = state.items.map(o => {
    // v15.3.15：**只有草稿 / 异常单**才按异常行渲染。
    // 原来是「status==='error' 或备注里有地址校验异常」—— 备注那句话在提交成功后仍留着，
    // 于是已提交的单也被画成异常行：操作列里没有「面单」，就成了用户说的
    // 「在修改地址中可打单却无法下载面单」（本机生产快照里 23 单 submitted 带着这句话）。
    const _addrFlag = !!(o.remark && o.remark.includes('⚠️地址校验异常'));
    const isErrorState = (o.status === 'error') || (o.status === 'draft' && _addrFlag);
    const checked = state.selectedIds.has(o.id) ? 'checked' : '';
    const rowStyle = isErrorState ? 'style="background:rgba(224,87,66,0.06);"' : '';

    const routeName = o.route_type || '海运';
    const routeBadge = `<span class="meta-chip" style="background:var(--primary-soft);color:var(--primary);">${routeName}</span>`;
    const pkgs = o.packages || [];

    // v15.3.15：这一单本地有没有面单（含人工上传的）—— 异常 / 已作废行也要能把面单拿下来；
    // isManualLabel = 面单是操作员自己上传的那一份（作废重打的收尾动作），下载一律走订单级口。
    const isManualLabel = (o.box_details || []).some(b => b && b.terminal_manual);
    const hasLabel = !!(o.label_url || isManualLabel
      || (o.packages || []).some(p => p && (p.label_url || (p.receipt_sync && p.receipt_sync.label_ready)))
      || (o.box_details || []).some(b => b && b.label_path));

    // v15.0.27：shipos 单一箱一个 shipos 订单、一箱一份 PDF 面单 —— 一律走 downloadLabel，
    // 由它按箱逐个下载全部 PDF；ship123 仍是整单合并的一份，链接照旧。
    // v15.1.0：DPD 波兰整单一份 PDF（全部箱子的面单合在一起），本地没有就由后端按包裹编号重取
    const labelLink = isManualLabel
      ? `<a class="label-link" href="/api/ship123/orders/${o.id}/label" target="_blank" title="人工上传的面单">📄 面单</a>`
      : (o.vendor === 'shipos')
      ? `<a class="label-link" href="javascript:downloadLabel(${o.id})" title="一箱一个 PDF，全部下载">${hasLabel ? '📄 面单' : '📥 获取面单'}</a>`
      : (o.vendor === 'dpdpl')
      ? `<a class="label-link" href="javascript:downloadLabel(${o.id})" title="整单一个 PDF（每箱一张 DPD 面单）">📄 面单</a>`
      : o.label_url
        ? `<a class="label-link" href="/api/ship123/orders/${o.id}/label" target="_blank">📄 面单</a>`
        : `<a class="label-link" href="javascript:downloadLabel(${o.id})">📥 获取面单</a>`;

    // v15.3.1：操作列超过两个按钮时，第三个起收进「更多 ▾」下拉（前两个留在外面 = 提交 / 编辑）。
    // 先把本行的按钮**列成数组**，再由 rowActionsHtml() 决定谁在外面、谁进菜单 ——
    // 原来三个分支各自拼一串 HTML，加一个按钮要改三处，也数不清到底放了几个。
    const actionItems = [];
    if (isErrorState) {
      actionItems.push(
        `<button class="btn btn-sm btn-warn" onclick="showOrderDetail(${o.id})">✏️ 修改地址</button>`,
        // v15.3.15：异常单人工核验无误 → 直接移入草稿打单（原来只有工具条上的批量按钮）
        `<button class="btn btn-sm btn-primary" onclick="moveOneToDraft(${o.id})" title="地址已人工核对无误：移入草稿，在草稿里提交打单">📥 移入草稿</button>`,
        `<button class="btn btn-sm btn-ghost" onclick="showQuoteResult(${o.id})" title="逐箱 × 逐产品的试算结果">试算结果</button>`);
      if (hasLabel || o.tracking_no) actionItems.push(labelLink);
      actionItems.push(`<button class="btn btn-sm btn-danger-ghost" onclick="deleteOrder(${o.id})">删除</button>`);
    } else if (o.status === 'cancelled') {
      // v15.3.15：面单已作废 —— 要么转草稿重打，要么直接上传新面单变已完成
      actionItems.push(
        `<button class="btn btn-sm btn-primary" onclick="reprintVoided(${o.id})" title="清掉作废那一轮的箱结果，回到草稿重新打单">🔄 转草稿重打</button>`,
        `<button class="btn btn-sm btn-coral-solid" onclick="uploadLabel(${o.id})" title="上传在承运商后台自己打的面单 PDF，这一单直接变「已完成」">⬆ 上传面单</button>`,
        `<button class="btn btn-sm btn-ghost" onclick="showOrderDetail(${o.id})">详情</button>`,
        `<button class="btn btn-sm btn-danger-ghost" onclick="deleteOrder(${o.id})">删除</button>`);
    } else if (o.status === 'draft') {
      const printedCnt = o.printed_count || 0;
      const pendingCnt = o.pending_count || 0;
      const submitLabel = printedCnt > 0 && pendingCnt > 0 ? `补打剩余 ${pendingCnt} 件` : '提交';
      actionItems.push(
        `<button class="btn btn-sm btn-primary" onclick="submitOrder(${o.id})">${submitLabel}</button>`,
        `<button class="btn btn-sm btn-ghost" onclick="showOrderDetail(${o.id})">编辑</button>`,
        `<button class="btn btn-sm btn-ghost" onclick="showQuoteResult(${o.id})" title="逐箱 × 逐产品的试算结果">试算结果</button>`,
        `<button class="btn btn-sm btn-ghost" onclick="markPrinted(${o.id})" title="标记已在 Ship123 / 华盈通 打出的箱子">标记已打</button>`,
        `<button class="btn btn-sm btn-ghost" onclick="uploadLabel(${o.id})" title="上传自己打的面单 PDF，这一单直接变「已完成」">⬆ 上传面单</button>`,
        `<button class="btn btn-sm btn-danger-ghost" onclick="deleteOrder(${o.id})">删除</button>`);
    } else {
      // 已提交行没有「提交 / 编辑」，留在外面的是**最常用的两个**：详情 + 面单（打单页的主要动作）。
      actionItems.push(
        `<button class="btn btn-sm btn-ghost" onclick="showOrderDetail(${o.id})">详情</button>`,
        labelLink,
        // v15.3.15：已打单 / 已完成的单能作废面单（本地作废），作废后回草稿重打或上传新面单
        `<button class="btn btn-sm btn-warn" onclick="voidLabel(${o.id})" title="作废这一单的面单：留档后回到草稿，可重新打单或上传新面单">🚫 作废面单</button>`,
        `<button class="btn btn-sm btn-ghost" onclick="showQuoteResult(${o.id})" title="逐箱 × 逐产品的试算结果">试算结果</button>`,
        `<button class="btn btn-sm btn-danger-ghost" onclick="deleteOrder(${o.id})">删除</button>`);
    }
    // 逐箱回填核对是附加动作（不是每行都有），照样按「第 3 个起进更多」排。
    if (needsTerminalBoxReview(o)) {
      actionItems.push(`<button class="btn btn-sm btn-ghost" onclick="openTerminalBoxConfirmation(${o.id})">核对回填 OMS</button>`);
    }
    const actionsHtml = rowActionsHtml(actionItems);

    // 形参叫 c 不叫 col —— col() 现在是「取列定义」的工具函数，重名会把它遮住。
    // 每一格统一过一遍 colTd()，补上 class="col-<列名>"（CSS 按列名排版）。
    const tds = cfg.columns.map(c => {
      const cell = (() => {
      switch (c.key) {
        case 'check':
          return `<td><input type="checkbox" class="row-check" data-id="${o.id}" ${checked}></td>`;
        case 'order_no':
          return `
            <td>
              <div class="order-no-cell" onclick="copyOrderNo(${jsLit(o.order_no)})" title="点击复制">${escapeHtml(o.order_no)}</div>
              <div style="margin-top:2px;">${routeBadge}</div>
            </td>
          `;
        case 'agent':
          // v15.0.15：代理商归属，点一下就能改（弹窗）。
          // 名字一律来自后端（agents 表），前端不拼 —— 和待支付页、账单同一个态度。
          // 归属是**人工指定过的**那些标一个 ✎，让操作员分得出「系统判的」和「我定的」。
          {
            const _aid = o.agent_id || 0;
            const _nm = o.agent_name || (_aid ? '(已删除)' : '虾远');
            const _manual = o.agent_why === 'manual';
            const _tip = (o.agent_full_name || _nm)
              + (o.agent_why_label ? ' · ' + o.agent_why_label : '')
              + '（点击修改归属）';
            return `<td><span class="agent-cell${_aid ? ' is-agent' : ''}" title="${escapeHtml(_tip)}"
              onclick="openAgentModal(${o.id})">${escapeHtml(_nm)}${_manual ? ' ✎' : ''}</span></td>`;
          }
        case 'carrier':
          // v14.9.10：带上平台厂商（ship123-DHL）。
          // 顺手把 escapeHtml 补上 —— 原来是 `${o.carrier || '-'}` 直接插进 HTML，
          // 而 carrier 来自上游产品表/人工编辑，不是可信常量。
          return `<td><button type="button" class="carrier-switch-link" onclick="openCarrierSwitch(${o.id})" title="切换所选订单的承运商；未勾选时切换本票">${escapeHtml(vendorCarrierLabel(o.vendor, o.carrier))} ⇄</button></td>`;
        case 'country':
          {
            const unreachTag = o.unreachable_carriers
              ? ` <span class="badge-unreach" title="不可达：${escapeHtml(o.unreachable_carriers)} 不派送这个邮编（工具 → 不可达邮编）">不可达·${escapeHtml(o.unreachable_carriers)}</span>`
              : '';
            const remoteTag = o.remote_carriers
              ? ` <span class="badge-remote" title="偏远：${escapeHtml(o.remote_carriers)}">偏远·${escapeHtml(o.remote_carriers)}</span>`
              : '';
            return `<td><span class="meta-chip">${getCountryName(o.recipient_country_code)}</span>${remoteTag}${unreachTag}</td>`;
          }
        case 'product': {
          // 这一列是 flex 列（富余宽度都给它），放不下时省略号 + title 给全文 ——
          // 实测最长 41 个字符位（`混合（1×德国-DHL-泛欧 + …）`），不许静默截断。
          // 顺手补上 escapeHtml：product_name 来自上游产品表 / 人工编辑，不是可信常量
          // （与 14.9.10 给 carrier 补转义同一个理由，当时漏了这一处）。
          const _pn = o.product_name || o.product_code || '-';
          return `<td><div style="font-size:12.5px;" title="${escapeHtml(_pn)}">${escapeHtml(_pn)}</div></td>`;
        }
        case 'packages':
          const boxNos = pkgs.length ? pkgs.map(p => p.box_no || o.order_no || '-').filter(Boolean) : [o.order_no || '-'];
          return `<td>${boxNos.map(b => `<div style="line-height:20px;" class="mono">${escapeHtml(b)}</div>`).join('')}</td>`;
        case 'tracking_no': {
          // v14.5.5：没有运单号时不能只显示「已打」—— 实测生产单 WD6091607010 是
          // **DPD 出单失败**（上游只给 exceptionReason + 面单号，不给 trackNo），
          // 列里却只写「已打」，操作员完全看不出这一单其实没出单成功。
          const originalBoxes = Array.isArray(o.box_details) ? o.box_details : [];
          const boxesByNo = new Map();
          for (const box of originalBoxes) {
            if (!box || typeof box !== 'object') continue;
            const boxNo = String(box.box_no || '').trim();
            if (boxNo) boxesByNo.set(boxNo, boxesByNo.has(boxNo) ? null : box);
          }
          const hasTerminalBoxes = originalBoxes.some(box => box && box.terminal_attempt);
          return `<td>${pkgs.map(p => {
            const original = boxesByNo.get(String(p.box_no || '').trim());
            const terminalBox = !!(original && original.terminal_attempt);
            const unknownTerminalBox = hasTerminalBoxes && !original && p.printed;
            const awaitingReview = o.status !== 'cancelled' &&
              (isTerminalBoxAwaitingReview(original) || unknownTerminalBox);
            // Current provider results use the original box identity, never an
            // aggregate number or a display-array position to invent a match.
            const t = terminalBox ? (validTerminalTracking(original.tracking_no) ? String(original.tracking_no).trim() : '') :
              unknownTerminalBox ? '' : (p.tracking_number && p.tracking_number !== '—') ? p.tracking_number : '';
            let style = 'line-height:20px;';
            let txt;
            if (t) {
              style += 'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
              txt = `<span class="order-no-cell" onclick="copyOrderNo(${jsLit(t)})" title="${escapeHtml(t)} · 点击复制">${escapeHtml(t)}</span>`;
              if (p.printed) style += 'color:var(--success);font-weight:600;';
            } else if (o.track_error) {
              const why = o.track_error.length > 60 ? o.track_error.slice(0, 60) + '…' : o.track_error;
              txt = `<span style="color:var(--danger);font-weight:600;" title="${escapeHtml(o.track_error)}">⚠️ 出单失败</span>`
                + (o.waybill_no ? `<div style="color:var(--text-3);font-size:11px;" title="Ship123 面单号">面单号 ${escapeHtml(o.waybill_no)}</div>` : '')
                + `<div style="color:var(--danger);font-size:11px;">${escapeHtml(why)}</div>`;
            } else if (awaitingReview) {
              txt = '<span title="已出单，等待核对本箱末端单号">待核对</span>';
              style += 'color:var(--warn);font-weight:600;';
            } else if (p.printed) {
              txt = '已打';
              style += 'color:var(--success);';
            } else {
              txt = '待打';
              style += 'color:var(--text-3);';
            }
            return `<div class="mono" style="${style}">${txt}</div>`;
          }).join('')}</td>`;
        }
        case 'error_reasons': {
          let errs = (o.validation_errors && o.validation_errors.length) ? o.validation_errors : (o.remark ? [o.remark] : ['未知校验错误']);
          let hint = '';
          errs = errs.map(e => {
            if (e && e.includes('可能已出单')) {
              hint = '可能已出单，请到 Ship123 后台确认';
              return e.replace('（可能已出单，请到 Ship123 后台确认）', '').replace('可能已出单，请到 Ship123 后台确认', '').trim();
            }
            return e;
          });
          const errHtml = errs.map(e => `<div style="color:var(--danger);font-size:12px;line-height:18px;">⚠️ ${escapeHtml(e)}</div>`).join('');
          const hintHtml = hint ? `<div style="color:#e6a23c;font-size:12px;line-height:18px;font-weight:600;">⚠️ ${hint}</div>` : '';
          return `<td>${errHtml}${hintHtml}</td>`;
        }
        case 'weight_boxes':
          {
            const tw = (o.total_weight != null && o.total_weight !== '') ? Math.round(parseFloat(o.total_weight) * 100) / 100 : null;
            return `<td>${tw != null ? `${tw}kg` : '-'} / ${o.box_count || 1}件</td>`;
          }
        case 'freight':
          {
            const _err = o.freight_error ? escapeHtml(o.freight_error) : '';
            // v14 修 B16：预估运费用琥珀色标出来，真实试算结果才是黑色数字。
            const _isEstimate = _err.indexOf('预估') === 0;
            const _hint = _err
              ? `<div style="color:${_isEstimate ? '#e6a23c' : 'var(--danger)'};font-size:11.5px;line-height:16px;font-weight:600;">${_isEstimate ? '≈ ' : '⚠️ '}${_err}</div>`
              : '';
            // v15.0.28：后台试算队列里的单（库存打单 / 组柜出库写完草稿后正在算）
            const _pending = o.calc_pending
              ? '<div style="color:var(--text-3);font-size:11.5px;line-height:16px;">⏳ 试算中…</div>'
              : '';
            if (o.freight_cost) {
              const _amt = `${o.freight_currency || '$'}${Math.round(parseFloat(o.freight_cost) * 100) / 100}`;
              const _shown = _isEstimate ? `<span style="color:#e6a23c;">${_amt}</span>` : _amt;
              return `<td>${_shown}${_hint}${_pending}</td>`;
            }
            // 正在算的单不显示上一轮的失败原因（马上就会被这一轮的结果替换）
            return `<td>${_pending || _hint || '-'}</td>`;
          }
        case 'created_at':
          // 已提交视图显示「提交时间」，其余视图显示「创建时间」
          return `<td style="font-size:11.5px;color:var(--text-3);">${fmtDateTime((viewKey === 'submitted' && o.submit_time) ? o.submit_time : o.created_at)}</td>`;
        case 'actions':
          return `<td class="cell-actions">${actionsHtml}</td>`;
        default:
          return `<td>-</td>`;
      }
      })();
      return colTd(cell, c.key);
    }).join('');

    return `<tr data-order-id="${Number(o.id)}" ${rowStyle}>${tds}</tr>`;
  }).join('');
  if (incremental) reconcileOrderRows(tbody, bodyHtml);
  else tbody.innerHTML = bodyHtml;

  tbody.querySelectorAll('.row-check').forEach(cb => {
    cb.onchange = () => {
      const id = parseInt(cb.dataset.id);
      if (cb.checked) state.selectedIds.add(id);
      else state.selectedIds.delete(id);
      updateBatchBar();
    };
  });
}

function renderPagination(totalPages) {
  const el = $('#pagination');
  if (totalPages <= 1) { setReceiptSummaryHTML(el, ''); return; }
  let html = '';
  if (state.page > 1) html += `<button class="btn btn-ghost btn-sm" onclick="goPage(${state.page - 1})">上一页</button>`;
  html += `<span style="font-size:13px;color:var(--text-2);">第 ${state.page} / ${totalPages} 页</span>`;
  if (state.page < totalPages) html += `<button class="btn btn-ghost btn-sm" onclick="goPage(${state.page + 1})">下一页</button>`;
  setReceiptSummaryHTML(el, html);
}
window.goPage = (p) => { state.page = p; loadOrders(); };

// ============ 批量操作 ============
let carrierSwitchBusy = false;
window.closeCarrierSwitch = () => {
  if (carrierSwitchBusy) { toast('正在试算，请等待结果'); return; }
  closeModal();
};

window.openCarrierSwitch = async (orderId) => {
  if (carrierSwitchBusy) return;
  // Freeze the visible selection before loading catalogues. Filters or later
  // checkbox changes must not silently change the scope of this operation.
  const ids = state.items.filter(o => state.selectedIds.has(o.id)).map(o => o.id);
  if (!ids.length && orderId) ids.push(orderId);
  if (!ids.length) { toast('请先勾选需要切换承运商的订单', 'err'); return; }
  if (ids.length > 100) { toast('每次最多切换 100 票订单，请分批选择', 'err'); return; }
  const orders = state.items.filter(o => ids.includes(o.id));
  $('#modalRoot').innerHTML = `
    <div class="modal-mask" onclick="if(event.target===this)closeCarrierSwitch()">
      <div class="modal wide" id="carrierSwitchDialog" role="dialog" aria-modal="true" aria-labelledby="carrierSwitchTitle">
        <div class="modal-head"><h3 id="carrierSwitchTitle">切换承运商并试算</h3><button type="button" class="modal-close" aria-label="关闭承运商切换" onclick="closeCarrierSwitch()">×</button></div>
        <div class="modal-body">
          <p>本次选择 <strong>${ids.length} 单</strong>：${orders.map(o => escapeHtml(o.order_no)).join('、')}</p>
          <p class="carrier-switch-hint">直接选承运商即可，不用再选物流产品；系统自动比较该承运商下所有可用产品的整票运费，直接采用最低价。已出单或部分出单的订单会跳过。</p>
          <label for="carrierSwitchChoice">承运商</label>
          <select id="carrierSwitchChoice" class="carrier-switch-choice" disabled><option value="">正在加载可用承运商…</option></select>
          <div id="carrierSwitchMessage" role="status" aria-live="polite"></div>
          <div id="carrierSwitchResults" class="carrier-switch-results"></div>
        </div>
        <div class="modal-foot"><button type="button" class="btn btn-ghost" onclick="closeCarrierSwitch()">关闭</button><button type="button" class="btn btn-primary-solid" id="carrierSwitchApply" disabled>切换承运商（自动最低价）</button></div>
      </div>
    </div>`;
  const dialog = $('#carrierSwitchDialog');
  const message = $('#carrierSwitchMessage');
  const apply = $('#carrierSwitchApply');
  const select = $('#carrierSwitchChoice');
  try {
    const data = await api('/api/ship123/carrier-options');
    if ($('#carrierSwitchDialog') !== dialog) return;
    const choices = data.items || [];
    select.innerHTML = '<option value="">请选择承运商</option>' + choices.map((p, i) =>
      `<option value="${i}">${escapeHtml(vendorCarrierLabel(p.vendor, p.carrier))}</option>`).join('');
    select.disabled = !choices.length;
    message.textContent = choices.length ? '' : '当前没有可用承运商，请检查厂商配置及产品列表。';
    if (choices.length && Object.keys(data.errors || {}).length) message.textContent = '部分厂商尚未配置或暂不可用，可选择已加载的承运商。';
    select.onchange = () => { apply.disabled = select.value === ''; };
    apply.onclick = async () => {
      if (carrierSwitchBusy || select.value === '') return;
      const choice = choices[Number(select.value)];
      if (!choice) return;
      carrierSwitchBusy = true;
      apply.disabled = true;
      select.disabled = true;
      apply.textContent = '正在试算…';
      message.textContent = `正在按 ${vendorCarrierLabel(choice.vendor, choice.carrier)} 试算 ${ids.length} 票订单（自动取该承运商最低价产品），请等待结果。`;
      const rows = [];
      let completed = 0, succeeded = 0, failed = 0, skipped = 0;
      let inFlightIds = [];
      const renderResults = () => {
        $('#carrierSwitchResults').innerHTML = `<table class="mini-table"><thead><tr><th>订单号</th><th>承运商</th><th>采用产品</th><th>整票运费</th><th>结果</th></tr></thead><tbody>${rows.map(row =>
          `<tr><td>${escapeHtml(row.order_no || String(row.id))}</td><td>${row.uncertain ? '结果待确认' : row.ok ? escapeHtml(vendorCarrierLabel(choice.vendor, choice.carrier)) : '原方案保留'}</td><td>${row.ok ? escapeHtml(row.product_name || row.product_code || '') : '—'}</td><td>${row.ok ? escapeHtml(Number(row.freight_cost).toFixed(2) + ' ' + (row.freight_currency || '')) : '—'}</td><td>${row.ok ? '已切换 · 最低运费' : escapeHtml(row.error || (row.skipped ? '已跳过' : '试算失败'))}</td></tr>`).join('')}</tbody></table>`;
      };
      try {
        // Keep each request small, retain each completed batch on screen, and
        // never retry a request whose persisted result cannot be confirmed.
        for (let offset = 0; offset < ids.length; offset += 5) {
          inFlightIds = ids.slice(offset, offset + 5);
          if (ids.length > 5) {
            apply.textContent = `正在试算 ${completed}/${ids.length}…`;
            message.textContent = `已完成 ${completed}/${ids.length} 单（成功 ${succeeded}，失败 ${failed}，跳过 ${skipped}），正在处理第 ${Math.floor(offset / 5) + 1}/${Math.ceil(ids.length / 5)} 批。`;
          }
          const result = await api('/api/ship123/orders/switch-carrier', {
            method: 'POST', body: JSON.stringify({ ids: inFlightIds, vendor: choice.vendor, carrier: choice.carrier }),
          });
          if ($('#carrierSwitchDialog') !== dialog) return;
          rows.push(...(result.items || []));
          succeeded += Number(result.succeeded) || 0;
          failed += Number(result.failed) || 0;
          skipped += Number(result.skipped) || 0;
          completed += inFlightIds.length;
          inFlightIds = [];
          renderResults();
        }
        message.textContent = `试算完成：成功 ${succeeded} 单，失败 ${failed} 单，跳过 ${skipped} 单。`;
        // Re-fetch persisted rows and all filter counts; don't optimistically
        // invent prices for failed/skipped orders or retry a completed batch.
        state.selectedIds.clear();
        await loadOrders();
        apply.textContent = '已完成';
      } catch (e) {
        if (inFlightIds.length) {
          rows.push(...inFlightIds.map(id => ({ id, order_no: orders.find(o => o.id === id)?.order_no,
            uncertain: true, error: '本批请求结果尚未确认，请刷新订单核实' })));
          renderResults();
          const unsent = ids.length - completed - inFlightIds.length;
          message.textContent = `已完成 ${completed}/${ids.length} 单（成功 ${succeeded}，失败 ${failed}，跳过 ${skipped}）。未完成：${e.message}。本批 ${inFlightIds.length} 单结果尚未确认，后续 ${unsent} 单未发送。已停止处理，请刷新订单确认结果后再操作。`;
        } else {
          message.textContent = `试算结果已保留，刷新列表未完成：${e.message}。请刷新订单确认结果后再操作。`;
        }
        apply.textContent = '请关闭后刷新查看';
      } finally {
        carrierSwitchBusy = false;
        apply.disabled = true;
      }
    };
  } catch (e) {
    if ($('#carrierSwitchDialog') === dialog) message.textContent = `承运商加载失败：${e.message}`;
  }
};

function updateBatchBar() {
  const bar = $('#batchBar');
  const count = state.selectedIds.size;
  if (count > 0) {
    bar.hidden = false;
    const totalBoxes = state.items.filter(o => state.selectedIds.has(o.id)).reduce((s, o) => s + (o.box_count || 1), 0);
    $('#batchCount').textContent = `已选 ${count} 单，共 ${totalBoxes} 箱`;
  }
  else { bar.hidden = true; $('#batchCount').textContent = '已选 0 单'; }
  
  if ($('#btnBatchSubmit')) {
    $('#btnBatchSubmit').disabled = count === 0;
    $('#btnBatchSubmit').style.display = (state.status === 'error') ? 'none' : '';
  }
  if ($('#checkAll')) $('#checkAll').checked = count > 0 && count === state.items.length;
  if ($('#checkAllTop')) $('#checkAllTop').checked = count > 0 && count === state.items.length;
  syncVendorPickHead();

  const curStatus = state.status;
  const isErrorView = (curStatus === 'error');
  const isDraftView = (curStatus === 'draft');
  const isSubmittedView = (curStatus === 'submitted' || curStatus === 'confirmed' || curStatus === 'shipped'
    || curStatus === 'delivered' || curStatus === 'completed');
  const isCancelledView = (curStatus === 'cancelled');

  const moveDraftBtn = $('#btnDoBatchMoveDraft');
  const submitBtn = $('#btnDoBatchSubmit');
  const labelsBtn = $('#btnDoBatchLabels');

  // 根据选中的 tab 状态使用 style.display 强行控制按钮显示/隐藏（打破 CSS display:flex 规则限制）
  if (isDraftView) {
    // 草稿 tab: 隐移入草稿与导出面单，仅显提交到 Ship123
    if (moveDraftBtn) moveDraftBtn.style.display = 'none';
    if (submitBtn) submitBtn.style.display = '';
    if (labelsBtn) labelsBtn.style.display = 'none';
  } else if (isSubmittedView) {
    // 已提交 tab: 隐移入草稿与提交到 Ship123，仅显导出面单
    if (moveDraftBtn) moveDraftBtn.style.display = 'none';
    if (submitBtn) submitBtn.style.display = 'none';
    if (labelsBtn) labelsBtn.style.display = '';
  } else if (isCancelledView) {
    // v15.3.15 已作废 tab: 三个批量按钮都不出（逐单转草稿 / 上传面单）
    if (moveDraftBtn) moveDraftBtn.style.display = 'none';
    if (submitBtn) submitBtn.style.display = 'none';
    if (labelsBtn) labelsBtn.style.display = 'none';
  } else if (isErrorView) {
    // 异常 tab: 隐提交到 Ship123 与导出面单，仅显移入草稿
    if (moveDraftBtn) moveDraftBtn.style.display = '';
    if (submitBtn) submitBtn.style.display = 'none';
    if (labelsBtn) labelsBtn.style.display = 'none';
  } else {
    // 全部 tab: 显示提交与导出面单，隐藏移入草稿
    if (moveDraftBtn) moveDraftBtn.style.display = 'none';
    if (submitBtn) submitBtn.style.display = '';
    if (labelsBtn) labelsBtn.style.display = '';
  }
}

if ($('#checkAllTop')) {
  $('#checkAllTop').onchange = () => {
    const checked = $('#checkAllTop').checked;
    state.items.forEach(o => {
      if (checked) state.selectedIds.add(o.id);
      else state.selectedIds.delete(o.id);
    });
    renderTable();
    updateBatchBar();
  };
}
if ($('#checkAll')) {
  $('#checkAll').onchange = () => {
    const checked = $('#checkAll').checked;
    state.items.forEach(o => {
      if (checked) state.selectedIds.add(o.id);
      else state.selectedIds.delete(o.id);
    });
    renderTable();
    updateBatchBar();
  };
}

$('#btnBatchSubmit').onclick = async () => {
  if (!state.selectedIds.size) return;
  // v14.8：不再统一打 to ship123 —— 按每个订单自己选的厂商分别提交
  if (!confirm(`确定对选中的 ${state.selectedIds.size} 个订单批量打单吗？\n\n将按每个订单所选的厂商分别提交（${
      selectableVendors().map(v => v.label).join(' / ')}）。`)) return;
  let ids = Array.from(state.selectedIds);
  let skippedLong = 0;
  try {
    // v15.0.26：选中的单里走 ShipOS 的，先逐箱选发件地址（一箱一单、箱号即订单号，每一箱都必选）
    const pre = await api('/api/ship123/orders/sender-boxes', {
      method: 'POST', body: JSON.stringify({ ids }),
    });
    // v15.3.6：ShipOS 收件人地址超过 35 个字符的单（预检里的 addr_too_long）不能提交 ——
    // 在弹「选发件地址」之前先列出来：跳过它们、提交其余的，或者都先不提交去改地址
    const tooLong = (pre && pre.addr_too_long) || [];
    if (tooLong.length) {
      const lim = (pre && pre.addr_limit) || 35;
      const list = tooLong.slice(0, 15).map(t => `${t.order_no}（${t.length} 个字符）`).join('\n')
        + (tooLong.length > 15 ? `\n… 共 ${tooLong.length} 单` : '');
      const skip = new Set(tooLong.map(t => Number(t.id)));
      const rest = ids.filter(id => !skip.has(Number(id)));
      if (!rest.length) {
        alert(`选中的 ShipOS 订单收件人地址超过 ${lim} 个字符，已自动转入「异常」列表：\n\n${list}\n\n请到「异常」页签点「修改地址」改短后，点「批量移入草稿」校对通过再打单。`);
        loadOrders();
        return;
      }
      if (!confirm(`以下 ${tooLong.length} 单走 ShipOS、收件人地址超过 ${lim} 个字符，已自动转入「异常」列表：\n\n${list}\n\n`
          + `「确定」= 跳过这几单，继续提交其余 ${rest.length} 单；「取消」= 都先不提交（先去异常页修改地址）。`)) {
        loadOrders();
        return;
      }
      ids = rest;
      skippedLong = tooLong.length;
    }
    let sender_ids = {};
    if (pre && pre.orders && pre.orders.length) {
      const picked = await pickShiposSenders(pre.orders);
      if (!picked) { toast('已取消批量打单：ShipOS 订单每一箱都必须选择发件地址', 'err'); return; }
      sender_ids = picked;
    }
    // 分批提交（每批 5 单，即使一票多件拆成很多个单箱子单也不会单次请求超时卡死）
    const BATCH_CHUNK = 5;
    let totalSuccess = 0, totalFailed = 0;
    const allFails = [];
    const btnTop = $('#btnBatchSubmit');
    const btnBar = $('#btnDoBatchSubmit');
    const countSpan = $('#batchCount');
    if (btnTop) btnTop.disabled = true;
    if (btnBar) btnBar.disabled = true;
    try {
      for (let offset = 0; offset < ids.length; offset += BATCH_CHUNK) {
        const chunkIds = ids.slice(offset, offset + BATCH_CHUNK);
        const chunkSenders = {};
        for (const cid of chunkIds) {
          if (sender_ids[String(cid)]) chunkSenders[String(cid)] = sender_ids[String(cid)];
        }
        const progressText = `⏳ 正在提交 ${offset}/${ids.length} 单…`;
        if (btnTop) btnTop.textContent = progressText;
        if (btnBar) btnBar.textContent = progressText;
        if (countSpan) countSpan.textContent = `正在批量打单：已完成 ${offset}/${ids.length} 单（成功 ${totalSuccess}，失败 ${totalFailed}）`;
        const res = await api('/api/ship123/orders/batch-submit', {
          method: 'POST', body: JSON.stringify({ ids: chunkIds, sender_ids: chunkSenders }),
        });
        totalSuccess += Number(res.success) || 0;
        totalFailed += Number(res.failed) || 0;
        for (const d of (res.details || [])) {
          if (!d.ok) allFails.push(d);
        }
      }
    } finally {
      if (btnTop) { btnTop.textContent = '批量打单'; btnTop.disabled = false; }
      if (btnBar) { btnBar.textContent = '批量打单'; btnBar.disabled = false; }
    }
    toast(`批量打单完成：成功 ${totalSuccess}，失败 ${totalFailed}` + (skippedLong ? `，跳过 ${skippedLong} 单（ShipOS 收件人地址超长）` : '')
      + (allFails.length ? '（' + allFails.slice(0, 3).map(d => d.error).join('；') + (allFails.length > 3 ? '…' : '') + '）' : ''),
      allFails.length ? 'err' : 'ok');
    state.selectedIds.clear();
    loadOrders();
  } catch (e) { toast(e.message, 'err'); }
};

$('#btnDoBatchSubmit').onclick = () => $('#btnBatchSubmit').onclick();

$('#btnDoBatchLabels').onclick = async () => {
  if (!state.selectedIds.size) return;
  const orders = state.items.filter(o => state.selectedIds.has(o.id));
  const eligible = orders.filter(o => o.status === 'submitted' || o.status === 'confirmed' || o.status === 'shipped' || o.status === 'delivered');
  if (!eligible.length) { toast('选中的订单中没有可导出面单的', 'err'); return; }
  if (!confirm(`确定批量导出面单吗？共 ${eligible.length} 单可导出。`)) return;
  let ok = 0, fail = 0;
  for (const o of eligible) {
    try {
      const a = document.createElement('a');
      a.href = `/api/ship123/orders/${o.id}/label`;
      a.target = '_blank';
      a.download = `${o.order_no}_label.pdf`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      ok++;
      // 稍微延迟避免浏览器拦截批量下载
      await new Promise(r => setTimeout(r, 300));
    } catch (e) { fail++; }
  }
  toast(`面单导出完成：成功 ${ok}，失败 ${fail}`);
  state.selectedIds.clear();
  renderTable();
  updateBatchBar();
};

// ============ 作废面单 → 重打 / 上传新面单 → 已完成（v15.3.15）============
// 需求原话：「末端打单页面中，已打单新增作废面单功能，作废后可重新编辑打单完成
// 或直接上传新面单变为已完成；被判断异常订单编辑后人工核验无误可移入草稿打单」。
window.voidLabel = async (id) => {
  const o = (state.items || []).find(x => x.id === id) || {};
  const reason = prompt(`作废 ${o.order_no || '这一单'} 的面单\n\n`
    + '· 作废只在本系统生效：承运商那边要不要退单 / 取消，请到对方后台处理。\n'
    + '· 作废后这一单回到「草稿」：可以重新编辑提交，也可以直接上传新面单变「已完成」。\n'
    + '· 原来的面单、运单号、对方订单号都会留档（详情弹窗里看得到）。\n\n'
    + '作废原因（可留空）：', '');
  if (reason === null) return;
  try {
    const res = await api(`/api/ship123/orders/${id}/void-label`, {
      method: 'POST', body: JSON.stringify({ reason: reason || '', reprint: true }),
    });
    toast(`面单已作废（留档 ${res.void_count || 1} 次），这一单已回到草稿：可重新打单或上传新面单`);
    loadOrders();
  } catch (e) { toast(e.message, 'err'); }
};

window.reprintVoided = async (id) => {
  if (!confirm('把这一单转回「草稿」重新打单吗？\n作废那一轮的箱结果（运单号 / 面单）会清掉，留档仍在。')) return;
  try {
    await api(`/api/ship123/orders/${id}/void-label`, {
      method: 'POST', body: JSON.stringify({ reprint: true }),
    });
    toast('已转回草稿，可以重新编辑并提交打单了');
    loadOrders();
  } catch (e) { toast(e.message, 'err'); }
};

window.uploadLabel = (id) => {
  const o = (state.items || []).find(x => x.id === id) || {};
  const boxes = (o.box_details || []).map(b => (b && b.box_no) || '').filter(Boolean);
  $('#modalRoot').innerHTML = `
    <div class="modal-mask" onclick="if(event.target===this)closeModal()">
      <div class="modal" style="max-width:560px;">
        <div class="modal-head"><h3>上传面单 ${escapeHtml(o.order_no || '')}</h3>
          <button class="modal-close" onclick="closeModal()">&times;</button></div>
        <div class="modal-body">
          <p style="font-size:12px;color:var(--text-3);line-height:1.7;">
            自己在承运商后台打出来的面单 PDF 上传到这里：挂到这一单上，全部箱都有面单时这一单变
            <b>「已完成」</b>（库存那边也跟着标已打单）。<br>
            只接受 PDF；已出单 / 已完成的单要先点「🚫 作废面单」再上传。
          </p>
          <div class="form-item" style="margin-top:10px;">
            <label>面单 PDF *</label>
            <input type="file" id="mlFile" accept="application/pdf,.pdf">
          </div>
          ${boxes.length > 1 ? `<div class="form-item" style="margin-top:10px;">
            <label>只挂这几箱（留空 = 整单一份）</label>
            <select id="mlBoxes" multiple size="${Math.min(boxes.length, 6)}" style="width:100%;">
              ${boxes.map(b => `<option value="${escapeHtml(b)}">${escapeHtml(b)}</option>`).join('')}
            </select>
            <div class="field-hint">按住 Ctrl / Shift 可多选；一箱一份面单时逐箱上传。</div>
          </div>` : ''}
          <div id="mlMsg" style="margin-top:10px;font-size:12px;"></div>
        </div>
        <div class="modal-foot">
          <button class="btn btn-primary" id="mlSubmit">上传并标记完成</button>
          <button class="btn btn-ghost" onclick="closeModal()">取消</button>
        </div>
      </div>
    </div>`;
  const btn = document.getElementById('mlSubmit');
  btn.onclick = async () => {
    const input = document.getElementById('mlFile');
    const file = input && input.files && input.files[0];
    if (!file) { toast('请选择面单 PDF', 'err'); return; }
    const sel = document.getElementById('mlBoxes');
    const picked = sel ? [...sel.selectedOptions].map(x => x.value) : [];
    const fd = new FormData();
    fd.append('file', file);
    if (picked.length) fd.append('box_no', picked.join(','));
    btn.disabled = true; btn.textContent = '上传中…';
    try {
      const res = await api(`/api/ship123/orders/${id}/upload-label`, { method: 'POST', body: fd });
      closeModal();
      toast(res.completed
        ? `面单已上传（${res.boxes} 箱），这一单已标记「已完成」`
        : `面单已上传（${res.boxes} 箱），还有 ${res.pending_boxes} 箱没有面单`);
      loadOrders();
    } catch (e) {
      btn.disabled = false; btn.textContent = '上传并标记完成';
      toast(e.message, 'err');
    }
  };
};

window.moveOneToDraft = async (id) => {
  const o = (state.items || []).find(x => x.id === id) || {};
  if (!confirm(`确认对 ${o.order_no || '这一单'} 进行地址规则校对并移入草稿吗？\n（将校对：纯英文无中文、详细地址1 ≤35字符、门牌号 ≤10字符、邮编格式正确）`)) return;
  try {
    const res = await api('/api/ship123/orders/move-to-draft', {
      method: 'POST', body: JSON.stringify({ ids: [id] }),
    });
    if (res.failed) {
      const d = (res.failed_details || [])[0] || {};
      toast(d.error || '校对未通过，不能移入草稿', 'err');
      alert(`订单 ${o.order_no || ''} 校对未通过，仍留在「异常」：\n\n${d.error || '地址格式不符'}`);
      loadOrders();
      return;
    }
    toast('校对通过，已移入草稿：可在「草稿」页签里提交打单');
    loadOrders();
  } catch (e) { toast(e.message, 'err'); }
};

window.syncFromInventory = async (id) => {
  if (!confirm('按库存管理里现在的收件人 / 箱信息刷新这一单吗？\n已经发给承运商的箱不会动。')) return;
  try {
    const res = await api(`/api/ship123/orders/${id}/sync-from-inventory`, { method: 'POST' });
    const changed = (res.sync && res.sync.synced) || 0;
    toast(changed ? '已按库存刷新这一单' : '这一单与库存本来就一致，没有改动');
    closeModal();
    await showOrderDetail(id);
    loadOrders();
  } catch (e) { toast(e.message, 'err'); }
};

// 详情弹窗里的「📦 库存管理（同源）」那一块：库存现值 + 哪几项不一样
async function renderInventorySource(orderId) {
  const box = document.getElementById('invSourceBox');
  if (!box) return;
  let d;
  try {
    d = await api(`/api/ship123/orders/${orderId}/inventory-source`);
  } catch (e) {
    box.innerHTML = `<div class="inv-src-note">读取库存失败：${escapeHtml(e.message)}</div>`;
    return;
  }
  if (document.getElementById('invSourceBox') !== box) return;   // 弹窗已关 / 换了一单
  if (!d.found) {
    box.innerHTML = '<div class="inv-src-note">库存管理里没有这一单（手工新建的打单记录 / 已清出库存）。</div>';
    return;
  }
  const inv = d.inventory || {};
  const diff = d.diff || {};
  const line = (label, value, key) => `<div class="inv-src-row${diff[key] ? ' is-diff' : ''}">`
    + `<span class="inv-src-k">${label}</span><span class="inv-src-v">${escapeHtml(value || '—')}</span>`
    + (diff[key] ? `<span class="inv-src-tag">打单里是「${escapeHtml(diff[key].print || '空')}」</span>` : '')
    + '</div>';
  const boxes = (inv.boxes || []);
  box.innerHTML = line('收件人', inv.recipient, 'recipient_name')
    + line('国家', inv.country + (inv.country_code ? `（${inv.country_code}）` : ''), 'recipient_country_code')
    + line('邮编', inv.postcode, 'recipient_postcode')
    + line('地址（库存整段）', inv.address, 'address')
    + line('附加地址', inv.address_second, 'recipient_address_second')
    + `<div class="inv-src-row${diff.boxes ? ' is-diff' : ''}"><span class="inv-src-k">箱信息</span>`
    + `<span class="inv-src-v">${boxes.length} 箱 · ${inv.total_weight || 0}kg`
    + (inv.container_no ? ` · 柜 ${escapeHtml(inv.container_no)}` : '') + '</span>'
    + (diff.boxes ? `<span class="inv-src-tag">打单里是 ${diff.boxes.print} 箱</span>` : '') + '</div>'
    + `<div class="inv-src-boxes">${boxes.slice(0, 40).map(b => `<span class="inv-src-box">${escapeHtml(b.box_no)}`
      + ` ${b.weight}kg ${b.length}×${b.width}×${b.height}</span>`).join('')}`
    + (boxes.length > 40 ? `<span class="inv-src-box">… 共 ${boxes.length} 箱</span>` : '') + '</div>'
    + (d.same
      ? '<div class="inv-src-note ok">✓ 与库存一致</div>'
      : (d.editable
        ? `<div class="inv-src-note warn">有 ${Object.keys(diff).length} 处与库存不一致`
          + `（库存管理里改的收件人 / 邮编 / 附加地址 / 箱信息保存时会自动推过来；地址整段要人工核对街道）`
          + ` <button type="button" class="btn btn-sm btn-primary" onclick="syncFromInventory(${orderId})">按库存更新</button></div>`
        : `<div class="inv-src-note warn">有 ${Object.keys(diff).length} 处与库存不一致 —— 这一单已出单，`
          + '以出单时那一份为准（要改先作废面单）。</div>'));
}

$('#btnDoBatchMoveDraft').onclick = async () => {
  if (!state.selectedIds.size) return;
  const selected = state.items.filter(o => state.selectedIds.has(o.id));
  // 防御：已提交/已确认/已发货/已送达 订单不允许移入草稿
  const lockedStatuses = ['submitted', 'confirmed', 'shipped', 'delivered'];
  const locked = selected.filter(o => lockedStatuses.includes(o.status));
  const movable = selected.filter(o => !lockedStatuses.includes(o.status));
  if (locked.length) {
    alert(`以下 ${locked.length} 单已提交，不允许移入草稿：\n\n${locked.map(o => o.order_no).join('\n')}`);
    if (!movable.length) return;
  }
  if (!confirm(`确定对选中的 ${movable.length} 个订单进行地址校对并批量移入草稿吗？\n系统将自动去重并校对（纯英文、详细地址1 ≤35字符、门牌号 ≤10字符、目的国邮编格式），符合规则才允许移入草稿。`)) return;
  const ids = movable.map(o => o.id);
  toast('正在校对并移入草稿…');
  try {
    const res = await api('/api/ship123/orders/move-to-draft', {
      method: 'POST', body: JSON.stringify({ ids }),
    });
    const passed = res.passed || 0;
    const failed = res.failed || 0;
    if (failed > 0) {
      const lines = (res.failed_details || []).map(d => `${d.order_no}：${d.error}`);
      toast(`移入草稿 ${passed} 单，${failed} 单校对未通过仍留在异常`, 'err');
      alert(`以下 ${failed} 单校对未通过，不能移入草稿（请继续修改）：\n\n${lines.join('\n')}`);
    } else {
      toast(`全部校对通过！已成功将 ${passed} 单移入草稿`);
    }
    state.selectedIds.clear();
    loadOrders();
  } catch (e) { toast(e.message, 'err'); }
};

// ============ 批量改厂商（v15.0.34）============
// 多选之后，表头「厂商-承运商」这一格变成下拉：选一家厂商 → 已选订单改到这一家
// **试算成功且价格最低**的产品。后端只读已有的试算结果（= 「试算结果」弹窗里那份），
// 不重新试算；改完算人工选定（上锁），之后的后台试算只刷它的运费、不再自动换回别家。
// 已提交视图不出这个下拉（已提交的单不能改厂商），异常视图本来就没有这一列。
function vendorPickHead(title, titleHtml) {
  const opts = selectableVendors().map(v =>
    `<option value="${escapeHtml(v.code)}">改为 ${escapeHtml(v.label)}${
      v.code === 'dpdpl' ? '（DPD Classic，暂无报价）' : '（最低价）'}</option>`).join('');
  // titleHtml（v15.2.0）：没勾选时显示的标题可以带「⇄ 切换承运商」按钮；<option> 里只能放文字，照旧用 title
  return `<span id="vendorPickTitle">${titleHtml || title}</span>`
    + `<select id="vendorPickHead" class="th-vendor-pick" hidden onchange="batchSetVendor(this)"`
    + ` title="把已选订单改到所选厂商：取该厂商试算成功且价格最低的产品">`
    + `<option value="">${title} ▾</option>${opts}</select>`;
}

/** 有勾选才露出下拉，没勾选还是原来的标题。renderTable / updateBatchBar 都会调。 */
function syncVendorPickHead() {
  const sel = $('#vendorPickHead');
  if (!sel) return;
  const on = state.selectedIds.size > 0;
  sel.hidden = !on;
  if (!on) sel.value = '';
  const t = $('#vendorPickTitle');
  if (t) t.hidden = on;
}

window.batchSetVendor = async (sel) => {
  const vendor = sel ? sel.value : '';
  if (sel) sel.value = '';          // 下拉只当按钮用：选完回到「厂商-承运商」
  if (!vendor || !state.selectedIds.size) return;
  const label = vendorLabel(vendor);
  const picked = state.items.filter(o => state.selectedIds.has(o.id));
  const editable = picked.filter(o => o.status === 'draft' || o.status === 'error');
  if (!editable.length) { toast('选中的单都不是草稿 / 异常单，不能改厂商', 'err'); return; }
  const others = picked.length - editable.length;
  // v15.1.0：DPD 波兰没有试算结果可挑（价目表还没到），只有一个产品 —— 换一套说明
  const how = (vendor === 'dpdpl')
    ? `· 产品改为 DPD Classic（波兰直连）；DPD 价目表还没到，运费先空着（不出价）；\n`
      + `· 改完算人工选定：之后的后台试算不会再自动换回别家；\n`
      + `· 有箱子超过 DPD 单箱上限（31.5 kg / 最长边 175 cm / 长+2×(宽+高) 300 cm）的单不改，改完列出原因；\n`
      + `· 提交时发件地址用「📮 发件地址」里的 DPD波兰默认（必须在波兰境内）。`
    : `· 每单取 ${label} 试算成功且价格最低的产品（用已有的试算结果，不重新试算）；\n`
      + `· 改完算人工选定：之后的后台试算只刷新它的运费，不会再自动换回别家；\n`
      + `· ${label} 没有试算成功的单不改，改完列出原因。`;
  if (!confirm(`把选中的 ${editable.length} 单改为 ${label}？\n\n` + how
      + (others ? `\n\n另有 ${others} 单不是草稿 / 异常（已提交等），不会改。` : ''))) return;
  toast(`正在改为 ${label}…`);
  const keep = new Set(state.selectedIds);
  try {
    const res = await api('/api/ship123/orders/batch-vendor', {
      method: 'POST', body: JSON.stringify({ ids: editable.map(o => o.id), vendor }),
    });
    const skipped = (res.details || []).filter(d => d.result === 'skipped');
    toast(`已改为 ${label}：${res.updated || 0} 单`
      + (res.kept ? `（另 ${res.kept} 单本来就是）` : '')
      + (skipped.length ? `，${skipped.length} 单没改` : ''), skipped.length ? 'err' : 'ok');
    if (skipped.length) {
      const lines = skipped.slice(0, 30).map(d => `${d.order_no || ('#' + d.id)}：${d.reason}`);
      alert(`以下 ${skipped.length} 单没有改为 ${label}：\n\n${lines.join('\n')}`
        + (skipped.length > 30 ? `\n…另有 ${skipped.length - 30} 单` : ''));
    }
  } catch (e) { toast(e.message, 'err'); }
  // 刷新列表看新的厂商 / 运费；勾选保留（改完厂商多半紧接着就要批量打单）
  try { await loadOrders(); } catch (e) { return; }
  state.items.forEach(o => { if (keep.has(o.id)) state.selectedIds.add(o.id); });
  renderTable();
  updateBatchBar();
};

// v15.3.6：「删除」不是物理删除 —— 这张单从末端打单列表移走、退回到库存管理（库存里恢复成「未打单」、可以重新打单），
// 打单记录整行留档（后端 ship123_returned_orders）。已提交 / 已出面单的单退回不会去作废承运商那边的运单。
const RETURN_TO_INV_NOTE = '不是物理删除：会从末端打单列表移走、退回到库存管理（库存里恢复为「未打单」，可以重新打单），打单记录留档。';
const SENT_TO_CARRIER_WARN = '已提交 / 已出面单：退回不会作废承运商那边的运单，需要的话请到承运商后台取消。';
function orderSentToCarrier(o) {
  return !!o && (['submitted', 'confirmed', 'shipped', 'delivered'].includes(o.status) || (o.printed_count || 0) > 0);
}
function returnedToast(r) {
  if (r && r.kept_printed) return '已退回：库存里还有同单号的其它打单记录，打单标记保留';
  if (r && r.inventory_boxes) {
    return `已退回库存管理（库存 ${r.inventory_boxes} 箱`
      + (r.sync_unprinted ? `，其中 ${r.sync_unprinted} 箱恢复为未打单` : '') + '），可重新打单';
  }
  return '已从末端打单移走（库存里没有这张单；打单记录已留档）';
}

$('#btnDoBatchDelete').onclick = async () => {
  if (!state.selectedIds.size) return;
  const sentCnt = state.items.filter(o => state.selectedIds.has(o.id) && orderSentToCarrier(o)).length;
  if (!confirm(`确定删除选中的 ${state.selectedIds.size} 个订单吗？\n\n${RETURN_TO_INV_NOTE}`
      + (sentCnt ? `\n\n⚠ 其中 ${sentCnt} 单${SENT_TO_CARRIER_WARN}` : ''))) return;
  const ids = Array.from(state.selectedIds);
  let ok = 0, fail = 0, unprinted = 0, kept = 0;
  const errs = [];
  for (const id of ids) {
    try {
      const r = await api(`/api/ship123/orders/${id}`, { method: 'DELETE' });
      ok++;
      unprinted += (r && r.sync_unprinted) || 0;
      if (r && r.kept_printed) kept++;
    } catch (e) { fail++; if (errs.length < 3) errs.push(e.message); }
  }
  toast(`已退回库存管理：成功 ${ok}，失败 ${fail}`
    + (unprinted ? `；库存 ${unprinted} 箱恢复为未打单` : '')
    + (kept ? `；${kept} 单库存里还有同单号的其它打单记录，打单标记保留` : '')
    + (errs.length ? `（${errs.join('；')}）` : ''), fail ? 'err' : 'ok');
  state.selectedIds.clear();
  loadOrders();
};

$('#btnDoBatchCopy').onclick = () => {
  if (!state.selectedIds.size) return;
  const orders = state.items.filter(o => state.selectedIds.has(o.id));
  const text = orders.map(o => o.order_no).join('\n');
  safeCopyText(text, () => toast(`已复制 ${orders.length} 个订单号`));
};

// ============ 单条删除 ============
window.deleteOrder = async (id) => {
  const o = (state.items || []).find(x => Number(x.id) === Number(id));
  if (!confirm('确定删除该订单吗？\n\n' + RETURN_TO_INV_NOTE
      + (orderSentToCarrier(o) ? '\n\n⚠ 这张单' + SENT_TO_CARRIER_WARN : ''))) return;
  try {
    const r = await api(`/api/ship123/orders/${id}`, { method: 'DELETE' });
    toast(returnedToast(r));
    loadOrders();
  } catch (e) { toast(e.message, 'err'); }
};

// ============ 搜索 ============
let searchTimer;
function releaseTmsHandoff() {
  state.handoffOrderNos = [];
  const url = new URL(location.href);
  if (!url.searchParams.has('order_nos') && url.searchParams.get('from') !== 'tms') return;
  url.searchParams.delete('order_nos');
  if (url.searchParams.get('from') === 'tms') url.searchParams.delete('from');
  history.replaceState(null, '', url.pathname + url.search + url.hash);
}

window.clearOrderFilters = () => {
  clearTimeout(searchTimer);
  releaseTmsHandoff();
  Object.assign(state, {
    page: 1, keyword: '', searchType: 'order', status: '', routeType: '',
    productCode: '', carrier: '', vendor: '', submitFrom: '', submitTo: '',
    remote: '', unreachable: '', calcFailed: '',
    agentId: '', agentFilterLabel: '',
  });
  updateAgentFilterUrl();
  state.selectedIds.clear();
  $('#searchInput').value = '';
  $('#searchType').value = 'order';
  $('#searchInput').placeholder = '搜索订单号 / 参考号（支持部分匹配，如 WD）…';
  DR.start = null;
  DR.end = null;
  closeDateRange();
  updateSubmitDateLabel();
  updateBatchBar();
  return loadOrders();
};

$('#searchInput').oninput = (e) => {
  releaseTmsHandoff();
  // An old response must not restore counts while the new search is waiting.
  ++orderLoadSequence;
  clearTimeout(searchTimer);
  state.keyword = e.target.value.trim();
  searchTimer = setTimeout(() => {
    state.page = 1;
    loadOrders();
  }, 300);
};

window.onSearchTypeChange = () => {
  releaseTmsHandoff();
  state.searchType = $('#searchType').value;
  const placeholderMap = {
    order: '搜索订单号 / 参考号…',
    tracking: '搜索跟踪号…',
    country: '搜索国家（如 IT / 意大利 / 德国）…',
  };
  $('#searchInput').placeholder = placeholderMap[state.searchType];
  if (state.keyword) {
    state.page = 1;
    loadOrders();
  }
};

// ============ 多项精确搜索弹窗 ============
window.showBatchSearchModal = () => {
  const isTracking = state.searchType === 'tracking';
  const title = isTracking ? '多项跟踪号搜索' : '多项订单号搜索';
  const hint = isTracking ? '输入多个跟踪号，支持换行、逗号、空格分隔' : '输入多个订单号，支持换行、逗号、空格分隔';
  const ph = isTracking ? '1Z999AA10123456784\n1Z999AA10123456785' : 'XY12853007114\nXY12853005050\nXY12853004991';
  $('#modalRoot').innerHTML = `
    <div class="modal-mask" onclick="if(event.target===this)closeModal()">
      <div class="modal" style="max-width:520px;">
        <div class="modal-head">
          <h3>${title}</h3>
          <button class="modal-close" onclick="closeModal()">&times;</button>
        </div>
        <div class="modal-body">
          <p style="font-size:12px;color:var(--text-3);margin-bottom:8px;">${hint}</p>
          <textarea id="batchSearchInput" style="width:100%;min-height:180px;padding:10px 12px;border-radius:8px;border:1px solid var(--card-border);background:var(--bg);color:var(--text);font-size:13px;resize:vertical;" placeholder="${ph}"></textarea>
        </div>
        <div class="modal-foot">
          <button class="btn btn-primary" onclick="doBatchSearch()">搜索</button>
          <button class="btn btn-ghost" onclick="closeModal()">取消</button>
        </div>
      </div>
    </div>
  `;
};

window.doBatchSearch = () => {
  const text = $('#batchSearchInput').value.trim();
  if (!text) { toast('请输入订单号', 'err'); return; }
  // 把多行/逗号/空格统一为逗号分隔，填入搜索框
  const lines = text.split(/[\n\r，、；;\s]+/).filter(s => s.trim());
  if (!lines.length) { toast('请输入有效的订单号', 'err'); return; }
  clearTimeout(searchTimer);
  releaseTmsHandoff();
  $('#searchInput').value = lines.join(', ');
  state.keyword = lines.join(', ');
  state.page = 1;
  closeModal();
  loadOrders();
  toast(`已搜索 ${lines.length} 个订单号`);
};

// ============ 新建订单弹窗 ============
$('#btnNewOrder').onclick = async () => {
  await loadVendors();      // v15.1.2：开关可能刚改过；默认厂商要取开着的那家，它的产品也要先拉好
  const v = defaultVendor();
  if (v !== 'ship123') await loadProducts(v);
  showOrderModal();
};
// v15.0.26：ShipOS 打单用的发件地址（建单入参 from_address），打单时逐箱选
$('#btnSenderAddresses').onclick = () => openSenderManager();
// v15.1.2：开关打单厂商（按钮只有管理员看得到，见 initUser）
if ($('#btnVendorSwitches')) $('#btnVendorSwitches').onclick = () => openVendorSwitches();
// v15.1.0：DPD 波兰交接单。v15.1.2 起按钮先隐藏（index.html 的 hidden 不再由代码摘掉），
// 接口与弹窗都留着：要恢复时去掉 hidden，并按 ENABLED_VENDORS.has('dpdpl') 控制显隐。
if ($('#btnDpdHandover')) $('#btnDpdHandover').onclick = () => openDpdHandover();

// v15.3.6 分箱号同源：已经发给承运商的箱（出过面单 / 有运单号 / 建过承运商订单）分箱号只读 ——
// 与后端 core/box_rename.SENT_KEYS 同一份。每行的 data-orig-box-no 记打开弹窗时这一箱的号，
// 保存时一起交上去（orig_box_no），后端据此把库存管理 / 货柜订单里的同一箱一起改。
function boxSent(b) {
  return !!(b && (b.printed || b.tracking_no || b.label_path || b.label_pdf || b.shipos_orderid || b.ship123_order_id));
}

// v15.2.3：包裹明细一行的模板（新建 / 编辑弹窗与「＋ 添加箱」共用）。
// 格子顺序必须和 .box-detail-row 的 8 列一一对应（序号 / 分箱号 / 重量 / 长 / 宽 / 高 / 数量 / 删除），
// 逐箱产品那一格排在**行尾**并占满整行（v14.9.12：夹在中间会把后面的输入框顶到下一行）；
// 不写 inline width，宽度交给 grid 的列模板。已出单的箱不能删（后端 update_order 也会把已出单箱保回来）。
function boxRowHtml(b, i) {
  return `
    <div class="box-detail-row" data-idx="${i}" data-orig-box-no="${escapeHtml(b.box_no || '')}">
      <span class="bd-idx">#${i+1}</span>
      <input type="text" class="b-boxno" placeholder="分箱号" value="${escapeHtml(b.box_no || '')}"${boxSent(b) ? ' readonly title="这一箱已出过面单（承运商认的是这个号），分箱号不能再改"' : ''}>
      <input type="number" step="0.01" class="b-weight" placeholder="重量" value="${b.weight || ''}">
      <input type="number" class="b-length" placeholder="长" value="${b.length || ''}">
      <input type="number" class="b-width" placeholder="宽" value="${b.width || ''}">
      <input type="number" class="b-height" placeholder="高" value="${b.height || ''}">
      <input type="number" class="b-qty" placeholder="数量" value="${b.quantity || 1}">
      <button type="button" class="bd-del" title="删除这一箱" onclick="removeBoxRow(this)"${b.printed ? ' disabled' : ''}>×</button>
      ${b.product_name ? `<span class="bd-product" title="该箱的物流产品（shipos 按箱试算，箱号就是对方的订单号）">↳ ${escapeHtml(b.product_name)}${
        (b.freight_cost || b.freight_cost === 0) ? ' · ' + b.freight_cost + ' ' + escapeHtml(b.freight_currency || '') : ''}</span>` : ''}
    </div>
  `;
}

// v15.2.3：「＋ 添加箱」/ 每箱的「×」。inline onclick 调的函数必须显式挂 window（v14.8 踩过：不挂就是静默 ReferenceError）。
window.addBoxRow = () => {
  const wrap = $('#boxRows');
  if (!wrap) return;
  const i = wrap.querySelectorAll('.box-detail-row').length;
  wrap.insertAdjacentHTML('beforeend', boxRowHtml({ quantity: 1 }, i));
  const added = wrap.lastElementChild && wrap.lastElementChild.querySelector('.b-weight');
  if (added) added.focus();
};
window.removeBoxRow = (btn) => {
  const wrap = $('#boxRows');
  const row = btn && btn.closest ? btn.closest('.box-detail-row') : null;
  if (!wrap || !row || row.parentElement !== wrap) return;
  row.remove();
  // 一箱都不剩就补一行空的 —— 包裹明细至少一箱（getBoxDetails 只收重量 > 0 的行，空行不会提交）
  if (!wrap.querySelector('.box-detail-row')) wrap.insertAdjacentHTML('beforeend', boxRowHtml({ quantity: 1 }, 0));
  Array.from(wrap.querySelectorAll('.box-detail-row')).forEach((r, k) => {
    r.dataset.idx = String(k);
    const idx = r.querySelector('.bd-idx');
    if (idx) idx.textContent = '#' + (k + 1);
  });
};

function showOrderModal(order=null) {
  const isEdit = !!order;
  // v14.9.12：标题不再写死「Ship123」—— 厂商是在弹窗里选的，新建时还没定下来
  const title = isEdit ? `编辑订单 ${order.order_no}` : '新建打单订单';
  const boxes = order?.box_details?.length ? order.box_details : [{ weight: 1, length: 30, width: 20, height: 15, quantity: 1 }];

  // v14.8 二级联动：先按订单（或默认 ship123）取出该厂商的产品列表
  const curVendor = order ? (order.vendor || 'ship123') : defaultVendor();
  // v15.1.0：退回 state.products（= ship123 的列表）只对 ship123 成立 —— 别家没拉到就是空，不能拿 ship123 的顶
  let curProducts = (state.productsByVendor && state.productsByVendor[curVendor])
    || (curVendor === 'ship123' ? state.products : null) || [];
  if (!Array.isArray(curProducts)) curProducts = [];
  curProducts = _priorityShiposProducts(curProducts, order, curVendor);
  // v15.1.2：这一单挂在已关闭的厂商上 → 厂商只显示、不能再选，产品下拉只留它现在的产品（见 keepOption）
  if (!ENABLED_VENDORS.has(curVendor)) curProducts = [];
  const vendorOptions = selectableVendors(curVendor).map(v => {
    const off = !ENABLED_VENDORS.has(v.code);
    return `<option value="${v.code}" ${curVendor === v.code ? 'selected' : ''}${off ? ' disabled' : ''}>`
      + `${v.label}${off ? '（已关闭）' : ''}</option>`;
  }).join('');
  const productOptions = curProducts
    .map(p => _productOptionHtml(p, order?.product_code || '')).join('');
  // v14.9.3：shipos 的「混合（按箱最优）」是系统按箱试算出来的结果（逐箱产品存在
  // box_details 里），它**不在**厂商产品列表里。必须把它作为当前选中项补进下拉 ——
  // 否则打开编辑弹窗时 select 落不到任何选项上，随手一保存就把订单产品悄悄改掉了。
  // （矩阵回来之后 ensureProductOption 还会按需补一次 —— 那时才知道它是不是最低价。）
  const perBoxOption = (order && order.product_code === 'SHIPOS_PER_BOX')
    ? _productOptionHtml({ product_code: 'SHIPOS_PER_BOX',
                           product_name: order.product_name || '混合（按箱最优）',
                           carrier: order.carrier || '混合' }, 'SHIPOS_PER_BOX')
    : '';
  // v15.1.0：同一个理由 —— 这一单现在的产品不在列表里（产品没拉到 / 已下架）也补进下拉并选中，
  // 否则锁定单（不走「默认选中最低价」那条会补 option 的路）随手一保存就把产品擦了
  const curCode = String((order && order.product_code) || '');
  const keepOption = (curCode && curCode !== 'SHIPOS_PER_BOX'
      && !curProducts.some(p => String(p.product_code) === curCode))
    ? _productOptionHtml({ product_code: curCode, product_name: order.product_name || '',
                           carrier: order.carrier || '' }, curCode)
    : '';

  // v15.2.3：包裹明细可以多箱 —— 行模板抽成 boxRowHtml（「＋ 添加箱」/ 删一箱复用），格子数 8 = 7 列数据 + 1 列删除按钮，
  // 与 .box-detail-row 的列模板一一对应；逐箱产品那一格仍在行尾占满整行（v14.9.12 的教训）。
  // 已出单 / 不可编辑的订单（status 不是 draft / error）不出「＋ 添加箱」。
  const canEditBoxes = !isEdit || order.status === 'draft' || order.status === 'error';
  const boxRows = boxes.map(boxRowHtml).join('');

  $('#modalRoot').innerHTML = `
    <div class="modal-mask" onclick="if(event.target===this)closeModal()">
      <div class="modal wide" style="max-width:760px;">
        <div class="modal-head">
          <h3>${title}</h3>
          <button class="modal-close" onclick="closeModal()">&times;</button>
        </div>
        <div class="modal-body" style="max-height:70vh;overflow-y:auto;">
          <div class="form-grid">
            <div class="form-item">
              <label>厂商 <span style="color:var(--coral)">*</span></label>
              <select id="mVendor" style="padding:9px 12px;" onchange="onVendorChange()">
                ${vendorOptions}
              </select>
            </div>
            <div class="form-item full">
              <label>物流产品 <span style="color:var(--coral)">*</span></label>
              <select id="mProduct" style="padding:9px 12px;" onchange="onProductPicked(${order?.id || 'null'})">
                <option value="">请选择物流产品</option>
                ${perBoxOption}
                ${keepOption}
                ${productOptions}
              </select>
              <div id="freightPreview" style="margin-top:8px;display:none;">
                <div style="display:flex;align-items:center;gap:8px;font-size:12px;flex-wrap:wrap;">
                  <span style="color:var(--text-3);">试算运费:</span>
                  <span id="freightPrice" style="font-weight:700;color:var(--success);font-size:14px;">-</span>
                  <span id="freightCurrency" style="color:var(--text-3);"></span>
                  <span id="freightCalcStatus" style="color:var(--text-3);font-size:11px;"></span>
                  <button class="btn btn-sm" type="button" id="requoteOneBtn" style="display:none;"
                          onclick="requoteOne(${order?.id || 'null'})">🔁 只重算该产品</button>
                </div>
                <div id="requoteOneErr" style="display:none;font-size:11.5px;color:var(--danger);margin-top:4px;word-break:break-all;"></div>
              </div>
              <div id="autoPickNote" style="margin-top:6px;font-size:12px;color:var(--text-3)"></div>
            </div>
            <div class="form-item">
              <label>本地订单号</label>
              <input type="text" id="mOrderNo" value="${order?.order_no || ''}" ${isEdit ? 'disabled' : ''} placeholder="留空自动生成">
            </div>
            <div class="form-item">
              <label>客户参考号</label>
              <input type="text" id="mRefNo" value="${order?.reference_no || ''}" placeholder="客户参考号">
            </div>

            <div class="form-item full" style="margin-top:6px;"><h4 style="font-size:13px;color:var(--text-2);border-bottom:1px solid var(--card-border);padding-bottom:6px;">收件人信息</h4></div>
            <div class="form-item">
              <label>姓名 <span style="color:var(--coral)">*</span></label>
              <input type="text" id="mRName" value="${order?.recipient_name || ''}" placeholder="收件人姓名">
            </div>
            <div class="form-item">
              <label>电话 <span style="color:var(--coral)">*</span></label>
              <input type="text" id="mRPhone" value="${order?.recipient_phone || ''}" placeholder="联系电话">
            </div>
            <div class="form-item">
              <label>邮箱</label>
              <input type="email" id="mREmail" value="${order?.recipient_email || ''}" placeholder="邮箱">
            </div>
            <div class="form-item">
              <label>公司</label>
              <input type="text" id="mRCompany" value="${order?.recipient_company || ''}" placeholder="公司名称">
            </div>
            <div class="form-item full">
              <label>附加地址</label>
              <input type="text" id="mRExtra" value="${order?.recipient_extra_address || ''}" placeholder="海鸥附加地址 / 补充地址（ShipOS 建单时写入 to_address.addr2）">
            </div>
            <div class="form-item">
              <label>门牌号</label>
              <input type="text" id="mRAddr2" value="${order?.recipient_address2 || ''}" placeholder="如 108">
            </div>
            <div class="form-item">
              <label>城市 <span style="color:var(--coral)">*</span></label>
              <input type="text" id="mRCity" value="${order?.recipient_city || ''}" placeholder="城市">
            </div>
            <div class="form-item">
              <label>省/州</label>
              <input type="text" id="mRState" value="${order?.recipient_state || ''}" placeholder="州/省">
            </div>
            <div class="form-item">
              <label>邮编 <span style="color:var(--coral)">*</span></label>
              <input type="text" id="mRPostcode" value="${order?.recipient_postcode || ''}" placeholder="邮编">
            </div>
            <div class="form-item">
              <label>国家 <span style="color:var(--coral)">*</span></label>
              <input type="text" id="mRCountry" value="${order?.recipient_country_code || ''}" placeholder="如 DE / US / GB">
            </div>
            <div class="form-item full">
              <label>详细地址1 <span style="color:var(--coral)">*</span></label>
              <input type="text" id="mRAddr1" value="${order?.recipient_address1 || ''}" placeholder="街道名称（如 Unter dem Malesfelsen）">
            </div>
            <div class="form-item full">
              <label>详细地址2</label>
              <input type="text" id="mRAddrSecond" value="${order?.recipient_address_second || ''}" placeholder="纬度,经度（如 40.7128,-74.0060）">
            </div>
            <div class="form-item full">
              <label>联系人姓名</label>
              <input type="text" id="mRContact" value="${order?.recipient_contact_name || ''}" placeholder="联系人姓名（如有）">
            </div>

            <div class="form-item full" style="margin-top:6px;"><h4 style="font-size:13px;color:var(--text-2);border-bottom:1px solid var(--card-border);padding-bottom:6px;">包裹明细</h4></div>
            <div class="form-item full">
              <div style="background:var(--bg-soft);border-radius:8px;padding:8px 12px;">
                <div class="box-detail-row bd-head">
                  <span></span><span>分箱号</span><span class="bd-num">重量(kg)</span><span class="bd-num">长(cm)</span><span class="bd-num">宽(cm)</span><span class="bd-num">高(cm)</span><span class="bd-num">数量</span><span></span>
                </div>
                <div id="boxRows">${boxRows}</div>
                ${canEditBoxes ? `<div class="bd-actions"><button type="button" class="btn btn-ghost btn-sm" id="btnAddBoxRow" onclick="addBoxRow()">＋ 添加箱</button></div>` : ''}
              </div>
            </div>

            <div class="form-item full" style="margin-top:6px;"><h4 style="font-size:13px;color:var(--text-2);border-bottom:1px solid var(--card-border);padding-bottom:6px;">报关信息</h4></div>
            <div class="form-item">
              <label>申报价值</label>
              <input type="number" step="0.01" id="mDeclaredValue" value="${order?.declared_value || 0}" placeholder="申报价值">
            </div>
            <div class="form-item">
              <label>申报货币</label>
              <input type="text" id="mDeclaredCurrency" value="${order?.declared_currency || 'USD'}" placeholder="USD">
            </div>
            <div class="form-item full">
              <label>海关描述</label>
              <input type="text" id="mCustomsDesc" value="${order?.customs_desc || ''}" placeholder="海关描述（英文）">
            </div>
            <div class="form-item full">
              <label>备注</label>
              <textarea id="mRemark">${order?.remark || ''}</textarea>
            </div>
            ${isEdit ? `<div class="form-item full">
              <h4 style="font-size:13px;color:var(--text-2);border-bottom:1px solid var(--card-border);padding-bottom:6px;">
                📦 库存管理（同源）</h4>
              <div id="invSourceBox" class="inv-src">读取库存中…</div>
            </div>` : ''}
            ${isEdit && (order.label_voids || []).length ? `<div class="form-item full">
              <h4 style="font-size:13px;color:var(--text-2);border-bottom:1px solid var(--card-border);padding-bottom:6px;">
                🚫 面单作废留档（${order.label_voids.length} 次）</h4>
              <div class="inv-src">${order.label_voids.map(v => `<div class="inv-src-row">
                <span class="inv-src-k">${escapeHtml(v.voided_at || '')}</span>
                <span class="inv-src-v">${escapeHtml(v.voided_by || '—')} · 作废前「${escapeHtml(STATUS_MAP[v.status_before]?.label || v.status_before || '')}」
                  · 运单号 ${escapeHtml(v.tracking_no || '—')}${v.reason ? ' · ' + escapeHtml(v.reason) : ''}</span>
              </div>`).join('')}</div>
            </div>` : ''}
          </div>
        </div>
        <div class="modal-foot">
          ${isEdit && (order.status === 'draft' || order.status === 'error') ? `<button class="btn btn-primary" onclick="saveOrder(${order.id})">保存修改</button>` : ''}
          ${!isEdit ? `<button class="btn btn-primary" onclick="createOrder()">保存草稿</button>` : ''}
          ${isEdit && order.status === 'error' ? `<button class="btn btn-primary-solid" onclick="saveAndMoveToDraft(${order.id})" title="保存修改并立即校对地址规则，合格后移入草稿">💾 保存并移入草稿</button>` : ''}
          ${isEdit && order.status === 'draft' ? `<button class="btn btn-coral-solid" onclick="saveAndSubmit(${order.id})">保存并提交</button>` : ''}
          ${!isEdit ? `<button class="btn btn-coral-solid" onclick="createAndSubmit()">保存并提交</button>` : ''}
          ${isEdit && (LOCKED_STATUS_SET.has(order.status) || order.status === 'cancelled') ? `<button class="btn btn-warn" onclick="voidLabel(${order.id})" title="作废这一单的面单：留档后回到草稿，可重新打单或上传新面单">🚫 作废面单</button>` : ''}
          ${isEdit && (order.status === 'draft' || order.status === 'cancelled') ? `<button class="btn btn-ghost" onclick="uploadLabel(${order.id})" title="上传自己打的面单 PDF，这一单直接变「已完成」">⬆ 上传面单</button>` : ''}
          <button class="btn btn-ghost" onclick="closeModal()">取消</button>
        </div>
      </div>
    </div>
  `;

  // v14.8：编辑时把「所有厂商 × 所有产品」的报价一次拉回来（本地命中，不再外呼）
  window.__currentOrderId = isEdit ? (order && order.id) : null;
  state.editOrder = isEdit ? order : null;
  state.productAuto = false;
  // ⚠️ v14.9.8：**同步**清空上一单的矩阵。loadQuotes 是异步的，不清的话紧接着的
  //    onProductChange 会在**上一个订单**的报价矩阵里命中同名产品，把别人的价当成这一单的
  //    显示出来（两单选同一个产品太常见了）——而且错价会一直留在屏幕上：
  //    loadQuotes 回来只重画矩阵、不重画「试算运费」那一行。
  state.quotes = {};
  state.quotesCheapest = null;

  if (isEdit && order?.freight_cost) {
    // 矩阵还在路上，先把库里存着的运费显示出来（别让这一行空着闪一下）
    const preview = $('#freightPreview');
    if (preview && $('#freightPrice')) {
      preview.style.display = 'block';
      $('#freightPrice').textContent = order.freight_cost;
      $('#freightCurrency').textContent = order.freight_currency || '';
      $('#freightCalcStatus').textContent = '（当前保存的运费）';
    }
  }

  if (isEdit && order && order.id) {
    // v15.3.15：库存同源那一块是异步的（要查库存 + 比差异），别挡着弹窗
    renderInventorySource(order.id).catch(e => console.warn('库存同源读取失败:', e));
  }

  if (isEdit && order && order.id) {
    // 顺序是有讲究的：矩阵回来 → 默认选中最低价（需求②）→ 画出选中项那一行的价。
    // 第三步传 true（不自动外呼）：打开弹窗不该因为「这个产品本轮没试算」就悄悄打一次
    // 外呼，交给操作员点「只重算该产品」（需求①）。
    loadQuotes(order.id)
      .then(() => applyCheapestDefault(order))
      .then(() => window.onProductChange(order.id, true))
      .catch(e => console.warn('报价矩阵初始化失败:', e));
  }
}

// v15.3.15：已出单（含「已完成」）的状态集合 —— 与后端 models.LOCKED_STATUSES 同一口径
const LOCKED_STATUS_SET = new Set(['submitted', 'confirmed', 'shipped', 'delivered', 'completed']);

// 草稿 / 异常单才能保存和提交；别的状态打开的是详情，弹窗只是看
function _orderEditable(order) {
  return order.status === 'draft' || order.status === 'error';
}

// v14.9.8 需求②：编辑订单时默认选中**试算价格最低**的厂商物流产品。
//
// 两条边界必须守住，否则会把 v14.2 的「人工选定优先」毁掉：
//  · 订单 product_locked=1（操作员手工选过这个产品）→ **不动他的选择**，只在旁边提示
//    「最低价是 X，点此改用」。静默换掉别人锁定的产品，和 14.9.7 那个「说明行盖掉
//    锁定产品」是同一类事故。
//  · 自动选中的产品若与库里不同，保存时**不能被当成人工选定**上锁 —— 否则操作员只是
//    来改个地址、顺手一保存，这单就永久脱离「跟最低价」了。所以 gatherFormData 会带
//    product_auto:1，后端 api_update_order 据此不上锁。
async function applyCheapestDefault(order) {
  const note = document.getElementById('autoPickNote');
  const best = state.quotesCheapest;
  if (!note) return;
  if (!best || !best.product_code) { note.innerHTML = ''; return; }
  // v15.1.2：已提交的单不再改选：下拉要如实显示它走的厂商和产品。
  // 厂商关掉以后矩阵里没有它的行，不拦的话详情里每一单都会被「默认选中」到别家。
  if (order && order.status && !_orderEditable(order)) { note.innerHTML = ''; return; }
  // ⚠️ 要和**下拉当前值**比，不能和 order.product_code 比：
  //    「重新试算（所有厂商）」跑完，后端已经把最低价回写进未锁定的订单了
  //    （quote_all_products 结尾那段），手里的 order 还是打开弹窗那一刻的快照 ——
  //    拿它比会说出「库里存的是 X」这种已经不成立的话。
  const selVendor = (($('#mVendor') && $('#mVendor').value) || '');
  const selCode = (($('#mProduct') && $('#mProduct').value) || '');
  const bestCode = String(best.product_code);
  const money = _money(best.price, best.currency);
  const label = best.vendor + ' · ' + (best.product_name || bestCode) + ' ' + money;

  if (best.vendor === selVendor && bestCode === selCode) {
    note.innerHTML = '<span style="color:var(--success)">✓ 当前选中的就是最低价 '
      + escapeHtml(money) + '</span>';
    return;
  }
  if (order && order.product_locked && selCode && selCode !== 'AUTO_LOWEST_PRICE') {
    note.innerHTML = '🔒 该单的物流产品是人工锁定的，已保留你的选择；最低价是 <b>'
      + escapeHtml(label) + '</b> <a href="javascript:void(0)" onclick="pickQuotedProduct('
      + jsLit(best.vendor) + ',' + jsLit(bestCode) + ')">改用</a>';
    return;
  }
  const was = selCode;
  await window.pickQuotedProduct(best.vendor, bestCode, true);
  // 选上了再说选上了。<select> 对不存在的 value 是静默吃掉的，
  // ensureProductOption 已经把伪产品/已下架产品补进去了，但万一还是没落上，
  // 提示语就不能说「已默认选中」—— 那比不提示更坑人。
  if ((($('#mProduct') && $('#mProduct').value) || '') !== bestCode) {
    state.productAuto = false;
    note.innerHTML = '⚠️ 最低价是 <b>' + escapeHtml(label)
      + '</b>，但它没能落进产品下拉 '
      + '<a href="javascript:void(0)" onclick="pickQuotedProduct('
      + jsLit(best.vendor) + ',' + jsLit(bestCode) + ')">再试一次</a>';
    return;
  }
  note.innerHTML = '<span style="color:var(--success)">✓ 已默认选中最低价 '
    + escapeHtml(label) + '</span>'
    + (was ? '（原来选的是 ' + escapeHtml(was) + '，保存后生效）' : '');
}

// ============ 试算结果（逐箱 × 逐产品，v14.9.6） ============
// 为什么单独一个入口：shipos 是**按箱拆单**出单的（orderid = 箱号），一个多箱单在每个渠道上
// 其实是 N 次试算，订单列表上那个运费只是「各箱之和」。操作员要对账就得看到这一层。
window.showQuoteResult = async (orderId) => {
  $('#modalRoot').innerHTML = `
    <div class="modal-mask" onclick="if(event.target===this)closeModal()">
      <div class="modal wide" style="max-width:920px;">
        <div class="modal-head"><h3>试算结果</h3>
          <button class="modal-close" onclick="closeModal()">&times;</button></div>
        <div class="modal-body" style="max-height:72vh;overflow:auto;"
             id="quoteResultBody">加载中…</div>
        <div class="modal-foot">
          <button class="btn btn-ghost" id="qrRequote"
                  onclick="requoteFromResult(${orderId})">🔄 重新试算</button>
          <button class="btn btn-ghost" onclick="closeModal()">关闭</button>
        </div>
      </div>
    </div>`;
  await renderQuoteResult(orderId);
};

window.requoteFromResult = async (orderId) => {
  const btn = document.getElementById('qrRequote');
  if (btn) { btn.disabled = true; btn.textContent = '试算中…'; }
  try {
    await api('/api/ship123/orders/' + orderId + '/quote-all', { method: 'POST' });
    await renderQuoteResult(orderId);
  } catch (e) {
    toast(e.message, 'err');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '🔄 重新试算'; }
  }
};

function _money(v, cur) {
  if (v === null || v === undefined) return '—';
  const sym = (cur === 'EUR' || !cur) ? '€' : (cur === 'USD' ? '$' : cur + ' ');
  return sym + (Math.round(parseFloat(v) * 100) / 100);
}

async function renderQuoteResult(orderId) {
  const body = document.getElementById('quoteResultBody');
  if (!body) return;
  let d;
  try {
    d = await api('/api/ship123/orders/' + orderId + '/quotes');
  } catch (e) {
    body.innerHTML = '<div style="color:var(--danger)">加载失败：' + escapeHtml(e.message) + '</div>';
    return;
  }
  state.quoteResult = d;

  const boxes = d.boxes || [];
  const totals = d.box_totals || [];
  // v14.9.7：「这条路本来就不通」（已知不适用、本轮没外呼）与「该通却没通」（真失败）
  // 分开显示 —— 混在一起操作员看到的就是一片红，分不清哪几条要跟进。
  // 判据用共用的 _isNaQuote（v14.9.8 把它提到模块级，比价列表那边也要同一套口径）。
  const _isNA = _isNaQuote;
  // v14.9.13：订单合计**两家都从 items（订单级表）来** —— 那是编辑弹窗读的同一份数，
  // 也是比价选产品、回写 orders.freight_cost 用的同一份。
  // 原来 shipos 走的是 box_totals（从逐箱表重算的另一套），于是两个弹窗对不上。
  // 逐箱表现在只做**说明**：几箱之和 / 缺哪几箱 / 和订单级对不对得上。
  const orderRows = (d.items || []).filter(q => !_isNA(q));
  const naRows = (d.items || []).filter(_isNA);
  const boxInfo = {};
  totals.forEach(c => { boxInfo[(c.vendor || 'shipos') + '|' + String(c.product_code)] = c; });

  let html = '';

  // ---- 订单合计 ----
  html += '<div style="font-weight:600;margin-bottom:6px">订单合计</div>';
  html += '<table class="mini-table" style="width:100%;margin-bottom:14px"><thead><tr>'
        + '<th>厂商 / 物流产品</th><th>合计</th><th>说明</th></tr></thead><tbody>';
  orderRows.forEach(q => {
    const bi = boxInfo[(q.vendor || '') + '|' + String(q.product_code)];
    const ok = (q.price !== null && q.price !== undefined);
    let note;
    if (!ok) {
      note = '<span style="color:var(--danger)">' + escapeHtml(q.error || '失败') + '</span>';
      if (bi && (bi.missing || []).length) {
        note += '<div style="color:var(--text-3);font-size:11.5px">缺 '
              + (bi.missing || []).length + ' 箱未报价：'
              + escapeHtml((bi.missing || []).slice(0, 4).join('、')) + '</div>';
      }
    } else if (bi) {
      note = '逐箱之和（' + bi.priced_boxes + ' 箱）';
      if (bi.mismatch) {
        // 真对不上就**明确标出来** —— 以前是两边各显示一个数，谁都不知道该信哪个
        note += '<div style="color:var(--danger);font-size:11.5px">⚠️ 逐箱之和是 '
              + _money(bi.boxes_sum, bi.currency) + '，与订单级对不上，请点「重新试算」</div>';
      }
    } else {
      note = '整单一次试算';
    }
    html += '<tr><td>' + escapeHtml(q.vendor) + ' · ' + escapeHtml(q.product_name || q.product_code) + '</td>'
          + '<td><b>' + _money(q.price, q.currency) + '</b></td>'
          + '<td>' + note + '</td></tr>';
  });
  if (!orderRows.length && !naRows.length) {
    html += '<tr><td colspan="3" style="color:var(--text-3)">暂无试算结果，点下方「重新试算」</td></tr>';
  }
  html += '</tbody></table>';

  // ---- 不适用 / 未外呼（默认折叠）----
  if (naRows.length) {
    html += '<details style="margin:-8px 0 14px">'
          + '<summary style="cursor:pointer;color:var(--text-3);font-size:12px">'
          + '不适用 / 未外呼（' + naRows.length + ' 条）—— 已知对本单算不出价，本轮没有浪费外呼'
          + '</summary><table class="mini-table" style="width:100%;margin-top:6px"><tbody>';
    naRows.forEach(q => {
      html += '<tr><td style="color:var(--text-3);white-space:nowrap">'
            + escapeHtml(q.vendor) + ' · ' + escapeHtml(q.product_name || q.product_code)
            + '</td><td style="color:var(--text-3)">'
            + escapeHtml(String(q.error || '').replace('[不适用] ', '')) + '</td></tr>';
    });
    html += '</tbody></table></details>';
  }

  // ---- 逐箱 × 逐产品 ----
  if (boxes.length) {
    const codes = totals.map(c => c.product_code);
    html += '<div style="font-weight:600;margin-bottom:6px">逐箱试算（shipos 按箱号出单，箱号即对方订单号）</div>';
    html += '<div style="overflow:auto"><table class="mini-table" style="width:100%"><thead><tr><th>箱号</th><th>重量</th>';
    codes.forEach(c => {
      const meta = totals.find(t => t.product_code === c) || {};
      html += '<th>' + escapeHtml(meta.product_name || c) + '</th>';
    });
    html += '</tr></thead><tbody>';
    boxes.forEach(b => {
      html += '<tr><td class="mono-no">' + escapeHtml(b.box_no || ('#' + b.box_index)) + '</td>'
            + '<td>' + (b.weight != null ? b.weight + 'kg' : '—') + '</td>';
      codes.forEach(c => {
        const it = (b.items || []).find(x => x.product_code === c);
        if (!it) { html += '<td style="color:var(--text-3)">—</td>'; return; }
        if (it.price === null || it.price === undefined) {
          html += '<td title="' + escapeHtml(it.error || '失败')
                + '" style="color:var(--danger);font-size:12px">失败</td>';
        } else {
          html += '<td><a href="javascript:void(0)" onclick="showBoxQuoteDetail('
                + b.box_index + ',' + jsLit(c) + ')" title="点开看费用明细">'
                + _money(it.price, it.currency) + '</a>'
                + (it.fqcode ? '<div style="font-size:11px;color:var(--text-3)">分区 '
                   + escapeHtml(it.fqcode) + '</div>' : '') + '</td>';
        }
      });
      html += '</tr>';
    });
    html += '</tbody></table></div>';
    html += '<div id="boxQuoteDetail" style="margin-top:12px"></div>';
  }

  body.innerHTML = html;
}

// 点某一格 → 展开 shipos 的费用明细（字段按 getPrice 的返回：总费用/分区/费用详细列表/附加费）
window.showBoxQuoteDetail = (boxIndex, code) => {
  const d = state.quoteResult || {};
  const b = (d.boxes || []).find(x => x.box_index === boxIndex) || {};
  const it = (b.items || []).find(x => x.product_code === code);
  const el = document.getElementById('boxQuoteDetail');
  if (!el || !it) return;
  const det = it.detail || {};
  const fee = det.fee_list || {};
  const LABEL = { post_fee: '邮费', gh_fee: '挂号费', cl_fee: '处理费',
                  other_fee: '其他杂费', ranyou_fee_bl: '燃油费' };
  let rows = '';
  Object.keys(LABEL).forEach(k => {
    if (fee[k] !== undefined && fee[k] !== null && fee[k] !== '') {
      rows += '<tr><td>' + LABEL[k] + '</td><td>' + escapeHtml(String(fee[k])) + '</td></tr>';
    }
  });
  (fee.saddress_tags || []).forEach(x => {
    rows += '<tr><td>住宅附加费 · ' + escapeHtml(x.title || x.field || '') + '</td><td>'
          + escapeHtml(String(x.value != null ? x.value : '')) + '</td></tr>';
  });
  (fee.other_extra_fee || []).forEach(x => {
    rows += '<tr><td>订单额外附加费 · ' + escapeHtml(x.title || x.field || '') + '</td><td>'
          + escapeHtml(String(x.value != null ? x.value : '')) + '</td></tr>';
  });
  if (!rows) rows = '<tr><td colspan="2" style="color:var(--text-3)">对方这次没有返回费用明细</td></tr>';
  el.innerHTML = '<div style="font-weight:600;margin-bottom:6px">费用明细 — '
    + escapeHtml(b.box_no || ('#' + boxIndex)) + ' / ' + escapeHtml(it.product_name || code)
    + '（总费用 ' + _money(it.price, it.currency)
    + (it.fqcode ? '，分区 ' + escapeHtml(it.fqcode) : '') + '）</div>'
    + '<table class="mini-table" style="width:100%"><tbody>' + rows + '</tbody></table>';
};

window.closeModal = () => { terminalBoxReview = null; terminalBoxReviewSequence++; $('#modalRoot').innerHTML = ''; };

// ⚠️ v14.8：这个文件整体包在 IIFE 里（第 2 行），顶层函数**不是全局的** ——
// 页面里用 inline `onchange="onVendorChange()"` 调会 ReferenceError、**静默什么都不发生**。
// 凡是 inline 事件要用到的函数，都必须像下面这样显式挂到 window。
// （厂商→产品联动一开始就是这么失效的：函数写对了，但漏了这一行导出。）
// 人工动厂商下拉 → 这就不是「系统默认选中最低价」了（保存时照旧上锁），
// 顺手把那句提示清掉。pickQuotedProduct 里调的是**模块内**的 onVendorChange（不经过这里），
// 所以它设的 state.productAuto 不会被这段抹掉。
window.onVendorChange = () => {
  state.productAuto = false;
  const n = document.getElementById('autoPickNote');
  if (n) n.innerHTML = '';
  return onVendorChange();
};

// v14.8：立刻跑一轮「所有厂商 × 所有产品」的试算（后端同步返回，约 5~10 秒）
window.requoteAll = async (orderId) => {
  if (!orderId) { toast('新建订单请先保存草稿，再试算', 'err'); return; }
  const hint = document.getElementById('requoteHint');
  if (hint) hint.textContent = '试算中…（所有厂商，约 5~10 秒）';
  try {
    const d = await api('/api/ship123/orders/' + orderId + '/quote-all', { method: 'POST' });
    await loadQuotes(orderId);
    if (hint) hint.textContent = '完成：' + (d.quoted || 0) + ' 个产品有价，' + (d.failed || 0) + ' 个失败';
    // 后端这一轮已经把最低价回写进**未锁定**的订单了（quote_all_products 结尾）——
    // 本地快照跟上，不然列表刷新前这里显示的产品和库里的不一致。
    if (state.editOrder && !state.editOrder.product_locked && d.cheapest) {
      state.editOrder.vendor = d.cheapest.vendor;
      state.editOrder.product_code = String(d.cheapest.product_code || '');
      state.editOrder.product_name = d.cheapest.product_name || '';
      state.editOrder.freight_cost = d.cheapest.price;
      state.editOrder.freight_currency = d.cheapest.currency || '';
      state.editOrder.freight_error = '';
    }
    // 跑完一轮就按新矩阵重新默认选中最低价（需求②）
    await applyCheapestDefault(state.editOrder || { id: orderId });
    const psel = document.getElementById('mProduct');
    if (psel && psel.value) await window.onProductChange(orderId, true);
  } catch (e) {
    if (hint) hint.textContent = '';
    toast(e.message, 'err');
  }
};

// 下拉 onchange 的真入口。
// 程序改 select.value **不会**触发 onchange，所以能到这里的只有「人工动过下拉」——
// 正好用来区分人工选定（要上锁）和系统默认选中最低价（不上锁）。
window.onProductPicked = async (orderId) => {
  state.productAuto = false;
  const note = document.getElementById('autoPickNote');
  if (note) note.innerHTML = '';
  // 这里故意**不**传 noAuto：人工从下拉里挑了一个本轮没试算过的产品，
  // 就是要看它多少钱 —— 直接算一次（跟 v14.8 以来的行为一致）。
  // 而矩阵里**已经失败**的产品不会走到那一步（onProductChange 在前面就
  // return 了）—— 那正是需求①要的：失败的组合只由操作员点「只重算该产品」。
  await window.onProductChange(orderId);
};

// v14.9.8 需求①：选中项这一行是「试算价格」的唯一显示位 —— 有价/失败/不适用三种都画。
// `noAuto=true` 表示「矩阵里没有这个产品时也不要自动外呼」，由调用方决定（打开弹窗、
// 刚跑完一轮试算时都传 true，避免白打外呼；也顺便保证不会和 requoteOne 互相递归）。
window.onProductChange = async (orderId, noAuto) => {
  const _vendor = (($('#mVendor') && $('#mVendor').value) || 'ship123');
  const productCode = $('#mProduct').value;
  const preview = $('#freightPreview');
  const priceEl = $('#freightPrice');
  const currencyEl = $('#freightCurrency');
  const statusEl = $('#freightCalcStatus');
  const btn = document.getElementById('requoteOneBtn');
  const errEl = document.getElementById('requoteOneErr');
  const _retry = (show) => {
    if (btn) btn.style.display = (show && orderId && ENABLED_VENDORS.has(_vendor)) ? '' : 'none';
    if (!show && errEl) { errEl.style.display = 'none'; errEl.textContent = ''; }
  };
  const _err = (msg) => {
    if (!errEl) return;
    errEl.style.display = msg ? 'block' : 'none';
    errEl.textContent = msg || '';
  };

  if (!productCode) { preview.style.display = 'none'; _retry(false); return; }
  preview.style.display = 'block';

  const _eo = state.editOrder;
  if (_eo && _eo.terminal_is_oversize && ['truck', 'economy_air'].includes(_eo.terminal_route_group)) {
    priceEl.textContent = '待配置';
    priceEl.style.color = 'var(--text-3)';
    currencyEl.textContent = '';
    statusEl.textContent = '（卡航/经济空运超大件产品待配置，暂不试算）';
    _retry(false);
    _err('');
    return;
  }
  if (!ENABLED_VENDORS.has(_vendor) && (!_eo || _orderEditable(_eo))) {
    // v15.1.2：这一单挂在已关闭的厂商上 —— 不显示旧价，也不给「只重算」（后端会拒），只说明要换一家。
    // 已提交的单不走这里：下面照常显示它保存的运费。
    priceEl.textContent = '已关闭';
    priceEl.style.color = 'var(--danger)';
    currencyEl.textContent = '';
    statusEl.textContent = '（' + vendorLabel(_vendor) + ' 已关闭，不能提交：请换一家厂商）';
    _retry(false);
    _err('');
    return;
  }
  if (_vendor === 'dpdpl') {
    // v15.1.0：DPD 波兰没有报价接口、价目表还没到 —— 不出价；也不给「只重算」（算了也是同一句话）
    priceEl.textContent = '暂无报价';
    priceEl.style.color = 'var(--text-3)';
    currencyEl.textContent = '';
    statusEl.textContent = '（DPD 价目表到了再接，现在照常可以提交打单）';
    _retry(false);
    _err('');
    return;
  }
  const _hit = quoteOf(_vendor, productCode);

  // v14.8：先查**已试算的报价矩阵** —— 命中就直接显示，不再外呼。
  if (_hit && _hit.price !== null && _hit.price !== undefined) {
    // v14.9.13：过 _money() —— 和「试算结果」弹窗、订单列表同一个口径。
    // 原来直接印原始浮点，实测显示成 `54.269999999999996 EUR`，而另一个弹窗是 `€54.27`，
    // 看起来就是「两处核对不上」（其实是同一个数的两种印法）。
    priceEl.textContent = _money(_hit.price, _hit.currency);
    priceEl.style.color = 'var(--success)';
    currencyEl.textContent = '';
    statusEl.textContent = '（已试算 ' + String(_hit.quoted_at || '').slice(5, 16) + '）';
    _retry(false);
    _err('');
    return;
  }

  // 矩阵里有这一行但没价：如实说明 + 给「只重算该产品」。
  // 原来这里会接着打一次 /calculate 实时试算 —— 失败的组合每切到它一次就白烧一次外呼，
  // 而且结果不落矩阵、关掉弹窗就没了（14.9.7 的负缓存正是为了不打这种外呼）。
  if (_hit) {
    priceEl.textContent = _isNaQuote(_hit) ? '不适用' : '试算失败';
    priceEl.style.color = 'var(--danger)';
    currencyEl.textContent = '';
    const _at = String(_hit.quoted_at || '').slice(5, 16);
    statusEl.textContent = _at ? ('（' + _at + '）') : '';
    _err(String(_hit.error || '未知原因').replace('[不适用] ', ''));
    _retry(true);
    return;
  }

  // 新建订单（无 orderId）时不自动试算，只展示提示
  if (!orderId) {
    priceEl.textContent = '-';
    priceEl.style.color = '';
    currencyEl.textContent = '';
    statusEl.textContent = '（保存草稿后可试算运费）';
    _retry(false);
    _err('');
    return;
  }

  // 矩阵里**根本没有**这个产品（换厂商后选了个本轮没试算的、或分区外的产品）。
  const eo = state.editOrder || {};
  if (eo.freight_cost && !eo.freight_error && String(eo.product_code || '') === productCode
      && String(eo.vendor || 'ship123') === _vendor) {
    // 订单上存着的运费正是这个产品的 —— 显示它，别把已有数据说成「未试算」
    priceEl.textContent = _money(eo.freight_cost, eo.freight_currency);
    priceEl.style.color = 'var(--success)';
    currencyEl.textContent = '';
    statusEl.textContent = '（当前保存的运费）';
    _err('');
    _retry(true);
    return;
  }
  if (noAuto) {
    priceEl.textContent = '未试算';
    priceEl.style.color = '';
    currencyEl.textContent = '';
    statusEl.textContent = '（本轮没算这个产品）';
    _err('');
    _retry(true);
    return;
  }
  await window.requoteOne(orderId, true);
};

// v14.9.8 需求①：只对**当前选中的那一个** (厂商, 产品) 重新试算。
// 走 /quote-one 而不是 /calculate：前者会把结果**写进报价矩阵**（关掉弹窗再打开还在）、
// 带「省州清空重试」兜底、成功还会把这个组合从负缓存里解封。
window.requoteOne = async (orderId, silent) => {
  const psel = $('#mProduct');
  const code = (psel && psel.value) || '';
  const vendor = (($('#mVendor') && $('#mVendor').value) || 'ship123');
  if (!orderId) { toast('新建订单请先保存草稿，再试算', 'err'); return; }
  if (!code) { toast('请选择物流产品', 'err'); return; }
  const preview = $('#freightPreview');
  const priceEl = $('#freightPrice');
  const btn = document.getElementById('requoteOneBtn');
  const errEl = document.getElementById('requoteOneErr');
  if (preview) preview.style.display = 'block';
  if (priceEl) { priceEl.textContent = '计算中…'; priceEl.style.color = ''; }
  if ($('#freightCurrency')) $('#freightCurrency').textContent = '';
  if ($('#freightCalcStatus')) $('#freightCalcStatus').textContent = '';
  if (errEl) { errEl.style.display = 'none'; errEl.textContent = ''; }
  if (btn) { btn.disabled = true; btn.textContent = '试算中…'; }
  try {
    const d = await api('/api/ship123/orders/' + orderId + '/quote-one', {
      method: 'POST',
      body: JSON.stringify({ vendor: vendor, productCode: code }),
    });
    // 后端连带回整张矩阵（单点重算会解封/学习负缓存，别的行的说明也可能变了）
    _absorbQuotes(d);
    await window.onProductChange(orderId, true);   // true：矩阵里现在一定有这一行，不会递归
    if (!silent) {
      const ok = (d.price !== null && d.price !== undefined);
      toast(ok ? ('试算成功：' + _money(d.price, d.currency))
               : ('仍然算不出来：' + String(d.error || '未知原因').replace('[不适用] ', '')),
            ok ? 'ok' : 'err');
    }
  } catch (e) {
    if (priceEl) { priceEl.textContent = '试算失败'; priceEl.style.color = 'var(--danger)'; }
    if (errEl) { errEl.style.display = 'block'; errEl.textContent = e.message; }
    if (!silent) toast(e.message, 'err');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '🔁 只重算该产品'; btn.style.display = ''; }
  }
};

function gatherFormData() {
  const getBoxDetails = () => {
    const rows = $$$('#boxRows .box-detail-row');
    return Array.from(rows).map(row => ({
      box_no: (row.querySelector('.b-boxno')?.value || '').trim(),
      // v15.3.6：打开弹窗时这一箱的号（「＋ 添加箱」加的行没有）—— 改了号，后端把库存 / 货柜订单里的同一箱一起改
      orig_box_no: row.dataset.origBoxNo || '',
      weight: parseFloat(row.querySelector('.b-weight').value) || 0,
      length: parseInt(row.querySelector('.b-length').value) || 0,
      width: parseInt(row.querySelector('.b-width').value) || 0,
      height: parseInt(row.querySelector('.b-height').value) || 0,
      quantity: parseInt(row.querySelector('.b-qty').value) || 1,
    })).filter(b => b.weight > 0);
  };
  const productSelect = $('#mProduct');
  const selectedOption = productSelect.options[productSelect.selectedIndex];
  // v14.9.8：优先读建 option 时挂上的 data-*。原来只按 option 文本切字符串 ——
  // 伪产品「📦 混合（按箱最优）」里没有 ' - '，切出来 product_name='' /
  // carrier='📦 混合（按箱最优）'，编辑这种单一保存就把产品名擦掉、承运商写坏。
  // 后面那段 ?? 兜底留给别处建的、没有 data-* 的 option。
  const productName = selectedOption?.dataset?.name
    ?? (selectedOption?.text?.split(' - ')[1]?.split(' (')[0] || '');
  const carrier = selectedOption?.dataset?.carrier
    ?? (selectedOption?.text?.split(' - ')[0] || '');

  return {
    order_no: $('#mOrderNo').value.trim(),
    reference_no: $('#mRefNo').value.trim(),
    // v14.8：厂商随订单一起存。缺省 ship123 —— 老表单/老脚本不传也照旧
    vendor: ($('#mVendor') && $('#mVendor').value) || 'ship123',
    product_code: $('#mProduct').value,
    product_name: productName,
    carrier: carrier,
    // v14.9.8：1 = 这个产品是**系统默认选中的最低价**，不是人工选定 ——
    // 后端据此不把这次保存当成「人工锁定」（见 api_update_order 的注释）。
    product_auto: state.productAuto ? 1 : 0,
    recipient_name: $('#mRName').value.trim(),
    recipient_contact_name: $('#mRContact').value.trim(),
    recipient_company: $('#mRCompany').value.trim(),
    recipient_extra_address: $('#mRExtra').value.trim(),
    recipient_phone: $('#mRPhone').value.trim(),
    recipient_email: $('#mREmail').value.trim(),
    recipient_country_code: $('#mRCountry').value.trim().toUpperCase(),
    recipient_state: $('#mRState').value.trim(),
    recipient_city: $('#mRCity').value.trim(),
    recipient_postcode: $('#mRPostcode').value.trim(),
    recipient_address1: $('#mRAddr1').value.trim(),
    recipient_address2: $('#mRAddr2').value.trim(),
    recipient_address_second: $('#mRAddrSecond').value.trim(),
    box_details: getBoxDetails(),
    total_weight: getBoxDetails().reduce((s, b) => s + (b.weight * b.quantity), 0),
    box_count: getBoxDetails().reduce((s, b) => s + b.quantity, 0),
    declared_value: parseFloat($('#mDeclaredValue').value) || 0,
    declared_currency: $('#mDeclaredCurrency').value.trim() || 'USD',
    customs_desc: $('#mCustomsDesc').value.trim(),
    remark: $('#mRemark').value.trim(),
  };
}

window.createOrder = async () => {
  const data = gatherFormData();
  if (!data.product_code) { toast('请选择物流产品', 'err'); return; }
  if (!data.recipient_name || !data.recipient_country_code || !data.recipient_address1 || !data.recipient_city || !data.recipient_postcode) {
    toast('请填写必填的收件人信息', 'err'); return;
  }
  try {
    const res = await api('/api/ship123/orders', { method: 'POST', body: JSON.stringify(data) });
    toast(`订单创建成功: ${res.order_no}`);
    closeModal();
    loadOrders();
  } catch (e) { toast(e.message, 'err'); }
};

// v15.3.6 分箱号同源：改了分箱号时，提示库存管理 / 货柜订单（/ 同单号的其它打单记录）里的同一箱也跟着改了
function boxSyncNote(sync) {
  if (!sync || !sync.renamed) return '';
  const n = Object.keys(sync.renamed).length;
  if (!n) return '';
  const parts = [];
  if (sync.inventory_boxes) parts.push(`库存 ${sync.inventory_boxes} 箱`);
  if ((sync.container_orders || []).length) parts.push(`货柜订单 ${sync.container_orders.length} 单`);
  if ((sync.ship123_orders || []).length) parts.push(`其它打单记录 ${sync.ship123_orders.length} 单`);
  return `；改了 ${n} 个分箱号` + (parts.length ? `，已同步到${parts.join('、')}` : '');
}

window.saveOrder = async (id) => {
  const data = gatherFormData();
  try {
    const res = await api(`/api/ship123/orders/${id}`, { method: 'PUT', body: JSON.stringify(data) });
    // v14.1：选中的物流产品报不出价时后端会把原因带回来 —— 立刻提示，
    // 别让用户以为保存成功、过一会才发现运费是空的。
    if (res && res.warning) { toast('已保存' + boxSyncNote(res.box_sync) + '，但' + res.warning, 'err'); }
    else { toast('保存成功' + boxSyncNote(res && res.box_sync)); }
    closeModal();
    loadOrders();
  } catch (e) { toast(e.message, 'err'); }
};

// v15.3.15：异常单「保存并移入草稿」—— 地址人工核验无误就走草稿打单那条路
// （原来异常单在这个弹窗里只能「保存并提交」，提交成功后行还被当异常画、拿不到面单按钮）。
window.saveAndMoveToDraft = async (id) => {
  const data = gatherFormData();
  try {
    const res = await api(`/api/ship123/orders/${id}`, { method: 'PUT', body: JSON.stringify(data) });
    if (res && res.warning) toast('已保存' + boxSyncNote(res.box_sync) + '，但' + res.warning, 'err');
    const moved = await api('/api/ship123/orders/move-to-draft', {
      method: 'POST', body: JSON.stringify({ ids: [id] }),
    });
    if (moved.failed) {
      const d = (moved.failed_details || [])[0] || {};
      toast(d.error || '移入草稿失败', 'err');
      return;
    }
    closeModal();
    toast('已保存并移入草稿：在「草稿」页签里提交打单，出单后就能下载面单');
    loadOrders();
  } catch (e) { toast(e.message, 'err'); }
};

window.createAndSubmit = async () => {
  const data = gatherFormData();
  if (!data.product_code) { toast('请选择物流产品', 'err'); return; }
  if (!data.recipient_name || !data.recipient_country_code || !data.recipient_address1 || !data.recipient_city || !data.recipient_postcode) {
    toast('请填写必填的收件人信息', 'err'); return;
  }
  try {
    const res = await api('/api/ship123/orders', { method: 'POST', body: JSON.stringify(data) });
    toast(`订单创建成功，正在提交 ${vendorLabel(data.vendor)}…`);
    const sub = await submitOrder(res.id, false);
    closeModal();
    loadOrders();
    // v15.3.6：ShipOS 收件人地址超长没提交 —— 草稿已经建好，直接打开它的编辑弹窗改地址
    if (sub === 'addr_too_long') showOrderDetail(res.id);
  } catch (e) { toast(e.message, 'err'); }
};

window.saveAndSubmit = async (id) => {
  const data = gatherFormData();
  try {
    const res = await api(`/api/ship123/orders/${id}`, { method: 'PUT', body: JSON.stringify(data) });
    if (res && res.warning) { toast('已保存' + boxSyncNote(res.box_sync) + '，但' + res.warning, 'err'); }
    else { toast('保存成功' + boxSyncNote(res && res.box_sync) + '，正在提交 ' + vendorLabel(data.vendor) + '…'); }
    const sub = await submitOrder(id, false);
    // v15.3.6：ShipOS 收件人地址超长没提交 —— 已经保存了，弹窗留着给人直接改地址
    if (sub === 'addr_too_long') { loadOrders(); return; }
    closeModal();
    loadOrders();
  } catch (e) { toast(e.message, 'err'); }
};

// ============ 提交打单 ============
// v15.0.26：先照常提交；后端回 need_sender（这一单走 ShipOS、还没逐箱选发件地址）就弹窗选，
// 选完带上 sender_ids 再提交一次。不在前端预判厂商 ——「自动选择最低运费」要到后端定完价才知道是不是 ShipOS。
window.submitOrder = async (id, reload=true) => {
  try {
    let body = {};
    for (let round = 0; round < 3; round++) {
      let res;
      try {
        res = await api(`/api/ship123/orders/${id}/submit`, { method: 'POST', body: JSON.stringify(body) });
      } catch (e) {
        if (e.data && e.data.addr_too_long) {
          // ShipOS 收件人地址超过 35 个字符 —— 后端已自动转入「异常」状态，刷新列表并提示修改
          if (reload) {
            await loadOrders();
            if (confirm(e.message + '\n（该订单已自动转入「异常」列表）\n\n现在打开这张单的编辑弹窗改地址吗？')) showOrderDetail(id);
          } else {
            alert(e.message + '\n（该订单已自动转入「异常」列表，修改后请点「移入草稿」）');
          }
          return 'addr_too_long';
        }
        if (e.data && e.data.need_dpdpl_sender) {
          // v15.1.0：DPD 波兰还没有可用的（波兰境内）发件地址 —— 直接把发件地址弹窗打开
          toast(e.message, 'err');
          openSenderManager();
          return;
        }
        if (!(e.data && e.data.need_sender)) throw e;
        // 第二轮还要选：说明上一轮选的地址刚被删了 —— 把原因亮出来再让人重选
        if (round > 0) toast(e.message, 'err');
        const picked = await pickShiposSenders([{ id, order_no: e.data.order_no, boxes: e.data.boxes || [] }]);
        if (!picked) { toast('已取消提交：ShipOS 打单每一箱都必须选择发件地址', 'err'); return; }
        body = { sender_ids: picked[String(id)] || {} };
        continue;
      }
      toast(`提交成功！跟踪号: ${res.tracking_no || '待返回'}`
        + (res.label_error ? `；面单还没取到（${res.label_error}），点「面单」会重取` : ''),
        res.label_error ? 'err' : 'ok');
      if (reload) loadOrders();
      return;
    }
    toast('提交未完成：所选发件地址反复核对不通过，请刷新发件地址列表后重试', 'err');
  } catch (e) { toast(e.message, 'err'); }
};

// ============ ShipOS 发件地址（v15.0.26） ============
// 需求：选 ShipOS 的单，批量打单 / 列表提交都必须选发件地址（= 建单入参 from_address）；
// 多箱的单以箱号为订单号，**每一个箱号都要选对应的发件地址**。
// 字段与 from_address 一一对应（顺序也照需求 / openapi.json），后端 GET 时把叫法与必填项一并给过来。
const SENDER_FIELDS_FALLBACK = [
  { key: 'faddid', label: '发件地址ID', required: false }, { key: 'name', label: '发件人', required: true },
  { key: 'company', label: '发件公司', required: false }, { key: 'addr1', label: '发件地址1', required: true },
  { key: 'addr2', label: '发件地址2', required: false }, { key: 'city', label: '发件城市', required: true },
  { key: 'tel', label: '发件号码', required: true }, { key: 'state', label: '发件州/省', required: true },
  { key: 'postcode', label: '发件邮编', required: false }, { key: 'country', label: '发件国家', required: true },
  { key: 'email', label: '发件邮箱', required: false }, { key: 'addrnumber', label: '门牌号', required: false },
];
const SENDER_HINTS = {
  faddid: 'ShipOS 系统里已有的发件地址 ID；填了（大于 0 且对方系统里存在）ShipOS 优先用它。不用就留空',
  state: 'ShipOS 必填（德国北威州可填 NRW）',
  country: '两位国家代码，如 DE、NL；波兰是 PL（不是 PO）',
  tel: '注意承运商可能限制长度',
};

async function fetchSenderAddresses() {
  const res = await api('/api/ship123/sender-addresses');
  return { items: (res && res.items) || [], fields: (res && res.fields && res.fields.length) ? res.fields : SENDER_FIELDS_FALLBACK,
           dpdpl: (res && res.dpdpl) || { enabled: false } };
}

// 发件地址管理弹窗：列表 + 新增 / 编辑 / 删除。开在独立的 #senderMgrRoot、叠在最上层 ——
// 它也会从「选择发件地址」弹窗里打开（那时编辑弹窗可能还开着），不能把下面的弹窗冲掉。
// onClose：关窗时回调（选发件地址的弹窗据此刷新下拉）。
function openSenderManager(onClose) {
  let root = document.getElementById('senderMgrRoot');
  if (!root) { root = document.createElement('div'); root.id = 'senderMgrRoot'; document.body.appendChild(root); }
  let fields = SENDER_FIELDS_FALLBACK;
  let items = [];
  let dpd = { enabled: ENABLED_VENDORS.has('dpdpl') };   // v15.1.0：DPD 波兰默认发件地址（load 后以后端为准）
  let editingId = null;     // null = 没在编辑；0 = 新增；>0 = 编辑那一条
  const close = () => { root.innerHTML = ''; if (onClose) onClose(); };

  root.innerHTML = `
    <div class="modal-mask" style="z-index:120;">
      <div class="modal wide" style="max-width:1080px;">
        <div class="modal-head"><h3 id="sndTitle">📮 发件地址（ShipOS 打单）</h3>
          <button class="modal-close" data-act="close">&times;</button></div>
        <div class="modal-body">
          <p id="sndDpdNote" hidden style="font-size:12px;color:var(--text-3);margin:-4px 0 10px;"></p>
          <div style="display:flex;gap:8px;align-items:center;margin-bottom:10px;">
            <button class="btn btn-primary-solid" data-act="add">＋ 新增发件地址</button>
            <span id="sndStatus" style="font-size:12px;color:var(--text-3);"></span>
          </div>
          <div id="sndList" style="max-height:38vh;overflow:auto;"></div>
          <div id="sndForm" hidden style="margin-top:14px;border-top:1px solid var(--card-border);padding-top:14px;"></div>
        </div>
        <div class="modal-foot"><button class="btn btn-ghost" data-act="close">关闭</button></div>
      </div>
    </div>`;
  // 事件挂在这一次新建的遮罩上（关窗时随它一起销毁）—— #senderMgrRoot 本身一直留在页面上，
  // 挂在它身上的话每打开一次就多一个监听，第二次打开点「保存」会连发两次。
  const mask = root.firstElementChild;
  const status = root.querySelector('#sndStatus');
  const listEl = root.querySelector('#sndList');
  const formEl = root.querySelector('#sndForm');

  const renderList = () => {
    if (!items.length) {
      listEl.innerHTML = '<div style="padding:18px;text-align:center;color:var(--text-3);font-size:13px;">还没有发件地址 —— 点「＋ 新增发件地址」录一个</div>';
      return;
    }
    const cell = (v) => escapeHtml(v || '');
    // v15.1.0：DPD 波兰开着时多一列 —— 只有国家 PL 的地址能设成 DPD波兰默认（DPD 对别国发件地址直接拒单）
    const dpdCell = (a) => {
      if (!dpd.enabled) return '';
      const isPl = String(a.country || '').toUpperCase() === 'PL';
      if (Number(a.dpdpl_default) === 1 && isPl) {
        return `<td><span class="meta-chip" style="background:var(--primary-soft);color:var(--primary);">✓ 默认</span>
          <button class="btn btn-sm btn-ghost" data-act="dpd-clear" title="不再作为 DPD波兰 默认发件地址">取消</button></td>`;
      }
      if (!isPl) return `<td><span style="color:var(--text-3);font-size:12px;" title="DPD 波兰只收波兰境内（国家 PL）的发件地址">非 PL</span></td>`;
      const auto = (dpd.sender_id === a.id) ? '<div style="color:var(--text-3);font-size:11px;">（唯一的 PL 地址，正在用）</div>' : '';
      return `<td><button class="btn btn-sm btn-ghost" data-act="dpd-set">设为 DPD波兰默认</button>${auto}</td>`;
    };
    listEl.innerHTML = `<table class="mini-table" style="width:100%;">
      <thead><tr><th>#</th><th>发件地址ID</th><th>发件人 / 发件公司</th><th>地址（地址1 / 地址2 / 门牌号）</th>
        <th>城市 / 州省 / 邮编 / 国家</th><th>号码 / 邮箱</th>${dpd.enabled ? '<th>DPD波兰</th>' : ''}<th>操作</th></tr></thead>
      <tbody>${items.map(a => `<tr data-sid="${escapeHtml(a.id)}">
        <td>${escapeHtml(a.id)}</td>
        <td>${a.faddid ? escapeHtml(a.faddid) : '<span style="color:var(--text-3)">0</span>'}</td>
        <td style="white-space:normal;">${cell(a.name)}${a.company ? '<br><span style="color:var(--text-3)">' + cell(a.company) + '</span>' : ''}</td>
        <td style="white-space:normal;">${cell(a.addr1)}${a.addr2 ? ' / ' + cell(a.addr2) : ''}${a.addrnumber ? ' / ' + cell(a.addrnumber) : ''}</td>
        <td style="white-space:normal;">${cell(a.city)} / ${cell(a.state)} / ${cell(a.postcode)} / ${cell(a.country)}</td>
        <td style="white-space:normal;">${cell(a.tel)}${a.email ? '<br><span style="color:var(--text-3)">' + cell(a.email) + '</span>' : ''}</td>
        ${dpdCell(a)}
        <td><button class="btn btn-sm btn-ghost" data-act="edit">编辑</button>
            <button class="btn btn-sm btn-danger-ghost" data-act="del">删除</button></td>
      </tr>`).join('')}</tbody></table>`;
  };

  const renderDpdNote = () => {
    const t = root.querySelector('#sndTitle');
    const n = root.querySelector('#sndDpdNote');
    if (t) t.textContent = dpd.enabled ? '📮 发件地址（ShipOS / DPD波兰 打单）' : '📮 发件地址（ShipOS 打单）';
    if (!n) return;
    n.hidden = !dpd.enabled;
    if (!dpd.enabled) return;
    n.innerHTML = 'DPD波兰：发件地址<b>必须在波兰境内</b>（国家填 <code>PL</code>），打单时用「DPD波兰」一列里设为默认的那一条'
      + '（只有一条 PL 地址时自动用它）；不用逐箱选。'
      + (dpd.sender_error ? ` <span style="color:var(--danger);">当前：${escapeHtml(dpd.sender_error)}</span>` : '');
  };

  const renderForm = () => {
    if (editingId === null) { formEl.hidden = true; formEl.innerHTML = ''; return; }
    const a = editingId ? (items.find(x => x.id === editingId) || {}) : {};
    formEl.hidden = false;
    formEl.innerHTML = `
      <h4 style="font-size:13px;color:var(--text-2);margin-bottom:10px;">${editingId ? '编辑发件地址 #' + escapeHtml(editingId) : '新增发件地址'}</h4>
      <div class="form-grid" style="grid-template-columns:repeat(3,1fr);">
        ${fields.map(f => `<div class="form-item">
          <label>${escapeHtml(f.label)}${f.required ? ' <span style="color:var(--coral)">*</span>' : ''}</label>
          <input data-key="${escapeHtml(f.key)}" ${f.key === 'faddid' ? 'type="number" min="0" step="1" placeholder="0"' : ''}
                 ${f.key === 'country' ? 'maxlength="2" style="text-transform:uppercase;"' : ''}
                 value="${escapeHtml(f.key === 'faddid' ? (a.faddid ? a.faddid : '') : (a[f.key] || ''))}">
          ${SENDER_HINTS[f.key] ? '<div class="hint">' + escapeHtml(SENDER_HINTS[f.key]) + '</div>' : ''}
        </div>`).join('')}
      </div>
      <div id="sndErr" style="color:var(--danger);font-size:12.5px;margin-top:8px;"></div>
      <div style="display:flex;gap:8px;margin-top:10px;">
        <button class="btn btn-coral-solid" data-act="save">保存</button>
        <button class="btn btn-ghost" data-act="cancel-edit">取消</button>
      </div>`;
    const first = formEl.querySelector('input[data-key="name"]');
    if (first) first.focus();
  };

  const load = async () => {
    status.textContent = '正在读取…';
    try {
      const r = await fetchSenderAddresses();
      items = r.items; fields = r.fields; dpd = r.dpdpl;
      status.textContent = `共 ${items.length} 个发件地址`;
      renderDpdNote();
      renderList();
      renderForm();
    } catch (e) {
      status.textContent = '读取失败：' + e.message;
    }
  };

  const save = async () => {
    const err = formEl.querySelector('#sndErr');
    const body = {};
    formEl.querySelectorAll('input[data-key]').forEach(inp => { body[inp.dataset.key] = inp.value.trim(); });
    if (body.country) body.country = body.country.toUpperCase();
    const miss = fields.filter(f => f.required && !body[f.key]).map(f => f.label);
    if (miss.length) { err.textContent = '请填写：' + miss.join('、'); return; }
    try {
      if (editingId) {
        await api(`/api/ship123/sender-addresses/${editingId}`, { method: 'PUT', body: JSON.stringify(body) });
        toast('发件地址已保存');
      } else {
        await api('/api/ship123/sender-addresses', { method: 'POST', body: JSON.stringify(body) });
        toast('发件地址已新增');
      }
      editingId = null;
      await load();
    } catch (e) { err.textContent = e.message; }
  };

  mask.addEventListener('click', async (ev) => {
    const btn = ev.target.closest('[data-act]');
    if (!btn || !mask.contains(btn)) return;
    const act = btn.dataset.act;
    if (act === 'close') { close(); return; }
    if (act === 'add') { editingId = 0; renderForm(); return; }
    if (act === 'cancel-edit') { editingId = null; renderForm(); return; }
    if (act === 'save') { save(); return; }
    const tr = btn.closest('tr[data-sid]');
    const sid = tr ? Number(tr.dataset.sid) : 0;
    if (act === 'edit' && sid) { editingId = sid; renderForm(); return; }
    if ((act === 'dpd-set' || act === 'dpd-clear') && sid) {
      try {
        await api(`/api/ship123/sender-addresses/${sid}/dpdpl-default`,
                  { method: act === 'dpd-set' ? 'POST' : 'DELETE' });
        toast(act === 'dpd-set' ? `已设为 DPD波兰 默认发件地址（#${sid}）` : '已取消 DPD波兰 默认');
        await load();
      } catch (e) { toast(e.message, 'err'); }
      return;
    }
    if (act === 'del' && sid) {
      const a = items.find(x => x.id === sid) || {};
      if (!confirm(`确定删除发件地址 #${sid}「${a.label || ''}」吗？\n\n已经用它打过的箱子不受影响（箱上记着当时的地址）。`)) return;
      try {
        await api(`/api/ship123/sender-addresses/${sid}`, { method: 'DELETE' });
        toast('发件地址已删除');
        if (editingId === sid) editingId = null;
        await load();
      } catch (e) { toast(e.message, 'err'); }
    }
  });
  load();
}

// 选择发件地址弹窗（ShipOS 打单逐箱选）。
// orders: [{id, order_no, boxes: [{index, box_no, weight, product_code, product_name, sender_id, sender_label}]}]
// 返回 Promise：{ "<订单id>": { "<箱下标>": 发件地址id } }；取消返回 null。
// 开在独立的 #senderModalRoot 里、叠在编辑弹窗上面 ——「保存并提交」时编辑弹窗还在 #modalRoot 里开着，不能把它冲掉。
// 只预选**这一箱上次选过且仍在列表里**的地址；没选过的一律空着，必须人选（「全部设为」可一次填满）。
function pickShiposSenders(orders) {
  return new Promise((resolve) => {
    let root = document.getElementById('senderModalRoot');
    if (!root) { root = document.createElement('div'); root.id = 'senderModalRoot'; document.body.appendChild(root); }
    const close = (val) => { root.innerHTML = ''; resolve(val); };
    const total = orders.reduce((s, o) => s + (o.boxes || []).length, 0);
    const rows = orders.map(o => (o.boxes || []).map(b => `
      <tr data-oid="${escapeHtml(o.id)}" data-idx="${escapeHtml(b.index)}">
        <td>${escapeHtml(o.order_no || o.id)}</td>
        <td style="font-family:var(--mono);">${escapeHtml(b.box_no)}</td>
        <td>${escapeHtml(b.weight ?? '')}</td>
        <td>${escapeHtml(b.product_name || b.product_code || '')}</td>
        <td><select class="snd-sel" data-saved="${escapeHtml(b.sender_id || '')}" style="min-width:280px;max-width:420px;">
          <option value="">请选择发件地址</option></select></td>
      </tr>`).join('')).join('');
    root.innerHTML = `
      <div class="modal-mask" style="z-index:110;">
        <div class="modal wide" style="max-width:980px;">
          <div class="modal-head"><h3>📮 选择发件地址（ShipOS）</h3>
            <button class="modal-close" data-act="cancel">&times;</button></div>
          <div class="modal-body">
            <p style="font-size:12px;color:var(--text-3);margin-bottom:10px;">
              ShipOS 打单<b>一箱一单、箱号即订单号</b>，每一个箱号都必须选择发件地址（即建单入参 from_address）。
              共 ${orders.length} 单 ${total} 箱。</p>
            <div style="display:flex;gap:8px;align-items:center;margin-bottom:10px;flex-wrap:wrap;">
              <span style="font-size:12.5px;">全部设为</span>
              <select id="sndAll" style="min-width:280px;max-width:420px;"><option value="">—</option></select>
              <button class="btn btn-ghost" data-act="refresh">🔄 刷新列表</button>
              <button class="btn btn-ghost" data-act="manage">📮 管理发件地址</button>
              <span id="sndPickStatus" style="font-size:12px;color:var(--text-3);"></span>
            </div>
            <div style="max-height:52vh;overflow:auto;">
              <table class="mini-table" style="width:100%;">
                <thead><tr><th>订单号</th><th>箱号（ShipOS 订单号）</th><th>重量(kg)</th><th>渠道</th><th>发件地址 *</th></tr></thead>
                <tbody>${rows}</tbody></table>
            </div>
            <div id="sndPickErr" style="color:var(--danger);font-size:12.5px;margin-top:8px;"></div>
          </div>
          <div class="modal-foot">
            <button class="btn btn-coral-solid" data-act="ok" disabled>确认并提交</button>
            <button class="btn btn-ghost" data-act="cancel">取消</button>
          </div>
        </div>
      </div>`;
    const okBtn = root.querySelector('[data-act="ok"]');
    const allSel = root.querySelector('#sndAll');
    const status = root.querySelector('#sndPickStatus');
    const err = root.querySelector('#sndPickErr');
    const sels = () => Array.from(root.querySelectorAll('.snd-sel'));

    const load = async () => {
      status.textContent = '正在读取发件地址…';
      okBtn.disabled = true;
      try {
        const { items } = await fetchSenderAddresses();
        if (!items.length) {
          status.textContent = '';
          sels().forEach(sel => { sel.innerHTML = '<option value="">请选择发件地址</option>'; });
          allSel.innerHTML = '<option value="">—</option>';
          err.textContent = '还没有发件地址 —— 点「📮 管理发件地址」新增一个，再回来选';
          return;
        }
        const opts = items.map(a => `<option value="${escapeHtml(a.id)}">#${escapeHtml(a.id)} ${escapeHtml(a.label)}</option>`).join('');
        const known = new Set(items.map(a => String(a.id)));
        sels().forEach(sel => {
          const keep = sel.value || sel.dataset.saved || '';
          sel.innerHTML = '<option value="">请选择发件地址</option>' + opts;
          // <select> 会静默吃掉不存在的 value —— 只回填列表里还有的地址
          if (keep && known.has(String(keep))) sel.value = String(keep);
        });
        allSel.innerHTML = '<option value="">—</option>' + opts;
        status.textContent = `共 ${items.length} 个发件地址`;
        err.textContent = '';
        okBtn.disabled = false;
      } catch (e) {
        status.textContent = '';
        err.textContent = '读取发件地址失败：' + e.message;
      }
    };

    root.querySelectorAll('[data-act="cancel"]').forEach(b => { b.onclick = () => close(null); });
    root.querySelector('[data-act="refresh"]').onclick = () => load();
    // 管理弹窗叠在上面（#senderMgrRoot），关掉后刷新这里的下拉、已选的保留
    root.querySelector('[data-act="manage"]').onclick = () => openSenderManager(() => load());
    allSel.onchange = () => {
      if (!allSel.value) return;
      sels().forEach(sel => { sel.value = allSel.value; sel.closest('tr').style.background = ''; });
    };
    root.firstElementChild.addEventListener('change', (ev) => {
      if (ev.target.classList && ev.target.classList.contains('snd-sel') && ev.target.value) {
        ev.target.closest('tr').style.background = '';
      }
    });
    okBtn.onclick = () => {
      const out = {};
      let missing = 0;
      root.querySelectorAll('tbody tr').forEach(tr => {
        const v = tr.querySelector('.snd-sel').value;
        tr.style.background = v ? '' : 'var(--danger-soft)';
        if (!v) { missing++; return; }
        out[tr.dataset.oid] = out[tr.dataset.oid] || {};
        out[tr.dataset.oid][tr.dataset.idx] = Number(v);
      });
      if (missing) { err.textContent = `还有 ${missing} 箱没选发件地址（已标红）`; return; }
      close(out);
    };
    load();
  });
}

// ============ 打单厂商开关（v15.1.2）============
// 关掉的厂商：试算不外呼、试算结果不显示、编辑订单和批量改厂商选不到；
// 挂在这家的草稿要换一家才能提交。DPD波兰 还受 config.json 约束，配置关着时这里打不开。
function openVendorSwitches() {
  let root = document.getElementById('vendorSwitchRoot');
  if (!root) { root = document.createElement('div'); root.id = 'vendorSwitchRoot'; document.body.appendChild(root); }
  let items = [];
  const close = () => { root.innerHTML = ''; };

  root.innerHTML = `
    <div class="modal-mask" style="z-index:120;">
      <div class="modal" style="max-width:560px;">
        <div class="modal-head"><h3>🏭 打单厂商</h3>
          <button class="modal-close" data-act="close">&times;</button></div>
        <div class="modal-body">
          <p style="font-size:12px;color:var(--text-3);margin-bottom:10px;">
            关闭后试算不再问这一家，编辑订单和批量改厂商也选不到它；已挂在这一家的草稿要换一家才能提交。
            已提交的单照常取面单、查轨迹。</p>
          <div id="vswList">加载中…</div>
        </div>
        <div class="modal-foot"><button class="btn btn-ghost" data-act="close">关闭</button></div>
      </div>
    </div>`;
  root.querySelectorAll('[data-act="close"]').forEach(b => { b.onclick = close; });

  const render = () => {
    const list = root.querySelector('#vswList');
    if (!list) return;
    list.innerHTML = items.map(v => `
      <div style="display:flex;align-items:center;gap:12px;padding:10px 0;border-top:1px solid var(--card-border);">
        <div style="flex:1;min-width:0;">
          <div style="font-weight:600;">${escapeHtml(v.label)}</div>
          <div style="font-size:12px;color:var(--text-3);">${escapeHtml(
            v.reason || (v.updated_at ? `${v.updated_by || '-'} 于 ${v.updated_at} 打开` : '开着'))}${
            (!v.enabled && v.configured && v.updated_at)
              ? escapeHtml(`（${v.updated_by || '-'} 于 ${v.updated_at}）`) : ''}</div>
        </div>
        <label class="switch-label" style="${v.configured ? '' : 'cursor:not-allowed;opacity:.5;'}">
          <input type="checkbox" data-vendor="${escapeHtml(v.code)}" ${v.enabled ? 'checked' : ''}
                 ${v.configured ? '' : 'disabled'}>
          <span class="switch"></span>
        </label>
      </div>`).join('');
    list.querySelectorAll('input[data-vendor]').forEach(cb => { cb.onchange = () => toggle(cb); });
  };

  const toggle = async (cb) => {
    const on = cb.checked;
    const label = vendorLabel(cb.dataset.vendor);
    if (!on && !confirm(`确定关闭 ${label} 吗？\n\n关闭后试算不再问这一家，编辑订单和批量改厂商也选不到它；`
        + '已挂在这一家的草稿要换一家才能提交。')) {
      cb.checked = true;
      return;
    }
    cb.disabled = true;
    try {
      const d = await api('/api/ship123/vendor-switches/' + encodeURIComponent(cb.dataset.vendor),
                          { method: 'PUT', body: JSON.stringify({ enabled: on }) });
      items = d.items || [];
      render();
      await loadVendors();
      renderTable();          // 表头「批量改厂商」的下拉照 ENABLED_VENDORS 画
      updateBatchBar();
      toast(`${label} 已${on ? '打开' : '关闭'}`);
    } catch (e) {
      cb.checked = !on;
      cb.disabled = false;
      toast(e.message, 'err');
    }
  };

  api('/api/ship123/vendor-switches').then(d => {
    items = (d && d.items) || [];
    render();
  }).catch(e => {
    const list = root.querySelector('#vswList');
    if (list) list.textContent = '加载失败：' + e.message;
  });
}

// ============ 查看/编辑详情 ============
window.showOrderDetail = async (id) => {
  try {
    const order = await api(`/api/ship123/orders/${id}`);
    await loadVendors();      // v15.1.2：页面开着的时候开关可能被改过，下拉要照最新的画
    // v15.1.0：先拉这一单**自己厂商**的产品再画弹窗。原来只在「换厂商」时才拉，没拉过的厂商（ShipOS / DPD波兰）
    // 一打开就退回 ship123 的产品列表 —— 下拉里是别家的产品，这一单的产品被 <select> 静默吃掉
    const v = order.vendor || 'ship123';
    if (v !== 'ship123') await loadProducts(v);
    showOrderModal(order);
  } catch (e) { toast(e.message, 'err'); }
};

// ============ 核对本次承运商结果后回填 OMS ============
let terminalBoxReview = null, terminalBoxReviewSequence = 0;
function terminalBoxCandidates(data, box) {
  return (data.candidates || []).filter(candidate => String(candidate.providerOrderId || '') === String(box.providerOrderId || '')
    && String(candidate.attempt || '') === String(box.attempt || '') && typeof candidate.trackingNo === 'string' && candidate.trackingNo.trim()
    && !(data.boxes || []).some(other=>other.boxNo!==box.boxNo&&other.confirmed&&String(other.trackingNo || '').trim()===candidate.trackingNo.trim()));
}
function terminalCandidateViewUrl(orderId, candidate) {
  if (!candidate?.id || typeof candidate.viewUrl !== 'string') return null;
  const expected = `/api/ship123/orders/${orderId}/box-result-candidates/${encodeURIComponent(String(candidate.id))}/label`;
  return candidate.viewUrl === expected ? expected : null;
}
function terminalBoxConfirmationItems(data, selected) {
  const items = [], candidateIds = new Set(), trackingNumbers = new Set();
  for (const box of data.boxes || []) {
    const candidateId = selected.get(box.boxNo);
    if (!candidateId || box.confirmed) continue;
    const candidate = terminalBoxCandidates(data, box).find(item => String(item.id) === String(candidateId));
    if (!candidate) throw new Error('候选已变化，请刷新后重新核对。');
    const tracking = candidate.trackingNo.trim();
    if (candidateIds.has(String(candidate.id)) || trackingNumbers.has(tracking)) throw new Error('同一个末端单号不能分配给两箱，请逐箱核对。');
    candidateIds.add(String(candidate.id)); trackingNumbers.add(tracking);
    items.push({box_no:box.boxNo,candidate_id:candidate.id,ship123_order_id:box.providerOrderId,terminal_attempt:box.attempt});
  }
  return items;
}
function renderTerminalBoxConfirmation(orderId, data) {
  terminalBoxReview = {orderId,data,selected:new Map()};
  const rows = (data.boxes || []).map((box,index) => {
    const options = terminalBoxCandidates(data,box);
    return `<tr data-box-index="${index}"><td>${escapeHtml(box.customerBoxNo || '—')}</td><td class="mono">${escapeHtml(box.boxNo)}</td><td>${box.confirmed
      ? `<span class="terminal-confirmed">已确认</span><div class="mono">${escapeHtml(box.trackingNo || '—')}</div>`
      : `<select class="terminal-result-select" data-box-index="${index}" ${options.length ? '' : 'disabled'}><option value="">${options.length ? '请选择本箱末端单号' : '暂无本次可核对结果'}</option>${options.map(candidate=>`<option value="${escapeHtml(candidate.id)}">${escapeHtml(candidate.trackingNo)}</option>`).join('')}</select>`}</td><td class="terminal-candidate-label" data-box-index="${index}">${box.confirmed ? '当前有效结果已回填' : '选择单号后查看独立面单'}</td></tr>`;
  }).join('');
  $('#modalRoot').innerHTML = `<div class="modal-mask"><div class="modal terminal-review-modal" role="dialog" aria-modal="true" aria-labelledby="terminalReviewTitle"><div class="modal-head"><h3 id="terminalReviewTitle">核对分箱结果并回填 OMS</h3><button class="modal-close" onclick="closeModal()" aria-label="关闭核对窗口">×</button></div><div class="modal-body"><p>请逐箱核对客户分箱号、TMS 箱号与本次返回的末端单号。仅选择本次实际结果，不会按返回顺序自动分配。</p><p class="terminal-review-hint">没有独立单箱面单时，可先确认单号；客户将看到“生成中”，面单就绪后自动补齐。</p><button class="btn btn-ghost btn-sm" id="terminalReviewRefresh">刷新本次候选</button><div class="terminal-review-table"><table class="mini-table"><thead><tr><th>客户分箱号</th><th>原 TMS 箱号</th><th>本箱末端单号</th><th>独立单箱面单</th></tr></thead><tbody>${rows || '<tr><td colspan="4">此单暂无可回填的客户分箱记录。</td></tr>'}</tbody></table></div><label class="terminal-review-ack"><input type="checkbox" id="terminalReviewAck">我已逐箱核对所选单号及面单的对应关系。</label><div id="terminalReviewMessage" role="status"></div></div><div class="modal-foot"><button class="btn btn-primary" id="terminalReviewSubmit" disabled>确认所选箱并回填</button><button class="btn btn-ghost" onclick="closeModal()">关闭</button></div></div></div>`;
  const root = $('#modalRoot'), review = terminalBoxReview;
  const message = root.querySelector('#terminalReviewMessage'), submit = root.querySelector('#terminalReviewSubmit'), ack = root.querySelector('#terminalReviewAck');
  const update = () => {
    const selected = review.selected;
    for (const select of root.querySelectorAll('.terminal-result-select')) {
      const box = data.boxes[Number(select.dataset.boxIndex)];
      for (const option of select.options) {
        const candidate = terminalBoxCandidates(data,box).find(item=>String(item.id)===option.value);
        option.disabled = Boolean(candidate && [...selected].some(([other,id])=>other!==box.boxNo && (String(id)===String(candidate.id)
          || (data.candidates || []).find(item=>String(item.id)===String(id))?.trackingNo?.trim()===candidate.trackingNo.trim())));
      }
    }
    try {submit.disabled = review.busy || review.stale || !ack.checked || !terminalBoxConfirmationItems(data,selected).length;if(!review.stale)message.textContent='';}
    catch(error){submit.disabled=true;message.textContent=error.message;}
  };
  root.querySelectorAll('.terminal-result-select').forEach(select=>{select.onchange=()=>{
    const index=Number(select.dataset.boxIndex),box=data.boxes[index];
    if(select.value)review.selected.set(box.boxNo,select.value);else review.selected.delete(box.boxNo);
    const candidate=terminalBoxCandidates(data,box).find(item=>String(item.id)===select.value);
    const labelCell=root.querySelector(`.terminal-candidate-label[data-box-index="${index}"]`),url=terminalCandidateViewUrl(orderId,candidate);
    labelCell.innerHTML=candidate ? candidate.labelAvailable && url ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">查看本箱面单</a>` : '独立面单未就绪，可先回填单号' : '选择单号后查看独立面单';
    update();
  };});
  ack.onchange=update;
  root.querySelector('#terminalReviewRefresh').onclick=()=>window.openTerminalBoxConfirmation(orderId);
  submit.onclick=async()=>{
    if(terminalBoxReview!==review||submit.disabled)return;
    let items;try{items=terminalBoxConfirmationItems(data,review.selected);if(!ack.checked||!items.length)return;}catch(error){message.textContent=error.message;return;}
    review.busy=true;submit.disabled=true;ack.disabled=true;
    root.querySelectorAll('.terminal-result-select').forEach(select=>{select.disabled=true;});
    root.querySelector('#terminalReviewRefresh').disabled=true;
    try{
      const result=await api(`/api/ship123/orders/${orderId}/confirm-box-results`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':data.csrfToken},body:JSON.stringify({revision:data.revision,items})});
      if(terminalBoxReview!==review)return;
      toast(`已核对回填 ${result.confirmed || 0} 箱`);
      await window.openTerminalBoxConfirmation(orderId);await loadOrders();
    }catch(error){if(terminalBoxReview!==review)return;review.busy=false;review.stale=error.status===409;ack.disabled=review.stale;
      root.querySelectorAll('.terminal-result-select').forEach(select=>{select.disabled=review.stale||!terminalBoxCandidates(data,data.boxes[Number(select.dataset.boxIndex)]).length;});
      root.querySelector('#terminalReviewRefresh').disabled=false;update();message.textContent=review.stale?'订单结果已更新，请刷新本次候选后重新核对。':error.message;}
  };
  update();
}
window.openTerminalBoxConfirmation=async(orderId)=>{
  if(!Number.isInteger(orderId)||orderId<=0)return;
  const sequence=++terminalBoxReviewSequence;terminalBoxReview=null;
  $('#modalRoot').innerHTML='<div class="modal-mask"><div class="modal terminal-review-modal"><div class="modal-head"><h3>核对分箱结果并回填 OMS</h3><button class="modal-close" onclick="closeModal()">×</button></div><div class="modal-body" id="terminalReviewLoading">正在读取本次可核对结果…</div></div></div>';
  try{
    const data=await api(`/api/ship123/orders/${orderId}/box-result-candidates`);
    if(sequence!==terminalBoxReviewSequence||!$('#terminalReviewLoading'))return;
    renderTerminalBoxConfirmation(orderId,data);
  }catch(error){if(sequence!==terminalBoxReviewSequence)return;const node=$('#terminalReviewLoading');if(node)node.textContent='无法读取候选：'+error.message;}
};

// ============ 标记已打（部分打单） ============
window.markPrinted = (id) => {
  $('#modalRoot').innerHTML = `
    <div class="modal-mask" onclick="if(event.target===this)closeModal()">
      <div class="modal" style="max-width:560px;">
        <div class="modal-head">
          <h3>🏷️ 标记已打（部分打单）</h3>
          <button class="modal-close" onclick="closeModal()">&times;</button>
        </div>
        <div class="modal-body">
          <p style="font-size:12px;color:var(--text-3);margin-bottom:8px;">粘贴已打出的箱子（Ship123 / 华盈通 ShipOS 都行），每行一箱：<b>箱号 运单号</b>（空格 / 逗号 / 顿号分隔，运单号可留空）。华盈通的单会按箱从订单详情（<code>/api/orderDetail.php</code>）取面单。</p>
          <textarea id="mpInput" style="width:100%;min-height:180px;padding:10px 12px;border-radius:8px;border:1px solid var(--card-border);background:var(--bg);color:var(--text);font-size:13px;resize:vertical;font-family:var(--mono);" placeholder="XY12853007206-1 CJ202624865DE&#10;XY12853007206-2 CJ202624866DE"></textarea>
        </div>
        <div class="modal-foot">
          <button class="btn btn-primary" onclick="doMarkPrinted(${id})">标记</button>
          <button class="btn btn-ghost" onclick="closeModal()">取消</button>
        </div>
      </div>
    </div>
  `;
  setTimeout(() => { const ta = $('#mpInput'); if (ta) ta.focus(); }, 50);
};

window.doMarkPrinted = async (id) => {
  const text = ($('#mpInput')?.value || '').trim();
  if (!text) { toast('请输入箱号（和运单号）', 'err'); return; }
  const lines = text.split(/\n+/).map(l => l.trim()).filter(Boolean);
  const items = [];
  for (const line of lines) {
    const parts = line.split(/[\s,，、;；]+/).filter(Boolean);
    if (parts.length >= 1) {
      items.push({ box_no: parts[0], tracking_no: parts[1] || '' });
    }
  }
  if (!items.length) { toast('未能解析出有效箱号', 'err'); return; }
  try {
    const res = await api(`/api/ship123/orders/${id}/mark-printed`, {
      method: 'POST', body: JSON.stringify({ items }),
    });
    const labels = res.labels_saved ? `，补到 ${res.labels_saved} 份面单` : '';
    const labelErr = Array.isArray(res.label_errors) && res.label_errors.length ? `，${res.label_errors.length} 箱面单未取到` : '';
    toast(`已标记 ${res.matched} 箱已打${res.unmatched ? `，${res.unmatched} 箱未匹配` : ''}${labels}${labelErr}`);
    closeModal();
    loadOrders();
  } catch (e) { toast(e.message, 'err'); }
};

// ============ 代理商归属（v15.0.15）============
// 选项来自主数据 `agents` 表（库存页「🏷️ 代理商」维护的那一张，/api/agents 只读它）——
// 打单页一个名称都不自己存，和待支付页、账单共用同一份源数据。
let AGENT_OPTIONS = null;

async function loadAgentOptions(force) {
  if (AGENT_OPTIONS && !force) return AGENT_OPTIONS;
  const d = await api('/api/agents');
  AGENT_OPTIONS = Array.isArray(d) ? d : [];
  return AGENT_OPTIONS;
}

window.openAgentModal = async (id) => {
  const o = state.items.find(x => x.id === id);
  if (!o) { toast('这一单不在当前页，请刷新后再试', 'err'); return; }
  let agents;
  try { agents = await loadAgentOptions(true); } catch (e) { toast(e.message, 'err'); return; }

  const cur = o.agent_id || 0;
  // 下拉值：默认行（虾远）一律用 0 —— 归属的「默认档」存的就是 0，不是那一行的主键，
  // 这样含义不依赖「虾远那一行的 id 恰好是几」（后端同一个口径）。
  const opts = agents.map(a => {
    const v = a.is_default ? 0 : a.id;
    const nm = a.display_name || a.short_name || a.full_name || '';
    return `<option value="${v}" ${v === cur ? 'selected' : ''}>${escapeHtml(nm)}（${escapeHtml(a.order_prefix || '')}）${a.is_default ? ' · 默认' : ''}</option>`;
  });
  // 当前归属指向的代理商已被删掉时补一个 option —— <select> 会**静默吃掉**不存在的 value，
  // 不补的话下拉会显示成「虾远」，操作员一点保存就把归属悄悄改掉了。
  if (cur && !agents.some(a => !a.is_default && a.id === cur)) {
    opts.unshift(`<option value="${cur}" selected>（已删除的代理商 id=${cur}）</option>`);
  }

  $('#modalRoot').innerHTML = `
    <div class="modal-mask" onclick="if(event.target===this)closeModal()">
      <div class="modal" style="max-width:520px;">
        <div class="modal-head">
          <h3>🏷️ 代理商归属</h3>
          <button class="modal-close" onclick="closeModal()">&times;</button>
        </div>
        <div class="modal-body">
          <div style="font-size:13px;line-height:2;margin-bottom:10px;">
            <div>订单号：<b class="mono">${escapeHtml(o.order_no || '-')}</b></div>
            <div>当前归属：<b>${escapeHtml(o.agent_name || '虾远')}</b>
              <span style="color:var(--text-3);">（${escapeHtml(o.agent_why_label || '')}）</span></div>
          </div>
          <label style="font-size:12px;color:var(--text-2);display:block;margin-bottom:4px;">改为</label>
          <select id="agentPick" style="width:100%;padding:8px 10px;border-radius:8px;border:1px solid var(--card-border);background:var(--bg);color:var(--text);font-size:13px;">
            ${opts.join('')}
          </select>
          <div style="font-size:12px;color:var(--text-3);line-height:1.9;margin-top:10px;">
            · 保存后<b>一直有效</b>：人工指定不会被海鸥同步按群昵称刷回去；<br>
            · 改的是<b>这个订单号</b>的归属，销售门户「待支付」列表和<b>账单的「所属代理商」栏</b>同步生效；<br>
            · 选「虾远国际」也是一次人工指定（用来把误判成代理商的单改回来），不是「清空」。
          </div>
        </div>
        <div class="modal-foot">
          <button class="btn btn-primary" id="agentSaveBtn" onclick="saveOrderAgent(${id})">保存</button>
          ${o.agent_why === 'manual'
            ? `<button class="btn btn-ghost" id="agentClearBtn" onclick="clearOrderAgent(${id})"
                 title="删掉人工指定，归属回到系统自动判定（库存 → 待支付 → 单号前缀）">恢复自动判定</button>`
            : ''}
          <button class="btn btn-ghost" onclick="closeModal()">取消</button>
        </div>
      </div>
    </div>
  `;
  setTimeout(() => { const s = $('#agentPick'); if (s) s.focus(); }, 50);
};

// 「点错了」的退路：撤销人工指定，让归属回到自动判定链。
// 和「人工指定成虾远」不是一回事 —— 后者会把这一单永久钉在虾远上。
window.clearOrderAgent = async (id) => {
  const btn = $('#agentClearBtn');
  if (btn) { btn.disabled = true; btn.textContent = '处理中…'; }
  try {
    const res = await api(`/api/ship123/orders/${id}/agent`, { method: 'DELETE' });
    toast(`${res.order_no} 已恢复自动判定：${res.agent_name || '虾远'}（${res.agent_why_label || ''}）`);
    closeModal();
    loadOrders();
  } catch (e) {
    toast(e.message, 'err');
    if (btn) { btn.disabled = false; btn.textContent = '恢复自动判定'; }
  }
};

window.saveOrderAgent = async (id) => {
  const sel = $('#agentPick');
  if (!sel) return;
  const btn = $('#agentSaveBtn');
  const agentId = parseInt(sel.value, 10) || 0;
  if (btn) { btn.disabled = true; btn.textContent = '保存中…'; }
  try {
    const res = await api(`/api/ship123/orders/${id}/agent`, {
      method: 'POST', body: JSON.stringify({ agent_id: agentId }),
    });
    toast(`${res.order_no} 已归属「${res.agent_name || '虾远'}」`);
    closeModal();
    loadOrders();
  } catch (e) {
    toast(e.message, 'err');
    if (btn) { btn.disabled = false; btn.textContent = '保存'; }
  }
};

// ============ 下载面单 ============
// v15.0.27：shipos 单按箱下载 —— 先问后端要逐箱清单（每箱用它打单时回的 orderid 去取面单，
// 还没落地的后端先取一次），再把已出的 PDF **一箱一个文件**全部下载下来。
// 先 fetch 成 blob 再存：哪一箱没下成能如实报出来（直接点链接的话，一个 JSON 报错
// 也会被浏览器存成「xxx.pdf」）。
async function downloadShiposLabels(id) {
  const link = document.querySelector(`.label-link[href="javascript:downloadLabel(${id})"]`);
  const oldText = link ? link.textContent : '';
  if (link) link.textContent = '⏳ 获取面单…';
  try {
    const res = await api(`/api/ship123/orders/${id}/labels`);
    const items = (res && res.labels) || [];
    const ready = items.filter(l => l.ready);
    const pending = items.filter(l => !l.ready);
    if (!ready.length) {
      toast(items.length
        ? `面单还在生成中（共 ${items.length} 箱都还没出），请稍后再点；系统每小时也会自动补取`
        : '这一单没有可下载的面单', 'err');
      return;
    }
    let ok = 0;
    const failed = [];
    for (const l of ready) {
      try {
        const r = await fetch(l.url);
        const ct = r.headers.get('Content-Type') || '';
        if (!r.ok || !ct.includes('pdf')) { failed.push(l.box_no); continue; }
        const href = URL.createObjectURL(await r.blob());
        const a = document.createElement('a');
        a.href = href;
        a.download = l.filename || `${l.box_no}_label.pdf`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(href), 60000);
        ok++;
        // 稍微错开，避免浏览器把连续下载当成一次拦掉
        if (ready.length > 1) await new Promise(r2 => setTimeout(r2, 400));
      } catch (e) { failed.push(l.box_no); }
    }
    let msg = `已下载 ${ok} 个面单 PDF（共 ${items.length} 箱）`;
    if (pending.length) msg += `；还没出：${pending.map(l => l.box_no).join('、')}，请稍后再点`;
    if (failed.length) msg += `；下载失败：${failed.join('、')}`;
    if (ok > 1) msg += '。浏览器若询问「下载多个文件」，请点允许';
    toast(msg, (pending.length || failed.length) ? 'err' : 'ok');
    if (ok) loadOrders();
  } catch (e) {
    toast(e.message, 'err');
  } finally {
    if (link && link.isConnected) link.textContent = oldText;
  }
}

// v15.1.0：DPD 波兰面单 —— 先 fetch 成 blob 再存：后端要现取的话可能失败（DPD 回错 / 环境不对），
// 直接开链接会把 JSON 报错存成 / 显示成一页「xxx.pdf」，这里把原因如实报出来。
async function downloadDpdplLabel(id) {
  const link = document.querySelector(`.label-link[href="javascript:downloadLabel(${id})"]`);
  const oldText = link ? link.textContent : '';
  if (link) link.textContent = '⏳ 获取面单…';
  try {
    const r = await fetch(`/api/ship123/orders/${id}/label`);
    if (r.status === 401) { location.href = '/login'; return; }
    const ct = r.headers.get('Content-Type') || '';
    if (!r.ok || !ct.includes('pdf')) {
      const d = await r.json().catch(() => ({}));
      toast(d.error || `面单获取失败（HTTP ${r.status}）`, 'err');
      return;
    }
    const o = state.items.find(x => x.id === id) || {};
    const href = URL.createObjectURL(await r.blob());
    const a = document.createElement('a');
    a.href = href;
    a.download = `${o.order_no || id}_label.pdf`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(href), 60000);
  } catch (e) {
    toast(e.message, 'err');
  } finally {
    if (link && link.isConnected) link.textContent = oldText;
  }
}

window.downloadLabel = async (id) => {
  const o = state.items.find(x => x.id === id);
  // v15.3.15：人工上传的那一份就在本地、没有对方订单号 —— 逐箱取（shipos）/ 按包裹编号重取（DPD）
  // 都取不到它，直接走订单级下载口。
  if (o && (o.box_details || []).some(b => b && b.terminal_manual)) {
    const a = document.createElement('a');
    a.href = `/api/ship123/orders/${id}/label`;
    a.target = '_blank';
    a.click();
    return;
  }
  if (o && o.vendor === 'shipos') return downloadShiposLabels(id);
  if (o && o.vendor === 'dpdpl') return downloadDpdplLabel(id);
  try {
    // 直接跳转下载链接
    const a = document.createElement('a');
    a.href = `/api/ship123/orders/${id}/label`;
    a.target = '_blank';
    a.click();
  } catch (e) { toast(e.message, 'err'); }
};

// ============ DPD 波兰交接单（v15.1.0）============
// 快递员上门取件时签字的那张单（DPD 叫 protocol）。按「发件地址 × 国内/国际」分组：一张交接单只能是
// 一个取件地址、一种类型，DPD 一张最多 500 个包裹（后端自动拆成几张）。
// DEMO 实测同一批包裹在 DPD 那边可以重复交接（每次给一张新单号）—— 防重靠后端记账：交接过的包裹不再出现。
const DPD_SESSION_TYPE = { DOMESTIC: '国内（收件国 PL）', INTERNATIONAL: '国际' };

function _saveFile(url, filename) {
  const a = document.createElement('a');
  a.href = url;
  a.download = filename || '';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

function openDpdHandover() {
  let root = document.getElementById('dpdHandoverRoot');
  if (!root) { root = document.createElement('div'); root.id = 'dpdHandoverRoot'; document.body.appendChild(root); }
  root.innerHTML = `
    <div class="modal-mask" style="z-index:110;">
      <div class="modal wide" style="max-width:1000px;">
        <div class="modal-head"><h3>🚚 DPD波兰 交接单</h3>
          <button class="modal-close" data-act="close">&times;</button></div>
        <div class="modal-body" style="max-height:72vh;overflow:auto;">
          <p style="font-size:12px;color:var(--text-3);margin-bottom:10px;">
            快递员上门取件时签字的那张单。下面是<b>已出单、还没交接</b>的 DPD 包裹，按「发件地址 × 国内 / 国际」分组 ——
            一张交接单只能是一个取件地址、一种类型（一张最多 500 个包裹，超过自动拆成几张）。交接过的包裹不再出现在这里。</p>
          <div id="dhStatus" style="font-size:12px;color:var(--text-3);margin-bottom:8px;"></div>
          <div id="dhGroups"></div>
          <h4 style="font-size:13px;color:var(--text-2);margin:16px 0 8px;">最近的交接单</h4>
          <div id="dhProtocols"></div>
        </div>
        <div class="modal-foot"><button class="btn btn-ghost" data-act="close">关闭</button></div>
      </div>
    </div>`;
  // 事件挂在这一次新建的遮罩上（同发件地址弹窗的理由：#dpdHandoverRoot 一直留在页面上）
  const mask = root.firstElementChild;
  const statusEl = root.querySelector('#dhStatus');
  const groupsEl = root.querySelector('#dhGroups');
  const protEl = root.querySelector('#dhProtocols');
  const typeName = (t) => DPD_SESSION_TYPE[t] || t || '';
  const when = (s) => escapeHtml(String(s || '').slice(5, 16));

  const render = (d) => {
    const cfg = d.config || {};
    statusEl.innerHTML = `环境：<b>${cfg.env === 'prod' ? '生产' : 'DEMO（测试，交接单不会真的派快递员）'}</b>`
      + ` · ${escapeHtml(cfg.base_url || '')}`
      + (cfg.has_credentials ? '' : ' · <span style="color:var(--danger)">没配 DPD 账号</span>');
    const groups = d.groups || [];
    groupsEl.innerHTML = !groups.length
      ? '<div style="padding:16px;text-align:center;color:var(--text-3);font-size:13px;">没有待交接的 DPD 包裹</div>'
      : groups.map(g => {
        const n = g.packages.filter(p => p.selectable).length;
        return `<div class="dh-group" style="border:1px solid var(--card-border);border-radius:10px;padding:10px 12px;margin-bottom:10px;">
          <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:6px;">
            <b style="font-size:13px;">${escapeHtml(g.sender_label || ('发件地址 #' + (g.sender_id || '?')))}</b>
            <span class="meta-chip">${escapeHtml(typeName(g.session_type))}</span>
            <span style="font-size:12px;color:var(--text-3);">${g.packages.length} 个包裹</span>
            <button class="btn btn-sm btn-primary-solid" data-act="create" ${n ? '' : 'disabled'} style="margin-left:auto;">
              生成交接单（已勾 <span class="dh-cnt">${n}</span> 个）</button>
          </div>
          <table class="mini-table" style="width:100%;"><thead><tr>
            <th><input type="checkbox" data-act="all" ${n ? 'checked' : 'disabled'} title="全选 / 全不选"></th>
            <th>订单号</th><th>DPD 包裹编号</th><th>收件人 / 国家</th><th>箱数</th><th>运单号</th><th>出单时间</th></tr></thead>
          <tbody>${g.packages.map(p => `<tr>
            <td><input type="checkbox" class="dh-pk" value="${escapeHtml(p.id)}" ${p.selectable ? 'checked' : 'disabled'}></td>
            <td>${escapeHtml(p.order_no)}${p.selectable ? ''
              : ' <span style="color:var(--text-3);font-size:11px;">（订单' + escapeHtml(p.order_status ? '状态 ' + p.order_status : '已删除') + '，不交接）</span>'}</td>
            <td style="font-family:var(--mono);font-size:12px;">${escapeHtml(p.package_ref)}</td>
            <td>${escapeHtml(p.recipient_name || '')} / ${escapeHtml(p.country || '')}</td>
            <td>${escapeHtml(p.parcels)}</td>
            <td style="font-family:var(--mono);font-size:11.5px;white-space:normal;">${escapeHtml((p.waybills || []).join('、'))}</td>
            <td>${when(p.created_at)}</td></tr>`).join('')}</tbody></table>
        </div>`;
      }).join('');
    const ps = d.protocols || [];
    protEl.innerHTML = !ps.length
      ? '<div style="padding:10px;color:var(--text-3);font-size:12.5px;">还没有生成过交接单</div>'
      : `<table class="mini-table" style="width:100%;"><thead><tr>
          <th>DPD 交接单号</th><th>类型</th><th>取件地址</th><th>包裹 / 箱</th><th>环境</th><th>生成</th><th>PDF</th></tr></thead>
        <tbody>${ps.map(p => `<tr>
          <td style="font-family:var(--mono);">${escapeHtml(p.document_id || '—')}</td>
          <td>${escapeHtml(typeName(p.session_type))}</td>
          <td style="white-space:normal;">${escapeHtml(p.sender_label || '')}</td>
          <td>${escapeHtml(p.package_count)} / ${escapeHtml(p.parcel_count)}</td>
          <td>${p.env === 'prod' ? '生产' : 'DEMO'}</td>
          <td>${when(p.created_at)}${p.created_by ? ' · ' + escapeHtml(p.created_by) : ''}</td>
          <td>${p.has_pdf
            ? `<a class="label-link" href="/api/ship123/dpdpl/protocols/${escapeHtml(p.id)}/pdf">📄 下载</a>`
            : '<span style="color:var(--text-3)">不在本地</span>'}</td></tr>`).join('')}</tbody></table>`;
  };

  const load = async () => {
    statusEl.textContent = '正在读取…';
    try { render(await api('/api/ship123/dpdpl/handover')); }
    catch (e) { statusEl.textContent = '读取失败：' + e.message; }
  };

  mask.addEventListener('change', (ev) => {
    const g = ev.target.closest('.dh-group');
    if (!g) return;
    if (ev.target.dataset.act === 'all') {
      g.querySelectorAll('.dh-pk:not(:disabled)').forEach(c => { c.checked = ev.target.checked; });
    }
    const n = g.querySelectorAll('.dh-pk:checked').length;
    g.querySelector('.dh-cnt').textContent = n;
    g.querySelector('[data-act="create"]').disabled = !n;
  });
  mask.addEventListener('click', async (ev) => {
    const btn = ev.target.closest('[data-act]');
    if (!btn || !mask.contains(btn)) return;
    if (btn.dataset.act === 'close') { root.innerHTML = ''; return; }
    if (btn.dataset.act !== 'create') return;
    const g = btn.closest('.dh-group');
    const ids = Array.from(g.querySelectorAll('.dh-pk:checked')).map(c => Number(c.value));
    if (!ids.length) return;
    if (!confirm(`给这 ${ids.length} 个包裹生成 DPD 交接单？\n\n`
        + '生成以后这些包裹就算交接过了，不再出现在这里（系统这边只交接一次）。')) return;
    btn.disabled = true;
    btn.textContent = '生成中…';
    try {
      const res = await api('/api/ship123/dpdpl/handover', {
        method: 'POST', body: JSON.stringify({ package_ids: ids }),
      });
      const made = res.created || [];
      const errs = res.errors || [];
      toast(`已生成 ${made.length} 张交接单：${made.map(c => c.document_id || ('#' + c.id)).join('、')}`
        + (errs.length ? `；${errs.length} 组没生成：${errs.map(x => x.error).join('；')}` : ''),
        errs.length ? 'err' : 'ok');
      const warn = made.filter(c => c.warning).map(c => c.warning);
      if (warn.length) alert(warn.join('\n'));
      made.filter(c => c.has_pdf).forEach(c =>
        _saveFile(`/api/ship123/dpdpl/protocols/${c.id}/pdf`, `DPD_protocol_${c.document_id || c.id}.pdf`));
    } catch (e) {
      toast(e.message, 'err');
    }
    await load();
  });
  load();
}

// ============ 运费试算弹窗 ============
window.showCalculateModal = async (id) => {
  $('#modalRoot').innerHTML = `
    <div class="modal-mask" onclick="if(event.target===this)closeModal()">
      <div class="modal">
        <div class="modal-head"><h3>运费试算</h3><button class="modal-close" onclick="closeModal()">&times;</button></div>
        <div class="modal-body" id="calcBody">
          <div style="text-align:center;padding:30px;color:var(--text-3);">正在试算中...</div>
        </div>
        <div class="modal-foot">
          <button class="btn btn-ghost" onclick="closeModal()">关闭</button>
        </div>
      </div>
    </div>
  `;
  try {
    const res = await api(`/api/ship123/orders/${id}/calculate`, { method: 'POST', body: JSON.stringify({}) });
    const price = res?.data?.totalPrice || res?.totalPrice || res?.price || '—';
    const currency = res?.data?.currency || res?.currency || 'USD';
    $('#calcBody').innerHTML = `
      <div class="calc-result">
        <div style="font-size:12px;color:var(--text-2);margin-bottom:4px;">预估运费</div>
        <div class="calc-price">${price} <span class="calc-currency">${currency}</span></div>
      </div>
      <pre style="margin-top:10px;font-size:11px;color:var(--text-3);background:var(--bg-soft);padding:10px;border-radius:8px;overflow:auto;max-height:200px;">${JSON.stringify(res, null, 2)}</pre>
    `;
  } catch (e) {
    $('#calcBody').innerHTML = `<div style="color:var(--danger);padding:20px;">试算失败: ${e.message}</div>`;
  }
};

// ============ 导出 B表 ============
let _lastErrorOrderNos = []; // 缓存导入校验中的异常订单号，供 B表标红用

$('#btnExportBSheet').onclick = async () => {
  try {
    toast('正在生成 B表…');
    const res = await fetch('/api/ship123/export/b-sheet', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ error_order_nos: _lastErrorOrderNos }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || '生成失败');
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `B表_${new Date().toISOString().slice(0,10)}.xlsx`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    toast('B表下载成功');
  } catch (e) { toast(e.message, 'err'); }
};

// ============ 原始表导入（带地址校验） ============
let _lastValidRows = []; // 缓存校验通过的订单，供确认导入使用
let _lastImportErrors = []; // 缓存校验异常数据，供地址核验表导出使用

$('#btnImportRaw').onclick = () => {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.xlsx,.xls';
  input.onchange = async () => {
    const file = input.files[0];
    if (!file) return;
    showImportModal(file);
  };
  input.click();
};

function showImportModal(file) {
  $('#modalRoot').innerHTML = `
    <div class="modal-mask" onclick="if(event.target===this)closeModal()">
      <div class="modal wide" style="max-width:720px;">
        <div class="modal-head">
          <h3>📥 导入原始表 — 地址校验中</h3>
          <button class="modal-close" onclick="closeModal()">&times;</button>
        </div>
        <div class="modal-body" id="importBody">
          <div style="text-align:center;padding:40px;color:var(--text-3);">
            <div style="font-size:28px;margin-bottom:10px;">⏳</div>
            <div>正在校验地址，请稍候…<br><span style="font-size:12px;">（正在运行邮编格式校验 + GeoNames城市邮编匹配 + Google Maps地址精准定位）</span></div>
          </div>
        </div>
        <div class="modal-foot">
          <button class="btn btn-ghost" onclick="closeModal()">取消</button>
        </div>
      </div>
    </div>
  `;
  uploadAndValidate(file);
}

async function uploadAndValidate(file) {
  const formData = new FormData();
  formData.append('file', file);
  try {
    const res = await fetch('/api/ship123/import/validate', {
      method: 'POST',
      body: formData,
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '校验失败');
    renderImportResult(data);
  } catch (e) {
    $('#importBody').innerHTML = `<div style="color:var(--danger);padding:20px;">校验失败: ${e.message}</div>`;
  }
}

function renderImportResult(data) {
  _lastValidRows = data.valid_rows || [];
  _lastImportErrors = data.errors || [];
  _lastErrorOrderNos = (data.errors || []).map(e => e.order_no);
  const errors = data.errors || [];
  const summary = data.summary || {};
  const total = data.total || 0;
  const passed = data.passed || 0;
  const failed = data.failed || 0;

  let html = '';

  // 统计摘要
  html += `<div class="import-summary">
    <div class="is-item"><div class="is-num" style="color:var(--text);">${total}</div><div class="is-label">总订单</div></div>
    <div class="is-item"><div class="is-num" style="color:var(--success);">${passed}</div><div class="is-label">校验通过</div></div>
    <div class="is-item"><div class="is-num" style="color:var(--danger);">${failed}</div><div class="is-label">有问题</div></div>
    <div class="is-item"><div class="is-num" style="color:var(--text-3);">${summary.zip_fail || 0}</div><div class="is-label">邮编异常</div></div>
    <div class="is-item"><div class="is-num" style="color:var(--warn);">${summary.addr_fail || 0}</div><div class="is-label">地址不精准</div></div>
    <div class="is-item"><div class="is-num" style="color:var(--info);">${summary.geo_provider || '-'}</div><div class="is-label">定位服务</div></div>
  </div>`;

  if (errors.length > 0) {
    // 剪贴板复制条
    const clipText = errors.map(e => `${e.order_no}\t${e.country}\t${e.city}\t${e.zip}\t${e.zip_error || ''}\t${e.addr_error || ''}`).join('\n');
    const clipHeader = 'XY订单号\t国家\t城市\t邮编\t邮编错误\t地址错误\n';
    html += `
      <div class="clipboard-bar">
        <span style="font-size:13px;">⚠️ 发现 ${errors.length} 单有问题，可复制到剪贴板去修改：</span>
        <button class="btn btn-sm btn-warn" onclick="copyImportErrors(this, \`${escapeHtml(clipHeader + clipText)}\`)">📋 复制问题订单</button>
      </div>
      <div class="import-result-box">
        ${errors.map(e => `
          <div class="import-result-item ${e.zip_error && e.addr_error ? 'err' : 'warn'}">
            <div class="ir-oid">${escapeHtml(e.order_no)}</div>
            <div style="flex:1;">
              <div class="ir-reason">
                ${e.zip_error ? `<span style="color:var(--danger);font-weight:600;">[邮编] ${escapeHtml(e.zip_error)}</span>` : ''}
                ${e.zip_error && e.addr_error ? ' · ' : ''}
                ${e.addr_error ? `<span style="color:var(--warn);font-weight:600;">[地址] ${escapeHtml(e.addr_error)}</span>` : ''}
              </div>
              <div class="ir-addr">${escapeHtml(e.country)} · ${escapeHtml(e.city)} · ${escapeHtml(e.zip)} · ${escapeHtml(e.address)}</div>
            </div>
            ${/^https?:/i.test(e.map_url || '') ? `<a href="${escapeHtml(e.map_url)}" target="_blank" rel="noopener" class="label-link">🗺️ 地图</a>` : ''}
          </div>
        `).join('')}
      </div>
    `;
  } else {
    html += `<div style="text-align:center;padding:20px;color:var(--success);font-size:15px;font-weight:600;">🎉 全部通过！无异常订单</div>`;
  }

  $('#importBody').innerHTML = html;

  // 更新底部按钮
  const foot = $('.modal-foot');
  let btnHtml = '';
  if (data.valid_rows && data.valid_rows.length > 0) {
    const btnLabel = failed > 0 ? `✅ 导入全部 ${total} 单到草稿（含 ${failed} 单待修改）` : `✅ 导入全部 ${total} 单到草稿`;
    btnHtml += `<button class="btn btn-success" id="btnConfirmImport" onclick="confirmImport()">${btnLabel}</button>`;
  }
  if (errors.length > 0) {
    btnHtml += `<button class="btn btn-warn" onclick="downloadVerifyReport()">📋 下载地址核验表</button>`;
  }
  btnHtml += `<button class="btn btn-ghost" onclick="closeModal()">关闭</button>`;
  foot.innerHTML = btnHtml;
}

window.downloadBSheetFromModal = () => {
  $('#btnExportBSheet').onclick();
};

window.downloadVerifyReport = async () => {
  if (!_lastImportErrors.length) { toast('没有核验数据', 'err'); return; }
  try {
    toast('正在生成地址核验表…');
    const res = await fetch('/api/ship123/export/verify-report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ errors: _lastImportErrors }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || '生成失败');
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `地址核验_${new Date().toISOString().slice(0,10)}.xlsx`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    toast('地址核验表下载成功');
  } catch (e) { toast(e.message, 'err'); }
};

window.copyImportErrors = (btn, text) => {
  safeCopyText(text, () => {
    btn.textContent = '✅ 已复制';
    setTimeout(() => btn.textContent = '📋 复制问题订单', 2000);
  });
};

window.confirmImport = async () => {
  if (!_lastValidRows.length) {
    toast('没有可导入的订单', 'err');
    return;
  }
  const btn = $('#btnConfirmImport');
  btn.disabled = true;
  btn.textContent = '导入中…';
  try {
    const res = await api('/api/ship123/import/confirm', {
      method: 'POST',
      body: JSON.stringify({ rows: _lastValidRows }),
    });
    const updated = res.updated || 0;
    let msg = `成功导入 ${res.created} 单到草稿`;
    if (updated > 0) msg += `，覆盖更新 ${updated} 单`;
    toast(msg);
    // 撞号警告：同 order_no 但地址不同
    if (res.collision && res.collision.length) {
      const cmsg = `⚠️ 发现 ${res.collision.length} 个订单号撞号（同单号不同地址，请核实！）\n` +
        res.collision.slice(0, 10).map(c => `${c.order_no}：原 ${c.existing_city}/${c.existing_postcode} → 新 ${c.incoming_city}/${c.incoming_postcode}`).join('\n');
      toast(cmsg, 'err');
    }
    closeModal();
    loadOrders();
  } catch (e) {
    toast(e.message, 'err');
    btn.disabled = false;
    btn.textContent = '✅ 导入到草稿';
  }
};

function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  // 用 String() 兜一层：邮编/箱数这类数字字段直接 .replace 会 TypeError
  return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#039;');
}

// 把任意值安全地变成「JS 字符串字面量」再放进 HTML 属性里的内联事件处理器
// （与 pending.html 里同名助手同义：esc 只做 HTML 层，挡不住逃出 JS 字符串）
function jsLit(v) { return escapeHtml(JSON.stringify(v == null ? '' : String(v))); }

// ============ 复制订单号 ============
// 通用安全复制：兼容 HTTP 局域网（非安全上下文）下 navigator.clipboard 不可用的情况
function safeCopyText(text, onSuccess) {
  const fallback = () => {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.top = '-9999px';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch (e) {
      ok = false;
    }
    document.body.removeChild(ta);
    if (ok) {
      onSuccess();
    } else {
      toast('复制失败，请手动复制', 'err');
    }
  };

  if (navigator.clipboard && window.isSecureContext) {
    navigator.clipboard.writeText(text).then(onSuccess).catch(fallback);
  } else {
    fallback();
  }
}

window.copyOrderNo = (orderNo) => {
  safeCopyText(orderNo, () => toast(`已复制: ${orderNo}`));
};

// ============ 提交时间日期范围选择器（双月历，仅已提交视图） ============
const DR = {
  view: null,   // 左月历显示的年月（Date，当月1号）
  start: null,  // 临时开始日期 'YYYY-MM-DD'
  end: null,    // 临时结束日期 'YYYY-MM-DD'
};

function fmtDate(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}
function todayStr() { return fmtDate(new Date()); }

function dayClass(key) {
  if (!DR.start) return "";
  if (!DR.end) return key === DR.start ? " edge" : "";
  if (key === DR.start || key === DR.end) return " edge";
  if (key > DR.start && key < DR.end) return " in-range";
  return "";
}

function renderMonth(el, year, month) {
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const startWeekday = new Date(year, month, 1).getDay(); // 0=周日
  let html = "";
  for (let i = 0; i < startWeekday; i++) html += '<span class="dr-day out"></span>';
  for (let d = 1; d <= daysInMonth; d++) {
    const key = fmtDate(new Date(year, month, d));
    const extra = dayClass(key) + (key === todayStr() ? " today" : "");
    html += `<span class="dr-day${extra}" data-date="${key}">${d}</span>`;
  }
  el.innerHTML = html;
}

function renderDateRange() {
  const y = DR.view.getFullYear();
  const m = DR.view.getMonth();
  $("#drMonth1").textContent = `${y}年${m + 1}月`;
  $("#drMonth2").textContent = `${m === 11 ? y + 1 : y}年${(m + 1) % 12 + 1}月`;
  renderMonth($("#drDays1"), y, m);
  renderMonth($("#drDays2"), m === 11 ? y + 1 : y, (m + 1) % 12);
  const el = $("#drRangeText");
  if (!DR.start && !DR.end) { el.textContent = "请选择开始日期"; }
  else if (DR.start && !DR.end) { el.textContent = `已选开始：${DR.start}，请选择结束日期（再点同一天 = 当天）`; }
  else if (DR.start === DR.end) { el.textContent = `当天：${DR.start}`; }
  else { el.textContent = `${DR.start} ~ ${DR.end}`; }
}

function openDateRange() {
  DR.start = state.submitFrom || null;
  DR.end = state.submitTo || null;
  const base = DR.start ? new Date(DR.start + "T00:00:00") : new Date();
  DR.view = new Date(base.getFullYear(), base.getMonth(), 1);
  const head = $("#submitDateHead");
  const rect = head.getBoundingClientRect();
  const pop = $("#dateRangePop");
  pop.style.display = "block";
  pop.style.top = (rect.bottom + 4) + "px";
  pop.style.left = Math.min(Math.max(8, rect.left), window.innerWidth - 540) + "px";
  renderDateRange();
}

function closeDateRange() {
  $("#dateRangePop").style.display = "none";
}

function onDrDayClick(key) {
  DR._suppressClose = true;  // 内部点击（重写日历会销毁被点 cell，防止误判为点击外部）
  if (!DR.start || DR.end) {
    DR.start = key; DR.end = null;
  } else {
    if (key < DR.start) { DR.end = DR.start; DR.start = key; }
    else if (key === DR.start) { DR.end = key; } // 再点同一天 → 结束=开始（单天）
    else DR.end = key;
  }
  renderDateRange();
}

function applyDateRange() {
  state.submitFrom = DR.start || "";
  state.submitTo = DR.end || "";
  closeDateRange();
  loadOrders();
}

function clearDateRange() {
  state.submitFrom = "";
  state.submitTo = "";
  DR.start = null; DR.end = null;
  closeDateRange();
  loadOrders();
}

function updateSubmitDateLabel() {
  const el = $("#submitDateLabel");
  if (!el) return;
  const from = state.submitFrom, to = state.submitTo;
  if (!from && !to) { el.classList.add("empty"); el.innerHTML = ""; return; }
  el.classList.remove("empty");
  const txt = (from && to && from === to)
    ? from                              // 单天：只显示一个日期
    : (from || "最早") + " ~ " + (to || "最晚");
  el.innerHTML = `${escapeHtml(txt)}<span class="x" id="clearSubmitDate">×</span>`;
  const x = $("#clearSubmitDate");
  if (x) x.onclick = (e) => { e.stopPropagation(); clearDateRange(); };
}

function bindDateRange() {
  $("#drPrev").addEventListener("click", () => { DR.view = new Date(DR.view.getFullYear(), DR.view.getMonth() - 1, 1); renderDateRange(); });
  $("#drNext").addEventListener("click", () => { DR.view = new Date(DR.view.getFullYear(), DR.view.getMonth() + 1, 1); renderDateRange(); });
  $("#drDays1").addEventListener("click", (e) => { const d = e.target.closest(".dr-day"); if (d && d.dataset.date) onDrDayClick(d.dataset.date); });
  $("#drDays2").addEventListener("click", (e) => { const d = e.target.closest(".dr-day"); if (d && d.dataset.date) onDrDayClick(d.dataset.date); });
  $("#drConfirm").addEventListener("click", applyDateRange);
  $("#drClear").addEventListener("click", clearDateRange);
  // 点击弹层外部关闭
  document.addEventListener("click", (e) => {
    if (DR._suppressClose) { DR._suppressClose = false; return; }
    if ($("#dateRangePop").style.display === "block" && !e.target.closest("#dateRangePop") && !e.target.closest("#submitDateHead")) closeDateRange();
  });
}

// ============ 初始化 ============
function applyTmsHandoff() {
  const query = new URLSearchParams(location.search);
  const agentId = query.get('agent_id');
  if (agentId !== null && /^(0|[1-9]\d*)$/.test(agentId)) state.agentId = agentId;
  if (query.get('from') !== 'tms') return;
  const names = [...new Set((query.get('order_nos') || '').split(',').map(name => name.trim().toUpperCase()).filter(Boolean))];
  if (!names.length || names.length > 500) return;
  state.handoffOrderNos = names;
  state.status = ''; // 本批可能同时有草稿和待补资料的异常订单。
  state.keyword = names.join(', ');
  state.searchType = 'order';
  $('#searchInput').value = state.keyword;
  $('#searchType').value = 'order';
}

async function init() {
  initTheme();
  applyTmsHandoff();
  await initUser();
  await loadVendors();      // v15.1.0：先知道哪些厂商能选（表头「批量改厂商」的下拉照它画）
  await loadProducts();
  bindDateRange();
  await loadOrders();
  initReceiptPolling();
}

init();
})();
