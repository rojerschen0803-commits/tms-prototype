/* ============================================================
   虾远国际 · 物流订单查询系统 — 前端逻辑
   订单状态由「柜子母本状态 + 物流上网状态」动态推导
   ============================================================ */
"use strict";

/* ---------- 全局状态 ---------- */
const state = {
  containers: [],
  statusFlow: [],
  currentView: "dashboard",   // dashboard | detail | search
  currentContainer: null,
  detailFilter: "all",
  detailSourceFilter: null,   // v15.2.0：货柜详情按来源（代理商 / 来源字段）筛选，null = 全部
  dashboardFilter: "all",     // all | sea | air | rail | truck
  dashboardTypeFilter: "all", // all | 整柜 | 拼柜 | 敏 | 普
  searchResults: [],
  user: null,
  apiConfig: null,            // 缓存 /api/settings 结果
};

/* ---------- 工具函数 ---------- */
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

async function api(url, opts = {}) {
  const isFileUpload = opts.body instanceof FormData;
  const res = await fetch(url, {
    headers: (!isFileUpload && opts.body) ? { "Content-Type": "application/json" } : {},
    ...opts,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = data.error || `请求失败 (${res.status})`;
    if (err === "未登录") { window.location.href = "/login"; throw new Error(err); }
    if (res.status === 403) throw new Error(err);
    throw new Error(err);
  }
  return data;
}

async function checkLogin() {
  try {
    const r = await fetch("/api/me");
    if (!r.ok) { window.location.href = "/login"; return false; }
    const u = await r.json();
    state.user = u;
    const topUser = document.getElementById("topUser");
    if (topUser) topUser.textContent = (u.nickname || u.username) + (u.role === "admin" ? " 👑" : "");
    if (u.role !== "admin") {
      document.body.classList.add("not-admin");
    }
    return true;
  } catch (e) { window.location.href = "/login"; return false; }
}

async function handleLogout() {
  try { await api("/api/logout", { method: "POST" }); } catch (e) {}
  window.location.href = "/login";
}

/* toast 去重：相同消息 3 秒内只弹一次 */
let _toastCache = {};
function toast(msg, type = "ok") {
  const key = `${type}:${msg}`;
  const now = Date.now();
  if (_toastCache[key] && now - _toastCache[key] < 3000) return;
  _toastCache[key] = now;
  const t = document.createElement("div");
  t.className = `toast-item ${type}`;
  t.textContent = msg;
  $("#toast").appendChild(t);
  setTimeout(() => t.remove(), 2800);
}

/* 17TRACK 原生9态中文标签 + CSS样式映射 */
const STATUS_LABELS = {
  "NotFound":          { label: "查询不到",   cls: "status-notfound" },
  "InfoReceived":      { label: "等待揽收",   cls: "status-inforeceived" },
  "InTransit":         { label: "运输途中",   cls: "status-intransit" },
  "AvailableForPickup":{ label: "到达待取",   cls: "status-available" },
  "OutForDelivery":    { label: "派送途中",   cls: "status-outfordelivery" },
  "Delivered":         { label: "成功签收",   cls: "status-delivered" },
  "DeliveryFailure":   { label: "投递失败",   cls: "status-abnormal" },
  "Exception":         { label: "可能异常",   cls: "status-abnormal" },
  "Expired":           { label: "运输过久",   cls: "status-abnormal" },
  "error":             { label: "查询失败",   cls: "status-abnormal" },
};


/* 订单展示状态：柜子母本状态 + 17TRACK 物流状态推导 */
function orderDisplayStatus(container, order) {
  const t = order.tracking_status;
  // v15.2.0：返回键叫 text（所有使用方 orderRow / 搜索结果都读 sv.text；原来这里写成 label，状态标签文字是空的）
  if (t && STATUS_LABELS[t]) {
    return { key: t, text: STATUS_LABELS[t].label, cls: STATUS_LABELS[t].cls };
  }
  if (t === "error") return { key: "error", text: "查询失败", cls: "status-abnormal" };
  // 有转单号但从未查询过
  if (!t && (order.transfer_no || "").trim() && order.transfer_no.trim() !== "无转单号" && order.transfer_no.trim() !== "无") {
    return { key: "pending", text: "待查询", cls: "status-pending" };
  }
  if (container.clearance_done || container.clearance_date) {
    const arrival = warehouseEtaText(container);
    const eta = arrival ? `已放行·${arrival}交仓` : "已放行";
    return { key: "released", text: eta, cls: "status-released" };
  }
  return { key: "clearing", text: "运输中/清关中", cls: "status-transit" };
}

/* v15.2.0（OMS_demo 合入）：预计抵达海外仓日期 —— 新字段 warehouse_eta_date（YYYY-MM-DD），老的 eta_text（"8月3号"）兜底 */
function warehouseEtaText(container) {
  return container.warehouse_eta_date || container.eta_text || "";
}

/* 解析预计交仓日期：ISO 日期按北京时间判断；历史「8月1号」月日文字保持原显示逻辑 */
function etaDatePassed(etaText) {
  if (!etaText) return false;
  const value = String(etaText).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const date = new Date(value + "T00:00:00Z");
    if (Number.isNaN(date.valueOf()) || date.toISOString().slice(0, 10) !== value) return false;
    return new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10) >= value;
  }
  const m = String(etaText).match(/(\d+)月(\d+)[号日]/);
  if (!m) return false;
  const month = parseInt(m[1]), day = parseInt(m[2]);
  if (!month || !day) return false;
  const now = new Date();
  const year = now.getFullYear();
  return now >= new Date(year, month - 1, day);
}

/* 格式化清关日期：2026-08-05 → 8月5日 */
function fmtClearanceDate(dateStr) {
  if (!dateStr) return "";
  const m = String(dateStr).match(/(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return dateStr;
  return `${parseInt(m[2])}月${parseInt(m[3])}日`;
}

/* ---------- 主题 ---------- */
function initTheme() {
  const saved = localStorage.getItem("xy-theme");
  const dark = saved ? saved === "dark" : window.matchMedia("(prefers-color-scheme: dark)").matches;
  document.documentElement.setAttribute("data-theme", dark ? "dark" : "light");
  $("#themeToggle").textContent = dark ? "☀️" : "🌙";
}
$("#themeToggle") && ($("#themeToggle").onclick = () => {
  const cur = document.documentElement.getAttribute("data-theme");
  const next = cur === "dark" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", next);
  localStorage.setItem("xy-theme", next);
  $("#themeToggle").textContent = next === "dark" ? "☀️" : "🌙";
});

/* ---------- 弹窗 ---------- */
function openModal(html, { wide = false, onMount } = {}) {
  const root = $("#modalRoot");
  root.innerHTML = `
    <div class="modal-mask">
      <div class="modal ${wide ? "wide" : ""}">${html}</div>
    </div>`;
  const mask = root.querySelector(".modal-mask");
  mask.addEventListener("click", (e) => { if (e.target === mask) closeModal(); });
  root.querySelector(".modal-close")?.addEventListener("click", closeModal);
  if (onMount) onMount(root);
}
function closeModal() { $("#modalRoot").innerHTML = ""; }

/* ---------- 视图切换 ---------- */
function showView(name) {
  ["viewDashboard", "viewDetail", "viewSearch"].forEach((id) => {
    $("#" + id).hidden = id !== "view" + name[0].toUpperCase() + name.slice(1);
  });
  state.currentView = name;
  window.scrollTo({ top: 0 });
}

/* ============================================================
   视图 1：总览
   ============================================================ */
async function loadDashboard() {
  try {
    state.containers = await api("/api/containers");
    renderStats();
    renderDashboard();
    autoTrackDue();
  } catch (e) { toast(e.message, "err"); }
}

/* 到港柜子自动查询 17TRACK（节流10分钟，异步不阻塞页面） */
async function autoTrackDue() {
  try {
    const r = await api("/api/tracking/auto-due", { method: "POST" });
    if (r && r.checked > 0) {
      // 有订单轨迹更新了，刷新一次显示
      state.containers = await api("/api/containers");
      renderStats();
      renderDashboard();
    }
  } catch (e) { /* 自动查询失败静默，不影响页面 */ }
}

function renderStats() {
  const cs = state.containers;
  const allOrders = cs.reduce((s, c) => s + (c.order_count || 0), 0);
  const online = cs.reduce((s, c) => s + (c.onlineCount || 0), 0);
  const offline = cs.reduce((s, c) => s + (c.offlineCount || 0), 0);
  const failed = cs.reduce((s, c) => s + (c.failedCount || 0), 0);
  $("#statsRow").innerHTML = `
    <div class="stat-card accent-blue"><div class="stat-num">${cs.length}</div><div class="stat-label">货柜总数</div></div>
    <div class="stat-card accent-green"><div class="stat-num">${allOrders}</div><div class="stat-label">订单总数</div></div>
    <div class="stat-card accent-green"><div class="stat-num">${online}</div><div class="stat-label">已上网</div></div>
    <div class="stat-card accent-red"><div class="stat-num">${offline + failed}</div><div class="stat-label">未上网/异常</div></div>`;
}

function summarize(orders, field) {
  const set = new Set();
  orders.forEach((o) => { const v = (o[field] || "").trim(); if (v) set.add(v); });
  const arr = [...set];
  if (arr.length === 0) return "";
  if (arr.length === 1) return arr[0];
  return `${arr[0]} 等${arr.length}种`;
}

function renderDashboard() {
  const all = state.containers;
  // 第一行筛选：柜子类型/货物属性 互斥单选
  const _tf = state.dashboardTypeFilter;
  const byType = _tf === "整柜" ? all.filter(c => c.container_type === "整柜")
    : _tf === "拼柜" ? all.filter(c => c.container_type === "拼柜")
    : _tf === "敏" ? all.filter(c => c.attr === "敏")
    : _tf === "普" ? all.filter(c => c.attr === "普")
    : all;
  // 再按运输方式筛选
  const cs = state.dashboardFilter === "all"
    ? byType
    : byType.filter(c => (c.transport_type || "sea") === state.dashboardFilter);
  const view = $("#viewDashboard");
  if (!all.length) {
    view.innerHTML = `
      <div class="empty">
        <div class="empty-icon">📦</div>
        <div>还没有柜子数据<br><span style="font-size:12px">可以「导入Excel」把现有表格导进来，或「新建柜子」开始录入</span></div>
        <div class="empty-btn">
          <button class="btn btn-primary-solid" onclick="openImportModal()">📥 导入Excel</button>
          <button class="btn btn-primary" onclick="openContainerModal()">＋ 新建柜子</button>
        </div>
      </div>`;
    return;
  }
  // 柜子类型/属性筛选胶囊（最上方，互斥单选）
  const typeChips = ["all", "整柜", "拼柜", "敏", "普"].map(k => {
    const labels = { all: "全部柜子", "整柜": "📦 整柜", "拼柜": "🧩 拼柜", "敏": "⚠️ 敏感柜", "普": "📦 普货柜" };
    const counts = { all: all.length, "整柜": all.filter(c => c.container_type === "整柜").length, "拼柜": all.filter(c => c.container_type === "拼柜").length, "敏": all.filter(c => c.attr === "敏").length, "普": all.filter(c => c.attr === "普").length };
    return `<span class="filter-chip ${state.dashboardTypeFilter === k ? "active" : ""}" onclick="setDashboardTypeFilter('${k}')">${labels[k]} · ${counts[k]}</span>`;
  }).join("");
  // 运输方式筛选胶囊
  const filterChips = ["all", "sea", "air", "rail", "truck"].map(k => {
    const labels = { all: "全部", sea: "🚢 海运", air: "✈️ 空运", rail: "🚂 铁路", truck: "🚛 卡航" };
    const counts = { all: all.length, sea: all.filter(c => (c.transport_type||"sea")==="sea").length, air: all.filter(c => c.transport_type==="air").length, rail: all.filter(c => c.transport_type==="rail").length, truck: all.filter(c => c.transport_type==="truck").length };
    return `<span class="filter-chip ${state.dashboardFilter === k ? "active" : ""}" onclick="setDashboardFilter('${k}')">${labels[k]} · ${counts[k]}</span>`;
  }).join("");
  view.innerHTML = `<div class="filter-row" style="margin-bottom:6px">${typeChips}</div><div class="filter-row" style="margin-bottom:12px">${filterChips}</div><div class="container-grid">${cs.map(containerCard).join("")}</div>`;
}

function setDashboardFilter(key) {
  state.dashboardFilter = key;
  renderDashboard();
}

function setDashboardTypeFilter(key) {
  state.dashboardTypeFilter = key;
  renderDashboard();
}

function containerCard(c) {
  const total = c.order_count || 0;
  const online = c.onlineCount || 0;
  const offline = c.offlineCount || 0;
  const failed = c.failedCount || 0;
  const pct = total ? Math.round(((c.inTransitCount||0) + (c.deliveredCount||0) + (c.problemCount||0)) / total * 100) : 0;
  // 4段统计
  const deliveredCt = c.deliveredCount || 0;
  const inTransitCt = c.inTransitCount || 0;
  const notStartedCt = c.notStartedCount || 0;
  const problemCt = c.problemCount || 0;
  // 三段步骤：清关完成 → 已放行 → 已交海外仓
  const s1 = !!c.clearance_done, s2 = !!c.clearance_done, s3 = !!c.clearance_done && etaDatePassed(warehouseEtaText(c));
  const stageSegs = [s1, s2, s3].map((on) => `<div class="step-seg ${on ? "on" : ""}"></div>`);
  const stageLabels = ["清关", "放行", "已交海外仓"];
  const date = c.out_year ? `${c.out_year}年${c.out_month || "?"}月${c.out_day || "?"}日` : "出库日期未填";
  const pending = c.pendingTransfer || 0;
  const shipAlert = c.is_rolled
    ? `<span class="meta-chip" style="background:#fef2f2;color:#dc2626;border:1px solid #fca5a5;font-weight:700"><span class="dot" style="background:#dc2626"></span>🔄 已甩柜</span>`
    : (c.ship_eta && c.arrival_date && c.arrival_date > c.ship_eta)
      ? `<span class="meta-chip" style="background:#fef2f2;color:#dc2626;border:1px solid #fca5a5;font-weight:700"><span class="dot" style="background:#dc2626"></span>⚠ 延迟到港</span>`
      : "";
  const shipInfo = c.ship_etd || c.ship_eta
    ? `<span class="meta-chip" style="background:var(--bg-soft);color:var(--text-3);font-size:11px">${c.ship_etd ? `ETD ${esc(c.ship_etd)}` : ""}${c.ship_eta ? ` · ETA ${esc(c.ship_eta)}` : ""}</span>`
    : "";
  const locationInfo = c.last_location
    ? `<span class="meta-chip" style="background:var(--bg-soft);color:var(--text-3);font-size:11px">📍 ${esc(c.last_location)}</span>`
    : "";
  const attrChip = c.attr === "敏"
    ? `<span class="meta-chip" style="background:var(--warn-soft);color:var(--warn)"><span class="dot" style="background:var(--warn)"></span>敏感柜</span>`
    : c.attr === "普"
      ? `<span class="meta-chip"><span class="dot dot-blue"></span>普货柜</span>`
      : "";
  const transportLabels = { sea: "🚢 海运", air: "✈️ 空运", rail: "🚂 铁路", truck: "🚛 卡航" };
  const transportType = c.transport_type || "sea";
  const transportChip = `<span class="meta-chip" style="background:#f0f9ff;color:#0369a1;border:1px solid #bae6fd">${transportLabels[transportType] || transportType}</span>`;
  const containerTypeChip = c.container_type
    ? `<span class="meta-chip" style="background:#fdf4ff;color:#a21caf;border:1px solid #f0abfc">${c.container_type === "整柜" ? "📦 整柜" : "🧩 拼柜"}</span>`
    : "";
  const customerIdChip = c.customer_id
    ? `<span class="meta-chip" style="background:#fef2f2;color:#e05742;border:1px solid #fecaca;font-size:11px;font-weight:600">👤 ${esc(c.customer_id)}</span>`
    : "";
  // 文件包缺失红色提醒：仅「航行中」(未到港)的柜子显示；已到港/清关完成的不显示
  const _nowForSail = new Date(); _nowForSail.setHours(0, 0, 0, 0);
  const _etaD = c.ship_eta ? new Date(String(c.ship_eta).replace(/\//g, "-") + "T00:00:00") : null;
  const isSailing = !(c.clearance_done || c.clearance_date) && _etaD && _etaD > _nowForSail;
  const missingPacks = [];
  if (isSailing) {
    if (c.attr === "敏" && !c.inspection_file) missingPacks.push("缺查验文件包");
    if ((c.transport_type || "sea") !== "air" && !c.clearance_file) missingPacks.push("缺清关文件包");
  }
  const missingAlert = missingPacks.length
    ? `<span style="background:#dc2626;color:#fff;font-weight:700;font-size:11px;padding:2px 8px;border-radius:999px;white-space:nowrap">🔴 ${missingPacks.join(" · ")}</span>`
    : "";
  // 清关状态：有 ETA → 到港前「航行中」→ 到港后「清关中」→ 清关完成
  let clearanceChip;
  if (c.clearance_done || c.clearance_date) {
    const cd = fmtClearanceDate(c.clearance_date);
    clearanceChip = `<span class="meta-chip" style="background:var(--success-soft);color:var(--success)"><span class="dot" style="background:var(--success)"></span>清关完成${cd ? `·${esc(cd)}` : ""}${warehouseEtaText(c) ? `·${esc(warehouseEtaText(c))}交仓` : ""}</span>`;
  } else if (c.ship_eta) {
    const etaDate = new Date(c.ship_eta.replace(/\//g, "-") + "T00:00:00");
    const today = new Date(); today.setHours(0,0,0,0);
    clearanceChip = etaDate > today
      ? `<span class="meta-chip" style="background:#dbeafe;color:#1d4ed8"><span class="dot" style="background:#1d4ed8"></span>航行中</span>`
      : `<span class="meta-chip"><span class="dot dot-orange"></span>清关中</span>`;
  } else {
    clearanceChip = `<span class="meta-chip"><span class="dot dot-orange"></span>清关中</span>`;
  }
  return `
    <div class="container-card" onclick="openContainer(${c.id})">
      <div class="cc-top">
        <div class="cc-no">${esc(c.container_no)}</div>
        <div class="cc-date">📅 ${esc(date)}</div>
        ${missingAlert}
      </div>
      <div class="cc-meta">
        ${attrChip}
        ${containerTypeChip}
        ${customerIdChip}
        ${clearanceChip}
        ${transportChip}
        ${shipAlert}
        ${shipInfo}
        ${locationInfo}
        ${online || offline || failed ? `<span class="meta-chip"><span class="dot dot-green"></span>已签收 ${deliveredCt}${inTransitCt ? ` · 运输中 ${inTransitCt}` : ""}${notStartedCt ? ` · 待上网 ${notStartedCt}` : ""}${problemCt ? ` · 异常 ${problemCt}` : ""}</span>` : ""}
        ${pending ? `<span class="meta-chip" style="background:var(--warn-soft);color:var(--warn)"><span class="dot" style="background:var(--warn)"></span>${pending}单待补转单号</span>` : ""}
      </div>
      <div class="cc-progress-wrap">
        <div class="cc-progress-head"><span>物流进度</span><span>${pct}%</span></div>
        <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
        <div class="steps" style="margin-top:6px">
          ${stageLabels.map((lab, i) => `<div class="step-col"><span class="step-label">${lab}</span>${stageSegs[i]}</div>`).join("")}
        </div>
      </div>
      ${c.remark ? `<div class="cc-remark">💬 ${esc(c.remark)}</div>` : ""}
      <div class="cc-foot">
        <div class="cc-order-count">订单 <b>${total}</b></div>
        <button class="btn btn-ghost btn-sm" onclick="event.stopPropagation();openContainer(${c.id})">查看详情 →</button>
      </div>
    </div>`;
}

/* ============================================================
   视图 2：柜子详情
   ============================================================ */
async function openContainer(id) {
  console.log("[DEBUG] openContainer called, id=", id);
  try {
    const c = await api(`/api/containers/${id}`);
    console.log("[DEBUG] API returned, container_no=", c?.container_no, "orders=", c?.orders?.length);
    state.currentContainer = c;
    state.detailFilter = "all";
    state.detailSourceFilter = null;
    renderDetail();
    showView("detail");
    console.log("[DEBUG] renderDetail + showView done");
  } catch (e) { console.error("[DEBUG] openContainer error:", e); toast(e.message, "err"); }
}

/* ---------- 货柜详情：来源筛选 + 统一的筛选函数（v15.2.0，OMS_demo 合入） ----------
   来源 = 订单的 source_display（同行 / 代理商名，后端 orders/models.py 补的）或 source 字段。
   filterDetailOrders 是胶囊计数、列表、复制、导出共用的唯一一份筛选逻辑 ——
   原来 renderDetail / copyOrdersWithTransfer 各写一遍，而且后者引用的 isPendingTransfer 等只在 renderDetail 里定义。 */
function orderSourceInfo(order) {
  const name = String(order.source_display || "").trim();
  const agentId = Number(order.source_agent_id);
  if (name) return { key: Number.isInteger(agentId) && agentId > 0 ? `agent:${agentId}` : `oms-name:${name}`, label: name, kind: "agent" };
  const source = String(order.source || "").trim();
  return { key: `source:${source}`, label: source || "未填写来源", kind: "source" };
}

function detailSourceGroups(orders) {
  const groups = new Map();
  for (const order of orders) {
    const source = orderSourceInfo(order);
    if (!groups.has(source.key)) groups.set(source.key, { ...source, count: 0, boxes: 0 });
    const group = groups.get(source.key);
    group.count++;
    group.boxes += order.box_count || 1;
  }
  const values = [...groups.values()];
  return values.map(group => ({ ...group, label: values.some(other => other.key !== group.key && other.label === group.label)
    ? group.kind === "agent" ? `${group.label}（${group.key.startsWith("agent:") ? "代理商 " + group.key.slice(6) : "OMS来源"}）` : `其他来源：${group.label}`
    : group.label }));
}

function sourceFilteredDetailOrders(orders = state.currentContainer?.orders || []) {
  return state.detailSourceFilter === null ? orders : orders.filter(order => orderSourceInfo(order).key === state.detailSourceFilter);
}

function isPendingTransfer(order) { const value = String(order.transfer_no || "").trim(); return !value || ["无转单号", "无"].includes(value); }
function isMissingPostcode(order) { return !String(order.postcode || "").trim(); }
function isOversize(order) { return order.is_oversize === "是"; }

function filterDetailOrders(orders, key = state.detailFilter || "all") {
  if (key === "all") return orders;
  // 快递商胶囊：没填快递商的归「未分类」（与 renderDetail 统计口径一致）
  if (key.startsWith("carrier_")) return orders.filter(order => ((order.category || "").trim() || "未分类") === key.slice(8));
  if (key === "pending_transfer") return orders.filter(isPendingTransfer);
  if (key === "unprinted") return orders.filter(order => !order.print_status);
  if (key === "xypd") return orders.filter(order => order.order_no && order.order_no.toUpperCase().startsWith("XYPD"));
  if (key === "missing_postcode") return orders.filter(isMissingPostcode);
  if (key === "oversize") return orders.filter(isOversize);
  // 其余是 17TRACK 状态键：按展示状态判（与原 renderDetail 同一口径）
  const container = state.currentContainer || {};
  return orders.filter(order => orderDisplayStatus(container, order).key === key);
}

function getFilteredDetailOrders() { return filterDetailOrders(sourceFilteredDetailOrders()); }

function setDetailSourceFilter(key) {
  state.detailSourceFilter = key;
  renderDetail();
}

function renderDetail() {
  console.log("[DEBUG] renderDetail called");
  const c = state.currentContainer;
  if (!c) { console.error("[DEBUG] state.currentContainer is null!"); return; }
  const orders = c.orders || [];
  console.log("[DEBUG] orders count:", orders.length);
  const date = c.out_year ? `${c.out_year}年${c.out_month || "?"}月${c.out_day || "?"}日` : "未填";
  const ftCfg = state.apiConfig?.freightower_configured;
  const ftBtnDisabled = ftCfg ? "" : "disabled";
  const ftBtnHint = ftCfg ? "" : `<span class="hint" style="font-size:11px;color:var(--warn);margin-left:6px">未配置 Token</span>`;

  // v15.2.0：来源胶囊（全部来源 + 每个来源的单数 · 箱数）；其余胶囊的计数都在所选来源范围内算
  const sourceGroups = detailSourceGroups(orders);
  if (state.detailSourceFilter !== null && !sourceGroups.some(group => group.key === state.detailSourceFilter)) state.detailSourceFilter = null;
  const sourceOrders = sourceFilteredDetailOrders(orders);
  const sourceChips = `<span style="font-size:12px;color:var(--text-3)">来源</span><button class="chip ${state.detailSourceFilter === null ? "active" : ""}" onclick="setDetailSourceFilter(null)">全部来源<span class="chip-count">${orders.length}单 · ${orders.reduce((sum, order) => sum + (order.box_count || 1), 0)}箱</span></button>`
    + sourceGroups.map(group => `<button class="chip ${state.detailSourceFilter === group.key ? "active" : ""}" data-source-key="${esc(group.key)}" onclick="setDetailSourceFilter(this.dataset.sourceKey)">${esc(group.label)}<span class="chip-count">${group.count}单 · ${group.boxes}箱</span></button>`).join("");
  // 快递商统计（订单数 + 箱数）
  const carrierCnt = {};
  orders.forEach(o => {
    const cat = (o.category || "").trim() || "未分类";
    if (cat && cat !== "未分类" && cat !== "超大件") {
      if (!carrierCnt[cat]) carrierCnt[cat] = { count: 0, boxes: 0 };
      carrierCnt[cat].count++;
      carrierCnt[cat].boxes += (o.box_count || 1);
    }
  });
  const carrierChips = Object.entries(carrierCnt).sort((a, b) => b[1].count - a[1].count).map(([k, v]) => ({
    key: `carrier_${k}`, label: k, count: v.count, boxes: v.boxes,
  }));

  const filters = [
    { key: "all", label: "全部" },
    ...carrierChips,
    { key: "Delivered", label: "成功签收" },
    { key: "OutForDelivery", label: "派送途中" },
    { key: "AvailableForPickup", label: "到达待取" },
    { key: "InTransit", label: "运输途中" },
    { key: "InfoReceived", label: "等待揽收" },
    { key: "NotFound", label: "查询不到" },
    { key: "DeliveryFailure", label: "投递失败" },
    { key: "Exception", label: "可能异常" },
    { key: "Expired", label: "运输过久" },
    { key: "pending_transfer", label: "转单号待补充" },
    { key: "unprinted", label: "未打单" },
    { key: "xypd", label: "拼团" },
    { key: "missing_postcode", label: "邮编缺失" },
    { key: "oversize", label: "超大件" },
  ];
  const filterChips = filters.map((f) => {
    const matched = filterDetailOrders(sourceOrders, f.key);
    const n = matched.length, boxN = matched.reduce((sum, order) => sum + (order.box_count || 1), 0);
    const boxStr = boxN > 0 ? ` · ${boxN}箱` : "";
    return `<button class="chip ${state.detailFilter === f.key ? "active" : ""}" data-detail-filter="${esc(f.key)}" onclick="setDetailFilter(this.dataset.detailFilter)">${esc(f.label)}<span class="chip-count">${n}${boxStr}</span></button>`;
  }).join("");

  const shown = filterDetailOrders(sourceOrders);

  // 9种17TRACK状态分组统计
  const _IN_TRANSIT = ["InTransit","AvailableForPickup","OutForDelivery"];
  const _NOT_STARTED = ["NotFound","InfoReceived"];
  const _PROBLEM = ["DeliveryFailure","Exception","Expired"];
  const inTransit = orders.filter((o) => _IN_TRANSIT.includes(o.tracking_status)).length;
  const delivered = orders.filter((o) => o.tracking_status === "Delivered").length;
  const notStarted = orders.filter((o) => _NOT_STARTED.includes(o.tracking_status)).length;
  const problem = orders.filter((o) => _PROBLEM.includes(o.tracking_status)).length;
  const online = inTransit + delivered;
  const offline = notStarted;
  const failed = problem;
  const missingPc = orders.filter(isMissingPostcode).length;
  const oversizeCount = orders.filter(isOversize).length;

  const detailHtml = `
    <div class="view-head">
      <button class="back" onclick="loadDashboard();showView('dashboard')">← 返回总览</button>
      <h2 class="mono" style="font-family:var(--mono)">${esc(c.container_no)}</h2>
      <div class="spacer"></div>
      <button class="btn btn-primary" onclick="openExport(${c.id})">⬇ 导出Excel</button>
      <button class="btn btn-ghost" onclick="openContainerModal(${c.id})">✏️ 编辑柜子</button>
      <button class="btn btn-danger-ghost" onclick="deleteContainer(${c.id})">🗑 删除</button>
    </div>
    <div class="detail-hero">
      <div>
        <div class="dh-no">${esc(c.container_no)}</div>
        <div class="dh-date">出库日期：${esc(date)} · 共 ${orders.length} 单 · ⚖ ${orders.reduce((s,o) => s+(o.box_count||1), 0)} 箱</div>
      </div>
      <div class="dh-info">
        ${c.attr ? `<span class="meta-chip" style="background:var(--primary-soft);color:var(--primary)"><span class="dot" style="background:var(--primary)"></span>属性：${esc(c.attr)}</span>` : ""}
        ${c.container_type ? `<span class="meta-chip" style="background:#fdf4ff;color:#a21caf;border:1px solid #f0abfc">${c.container_type === "整柜" ? "📦 整柜" : "🧩 拼柜"}</span>` : ""}
        ${c.container_size ? `<span class="meta-chip" style="background:#fdf4ff;color:#a21caf;border:1px solid #f0abfc">箱型：${esc(c.container_size)}</span>` : ""}
        ${c.customer_id ? `<span class="meta-chip" style="background:#fef2f2;color:#e05742;border:1px solid #fecaca;font-weight:600">客户ID：${esc(c.customer_id)}</span>` : ""}
        ${(() => { const tl = { sea:"🚢 海运", air:"✈️ 空运", rail:"🚂 铁路", truck:"🚛 卡航" }; return `<span class="meta-chip" style="background:#f0f9ff;color:#0369a1;border:1px solid #bae6fd">${tl[c.transport_type] || tl.sea}</span>`; })()}
        ${(() => {
          if (c.clearance_done || c.clearance_date) {
            const cd = fmtClearanceDate(c.clearance_date);
            return `<span class="meta-chip" style="background:var(--success-soft);color:var(--success)"><span class="dot" style="background:var(--success)"></span>清关已完成${cd ? `·${esc(cd)}` : ""}</span>`;
          }
          if (c.ship_eta) {
            const etaDate = new Date(c.ship_eta.replace(/\//g, "-") + "T00:00:00");
            const today = new Date(); today.setHours(0,0,0,0);
            return etaDate > today
              ? `<span class="meta-chip" style="background:#dbeafe;color:#1d4ed8"><span class="dot" style="background:#1d4ed8"></span>航行中</span>`
              : `<span class="meta-chip" style="background:var(--primary-soft);color:var(--primary)"><span class="dot" style="background:var(--primary)"></span>清关中</span>`;
          }
          return `<span class="meta-chip" style="background:var(--primary-soft);color:var(--primary)"><span class="dot" style="background:var(--primary)"></span>清关中</span>`;
        })()}
        ${delivered ? `<span class="meta-chip" style="background:var(--success-soft);color:var(--success)"><span class="dot dot-green"></span>已签收 ${delivered}</span>` : ""}
        ${inTransit ? `<span class="meta-chip" style="background:#dbeafe;color:#1d4ed8"><span class="dot" style="background:#1d4ed8"></span>运输中 ${inTransit}</span>` : ""}
        ${notStarted ? `<span class="meta-chip"><span class="dot dot-orange"></span>待上网 ${notStarted}</span>` : ""}
        ${problem ? `<span class="meta-chip" style="background:var(--danger-soft);color:var(--danger)"><span class="dot dot-red"></span>异常 ${problem}</span>` : ""}
        ${c.pendingTransfer ? `<span class="meta-chip" style="background:var(--warn-soft);color:var(--warn)"><span class="dot" style="background:var(--warn)"></span>${c.pendingTransfer}单待补转单号</span>` : ""}
        ${missingPc ? `<span class="meta-chip" style="background:var(--warn-soft);color:var(--warn)"><span class="dot" style="background:var(--warn)"></span>${missingPc}单邮编缺失</span>` : ""}
        ${oversizeCount ? `<span class="meta-chip" style="background:var(--warn-soft);color:var(--warn)"><span class="dot" style="background:var(--warn)"></span>🚚${oversizeCount}单超大件</span>` : ""}
        ${c.tracking_next_check ? `<span class="meta-chip" style="background:#ecfdf5;color:#059669"><span class="dot" style="background:#059669"></span>🔄 自动追踪中 · 下次 ${esc(c.tracking_next_check.slice(0,10))}</span>` : ((c.clearance_done || c.clearance_date) && offline+online > 0 && offline > 0 ? `<span class="meta-chip" style="background:var(--bg-soft);color:var(--text-3)"><span class="dot" style="background:var(--text-3)"></span>追踪待调度</span>` : "")}
      </div>
      <div class="dh-actions">
        <button class="btn btn-primary" onclick="openOrderModal(${c.id})">＋ 新增订单</button>
        <button class="btn btn-coral" id="btn17Track" onclick="query17Track(${c.id})">📦 查询17TRACK</button>
        <button class="btn btn-primary" onclick="openContainerImportTransferModal(${c.id}, '${esc(c.container_no)}')">📥 导入转单号</button>
        <button class="btn btn-primary" onclick="batchPrintOrders()">🖨 打单</button>
        ${c.container_type === "整柜" ? `
          ${c.packing_file ? `
            <span class="meta-chip" style="background:#ecfdf5;color:#059669;border:1px solid #a7f3d0">📄 装箱单：${esc(baseName(c.packing_file))}</span>
            <button class="btn btn-primary" onclick="downloadPackingList(${c.id})">⬇ 下载装箱单</button>
            <button class="btn btn-danger-ghost" onclick="deletePackingList(${c.id})">🗑 删除</button>
          ` : `<button class="btn btn-primary" onclick="uploadPackingList(${c.id})">📥 上传装箱单</button>`}
        ` : ""}
        ${c.attr === "敏" ? packEntryHtml(c, "inspection_file", "查验文件包") : ""}
        ${(c.transport_type || "sea") !== "air" ? packEntryHtml(c, "clearance_file", "清关文件包") : ""}
      </div>
      <div class="progress-wrap" style="width:100%">
        <div class="dh-status-edit">
          <div class="eta-input">
            <label>清关完成日期：</label>
            <input type="date" id="clearanceDateInput" value="${esc(c.clearance_date || "")}" onchange="saveClearanceDate(this.value)" style="width:150px">
          </div>
          <div class="eta-input">
            <label>预计抵达海外仓日期：</label>
            <input type="date" id="etaInput" value="${esc(c.warehouse_eta_date || "")}" onchange="saveEta(this.value)" style="width:150px">
            ${c.eta_text ? `<span class="hint" style="font-size:11.5px;color:var(--text-3)">原交仓备注：${esc(c.eta_text)}</span>` : ""}
          </div>
          <span class="hint" style="font-size:11.5px;color:var(--text-3)">改柜子状态，全柜订单状态自动联动；日期按北京时间计算，关联的同行预报进度自动更新</span>
        </div>
      </div>
    </div>
    ${c.bl_no || c.ship_etd || c.ship_eta || c.last_location ? `
    <div class="ship-track-panel">
      <div class="stp-head">
        <span>🚢 航线追踪</span>
        <button class="btn btn-primary btn-sm" id="btnShipTrack" onclick="queryShipTracking(${c.id})" ${ftBtnDisabled}>🔄 查询飞驼</button>${ftBtnHint}
      </div>
      <div class="stp-body" id="shipTrackBody">
        ${c.bl_no ? `<span class="stp-field">提单号 <b>${esc(c.bl_no)}</b></span>` : ""}
        ${c.ship_etd ? `<span class="stp-field">ETD <b>${esc(c.ship_etd)}</b></span>` : ""}
        ${c.ship_eta ? `<span class="stp-field">ETA <b>${esc(c.ship_eta)}</b></span>` : ""}
        ${c.last_location ? `<span class="stp-field">📍 GPS定位 <b>${esc(c.last_location)}</b></span>` : ""}
        ${c.is_rolled ? `<span class="stp-alert stp-rolled">🔄 已甩柜</span>` : ""}
        ${c.ship_eta && c.arrival_date && c.arrival_date > c.ship_eta ? `<span class="stp-alert stp-delay">⚠ 延迟到港（预计 ${esc(c.ship_eta)}，实际 ${esc(c.arrival_date)}）</span>` : ""}
        ${(() => {
          if (!c.departure_date) return "";
          const dep = new Date(c.departure_date + "T00:00:00");
          const days = Math.floor((new Date() - dep) / 86400000);
          return days >= 10 ? `<span class="stp-alert stp-delay">📢 开船已 ${days} 天，请提前做电放！</span>` : "";
        })()}
      </div>
    </div>` : (c.bl_no ? `<div class="ship-track-panel"><div class="stp-head"><span>🚢 航线追踪</span><button class="btn btn-primary btn-sm" onclick="queryShipTracking(${c.id})" ${ftBtnDisabled}>🔄 查询飞驼</button>${ftBtnHint}</div><div class="stp-body" id="shipTrackBody"><span class="stp-hint">提单号 ${esc(c.bl_no)} — 点击查询飞驼获取船期</span></div></div>` : "")}
    ${c.transport_type === "truck" ? '<section id="truckLocationPanel" class="ship-track-panel" aria-label="车辆定位"></section>' : ""}
    <div class="filter-row" aria-label="按来源筛选订单">${sourceChips}</div>
    <div class="filter-row">${filterChips}</div>
    <div style="display:flex;justify-content:space-between;align-items:center;padding:2px 16px 8px">
      <div>
        <div style="font-size:12px;color:var(--text-3);">筛选结果：${shown.length} 单 · ${shown.reduce((s,o)=>s+(o.box_count||1), 0)} 箱</div>
        <div style="font-size:12px;color:var(--text-2);font-weight:600">⚖ 总重量：${shown.reduce((s,o)=>s+(o.total_weight||0), 0).toFixed(2)} kg · 📦 总体积：${shown.reduce((s,o)=>s+(o.total_volume||0), 0).toFixed(2)} m³</div>
      </div>
      <div style="display:flex;gap:8px;align-items:center">
        <span id="batchSelectBar" style="font-size:12px;color:var(--text-2);display:none">
          已选中 <b id="batchSelectCount">0</b> 单
          <button class="btn btn-ghost btn-sm" onclick="copySelectedOrderNos()">📋 复制订单号</button>
          <button class="btn btn-ghost btn-sm" onclick="copySelectedWithTransfer()">📋 复制订单+转单号</button>
        </span>
        <button class="btn btn-primary btn-sm" onclick="copyOrdersWithTransfer()">📋 复制全部</button>
      </div>
    </div>
    <div class="order-table-wrap">
      <table class="order-table" id="orderTable">
        <thead><tr>
          <th style="width:32px;text-align:center"><input type="checkbox" id="selectAll" onclick="toggleSelectAll(this)"></th>
          <th>订单号</th><th>箱数</th><th>总重量(kg)</th><th>总体积(m³)</th>
          <th>来源</th><th>转单公司</th><th>邮编</th><th>收货地址</th><th>订单状态</th><th>打单状态</th><th>操作</th>
        </tr></thead>
        <tbody>${shown.map((o) => orderRow(c, o)).join("") || '<tr><td colspan="12" style="text-align:center;color:var(--text-3);padding:30px">该状态下暂无订单</td></tr>'}</tbody>
      </table>
    </div>`;
  $("#viewDetail").innerHTML = detailHtml;
  renderTruckLocationPanel(c);
  scheduleDetailPoll();
}

function setDetailFilter(key) { state.detailFilter = key; renderDetail(); }

/* 卡航车辆定位，单独保存设备和实际车次信息 */
const truckLocationRequests = new Set();
const truckBeijingClock = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});

function truckBeijingTime(value, asInput = false) {
  if (!value) return "";
  const time = new Date(value);
  if (!Number.isFinite(time.getTime())) return "";
  const parts = Object.fromEntries(truckBeijingClock.formatToParts(time).map(({ type, value }) => [type, value]));
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  const minutes = `${parts.hour}:${parts.minute}`;
  return asInput ? `${date}T${minutes}` : `${date} ${minutes}:${parts.second}`;
}

function truckElapsedTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "";
  const minutes = Math.floor(seconds / 60);
  if (!minutes) return "不足 1 分钟";
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor(minutes % 1440 / 60);
  return `${days ? `${days} 天 ` : ""}${hours ? `${hours} 小时 ` : ""}${minutes % 60} 分钟`;
}

function renderTruckLocationPanel(container) {
  const panel = $("#truckLocationPanel");
  if (!panel || container.transport_type !== "truck") return;

  const location = container.truck_location;
  const bound = Boolean(location?.deviceSn);
  const ended = Boolean(location?.ended);
  const disabled = truckLocationRequests.has(container.id) ? "disabled" : "";
  const departed = truckBeijingTime(location?.departedAt);
  const reported = truckBeijingTime(location?.reportedAt);
  const checked = truckBeijingTime(location?.lastAttemptAt);
  const elapsed = truckElapsedTime(location?.elapsedSeconds);
  const coords = Number.isFinite(location?.latitude) && Number.isFinite(location?.longitude)
    ? `纬度 ${location.latitude}，经度 ${location.longitude}` : "";
  const address = location?.address || coords;
  panel.innerHTML = `
    <div class="stp-head"><span>🚛 车辆定位</span></div>
    <div class="stp-body" aria-live="polite">
      ${bound ? `
        <span class="stp-field">设备 ID <b>${esc(location.deviceSn)}</b></span>
        <span class="stp-field">实际发车（北京时间） <b>${esc(departed || "未填写")}</b></span>
        ${elapsed ? `<span class="stp-field">已行驶时间 <b>${esc(elapsed)}</b></span>` : ""}
        <span class="stp-field">最近位置 <b>${esc(address || "暂无位置")}</b></span>
        ${location.address && coords ? `<span class="stp-field">坐标 <b>${esc(coords)}</b></span>` : ""}
        ${reported ? `<span class="stp-field">上报时间（北京时间） <b>${esc(reported)}</b></span>` : ""}
        ${checked ? `<span class="stp-field">最近查询（北京时间） <b>${esc(checked)}</b></span>` : ""}
        ${ended ? '<span class="stp-hint">定位已结束，保留最后一次有效位置。</span>' : ""}
        ${location.lastError ? `<span class="stp-alert stp-delay">最近一次查询未更新位置。${esc(location.lastError)}${address ? " 已保留上次位置。" : ""}</span>` : ""}
      ` : '<span class="stp-hint">绑定设备 ID 并填写实际发车时间后，可手动查询车辆位置。</span>'}
    </div>
    <div class="stp-body" style="margin-top:8px">
      <button type="button" class="btn btn-ghost btn-sm" data-truck-edit ${disabled}>${bound ? (ended ? "修正发车时间" : "修改设备与发车时间") : "绑定设备"}</button>
      ${bound && !ended ? `
        <button type="button" class="btn btn-primary btn-sm" data-truck-refresh ${departed ? disabled : "disabled"}>查询位置</button>
        <button type="button" class="btn btn-ghost btn-sm" data-truck-end ${departed ? disabled : "disabled"}>结束定位</button>
        ${departed ? "" : '<span class="stp-hint">请先填写实际发车时间。</span>'}
      ` : ""}
      ${disabled ? '<span class="stp-hint" role="status">处理中…</span>' : ""}
    </div>`;
  panel.querySelector("[data-truck-edit]").addEventListener("click", () => openTruckLocationModal(container));
  panel.querySelector("[data-truck-refresh]")?.addEventListener("click", async () => {
    const result = await updateTruckLocation(container.id, "/refresh", { method: "POST", body: "{}" });
    if (result?.truck_location) {
      toast(result.truck_location.lastError || "车辆位置已查询", result.truck_location.lastError ? "err" : "ok");
    }
  });
  panel.querySelector("[data-truck-end]")?.addEventListener("click", async () => {
    if (!confirm("结束后将停止查询并保留最后一次有效位置。确定结束定位吗？")) return;
    const result = await updateTruckLocation(container.id, "/end", { method: "POST", body: "{}" });
    if (result) toast("车辆定位已结束");
  });
}

function openTruckLocationModal(container) {
  const location = container.truck_location;
  openModal(`
    <div class="modal-head"><h3>车辆定位</h3><button class="modal-close">×</button></div>
    <form id="truckLocationForm">
      <div class="modal-body">
        <div class="form-item full" style="margin-bottom:12px">
          <label for="truckDeviceSn">定位设备 ID</label>
          <input id="truckDeviceSn" value="${esc(location?.deviceSn || "")}" maxlength="64" required autocomplete="off" ${location?.ended ? "readonly" : ""}>
        </div>
        <div class="form-item full">
          <label for="truckDepartedAt">实际发车时间（北京时间）</label>
          <input id="truckDepartedAt" type="datetime-local" value="${esc(truckBeijingTime(location?.departedAt, true))}">
        </div>
      </div>
      <div class="modal-foot">
        <button type="button" class="btn btn-ghost" onclick="closeModal()">取消</button>
        <button type="submit" class="btn btn-primary-solid">保存</button>
      </div>
    </form>`, {
    onMount: (root) => {
      const form = root.querySelector("#truckLocationForm");
      const button = form.querySelector('button[type="submit"]');
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        const deviceSn = form.querySelector("#truckDeviceSn").value.trim();
        if (!/^[A-Za-z0-9_-]{1,64}$/.test(deviceSn)) {
          toast("设备 ID 请输入 1 至 64 个字母、数字、连字符或下划线", "err");
          return;
        }
        const departedAt = form.querySelector("#truckDepartedAt").value;
        button.disabled = true;
        try {
          const result = await updateTruckLocation(container.id, "", {
            method: "PUT", body: JSON.stringify({ deviceSn, departedAt }),
          });
          if (result) {
            if (form.isConnected) closeModal();
            toast("车辆定位设置已保存");
          }
        } finally {
          button.disabled = false;
        }
      });
    },
  });
}

async function updateTruckLocation(cid, suffix, options) {
  if (truckLocationRequests.has(cid)) return null;
  truckLocationRequests.add(cid);
  if (state.currentContainer?.id === cid) renderTruckLocationPanel(state.currentContainer);
  try {
    const result = await api(`/api/containers/${cid}/truck-location${suffix}`, options);
    if (state.currentContainer?.id === cid) state.currentContainer.truck_location = result.truck_location;
    return result;
  } catch (error) {
    toast(error.message, "err");
    return null;
  } finally {
    truckLocationRequests.delete(cid);
    if (state.currentContainer?.id === cid) renderTruckLocationPanel(state.currentContainer);
  }
}

/* 柜子母本状态保存 */
async function saveClearanceDate(dateVal) {
  try {
    await api(`/api/containers/${state.currentContainer.id}`, {
      method: "PUT", body: JSON.stringify({ clearance_date: dateVal }),
    });
    toast(dateVal ? `已记录清关完成日期：${fmtClearanceDate(dateVal)}` : "已清空清关完成日期");
    await openContainer(state.currentContainer.id);
  } catch (e) { toast(e.message, "err"); }
}

async function saveEta(val) {
  try {
    await api(`/api/containers/${state.currentContainer.id}`, {
      method: "PUT", body: JSON.stringify({ warehouse_eta_date: val.trim() }),
    });
    toast("预计抵达海外仓日期已保存");
    await openContainer(state.currentContainer.id);
  } catch (e) { toast(e.message, "err"); }
}

/* 取「文件名」末段：老数据里存的是 Windows 绝对路径（C:/Users/...\\xxx.xlsx），
   只 split('/') 会把整串反斜杠路径都显示出来。两种分隔符都要切。 */
function baseName(p) {
  return String(p == null ? '' : p).replace(/\\/g, '/').split('/').pop() || '';
}

/* ---------- 整柜装箱单：上传 / 下载 / 删除 ---------- */
async function uploadPackingList(cid) {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = ".xlsx,.xls";
  input.onchange = async () => {
    const file = input.files[0];
    if (!file) return;
    const fd = new FormData();
    fd.append("file", file);
    try {
      const r = await api(`/api/containers/${cid}/packing-list`, { method: "POST", body: fd });
      toast(`装箱单已上传：${r.filename}`);
      await openContainer(cid);
    } catch (e) { toast(e.message, "err"); }
  };
  input.click();
}

// v14.7.1：原来直接 window.open —— 服务端返回 404 时，销售看到的是**新标签页里一坨 JSON**
// （{"error":"该整柜尚未上传装箱单"}），既看不懂也不知道下一步做什么。改成先 fetch，
// 出错把服务端的中文提示用 toast 弹出来（例如「装箱单的文件在服务器上已丢失…请重新上传」）。
async function downloadPackingList(cid) {
  await downloadViaApi(`/api/containers/${cid}/packing-list`);
}

async function downloadViaApi(url) {
  try {
    const r = await fetch(url, { credentials: "same-origin" });
    if (!r.ok) {
      let msg = "下载失败（HTTP " + r.status + "）";
      try { const j = await r.json(); if (j && j.error) msg = j.error; } catch (e) { /* 非 JSON */ }
      toast(msg, "err");
      return;
    }
    const cd = r.headers.get("Content-Disposition") || "";
    const m = /filename\*?=(?:UTF-8'')?["']?([^"';]+)/i.exec(cd);
    const name = m ? decodeURIComponent(m[1]) : "download";
    const blob = await r.blob();
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  } catch (e) {
    toast("下载失败：" + (e && e.message ? e.message : e), "err");
  }
}

async function deletePackingList(cid) {
  if (!confirm("确定删除该装箱单？")) return;
  try {
    await api(`/api/containers/${cid}/packing-list`, { method: "DELETE" });
    toast("装箱单已删除");
    await openContainer(cid);
  } catch (e) { toast(e.message, "err"); }
}

/* ---------- 柜子文件包（查验 / 清关）：入口 + 上传 / 下载 / 删除 ---------- */
function packEntryHtml(c, field, label) {
  const file = c[field];
  if (file) {
    return `
      <span class="meta-chip" style="background:#ecfdf5;color:#059669;border:1px solid #a7f3d0">📁 ${label}：${esc(baseName(file))}</span>
      <button class="btn btn-primary" onclick="downloadPack(${c.id}, '${field}')">⬇ 下载</button>
      <button class="btn btn-danger-ghost" onclick="deletePack(${c.id}, '${field}')">🗑 删除</button>`;
  }
  return `<button class="btn btn-primary" onclick="uploadPack(${c.id}, '${field}')">📁 上传${label}</button>`;
}

function uploadPack(cid, field) {
  const packKey = field === "inspection_file" ? "inspection" : "clearance";
  const input = document.createElement("input");
  input.type = "file";
  input.accept = ".zip";
  input.onchange = async () => {
    const file = input.files[0];
    if (!file) return;
    const fd = new FormData();
    fd.append("file", file);
    try {
      const r = await api(`/api/containers/${cid}/pack-file/${packKey}`, { method: "POST", body: fd });
      toast(`文件包已上传：${r.filename}`);
      await openContainer(cid);
    } catch (e) { toast(e.message, "err"); }
  };
  input.click();
}

function downloadPack(cid, field) {
  const packKey = field === "inspection_file" ? "inspection" : "clearance";
  window.open(`/api/containers/${cid}/pack-file/${packKey}`, "_blank");
}

async function deletePack(cid, field) {
  const packKey = field === "inspection_file" ? "inspection" : "clearance";
  const label = field === "inspection_file" ? "查验文件包" : "清关文件包";
  if (!confirm(`确定删除该${label}？`)) return;
  try {
    await api(`/api/containers/${cid}/pack-file/${packKey}`, { method: "DELETE" });
    toast(`${label}已删除`);
    await openContainer(cid);
  } catch (e) { toast(e.message, "err"); }
}

/* 物流状态手动标记 */
async function markTracking(sel) {
  const oid = +sel.dataset.id;
  const val = sel.value;
  try {
    await api(`/api/orders/${oid}`, {
      method: "PUT", body: JSON.stringify({ tracking_status: val }),
    });
    const label = STATUS_LABELS[val] ? STATUS_LABELS[val].label : "清除标记";
    toast(val ? `已标记：${label}` : "已清除标记");
    await openContainer(state.currentContainer.id);
  } catch (e) { toast(e.message, "err"); }
}

/* 飞驼控制塔 集装箱船期查询 */
let _shipTrackingLock = false;
async function queryShipTracking(cid) {
  if (_shipTrackingLock) return;
  if (state.apiConfig && !state.apiConfig.freightower_configured) {
    toast("未配置飞驼 API Token，请先到右上角「设置」填写", "err");
    return;
  }
  _shipTrackingLock = true;
  const btn = document.querySelector("#btnShipTrack");
  if (btn) { btn.disabled = true; btn.textContent = "查询中…"; }
  try {
    const r = await api(`/api/tracking/container/${cid}`, { method: "POST" });
    const body = document.querySelector("#shipTrackBody");
    if (!body) return;
    let html = "";
    if (r.ship_etd) html += `<span class="stp-field">ETD <b>${esc(r.ship_etd)}</b></span>`;
    if (r.ship_eta) html += `<span class="stp-field">ETA <b>${esc(r.ship_eta)}</b></span>`;
    if (r.vessel) html += `<span class="stp-field">船名 <b>${esc(r.vessel)} / ${esc(r.voyage)}</b></span>`;
    if (r.delay) html += `<span class="stp-alert stp-delay">⚠ ${esc(r.delay_reason || "延迟到港")}</span>`;
    if (r.status_desc) html += `<span class="stp-field">状态 <b>${esc(r.status_desc)}</b></span>`;
    if (r.events && r.events.length) {
      html += `<div class="stp-events">`;
      r.events.slice(0, 8).forEach(e => {
        html += `<div class="stp-ev"><span class="stp-ev-time">${esc(e.time?.slice(0,16) || "")}</span><span class="stp-ev-desc">${esc(e.desc)}</span><span class="stp-ev-place">${esc(e.place)}</span></div>`;
      });
      html += `</div>`;
    }
    body.innerHTML = html || '<span class="stp-hint">暂未获取到船期数据</span>';
    toast("船期已更新");
    await openContainer(cid);  // refresh container data
  } catch (e) {
    toast(e.message, "err");
  } finally {
    _shipTrackingLock = false;
    if (btn) { btn.disabled = false; btn.textContent = "🔄 查询飞驼"; }
  }
}

/* 手动触发整柜 17TRACK 物流查询 */
async function query17Track(cid) {
  const btn = document.getElementById("btn17Track");
  if (btn) { btn.disabled = true; btn.textContent = "查询中…"; }
  try {
    const r = await api("/api/tracking/auto", {
      method: "POST",
      body: JSON.stringify({ container_id: cid }),
    });
    const st = r.stats || {};
    const parts = [];
    Object.entries(STATUS_LABELS).forEach(([k, v]) => {
      if (st[k]) parts.push(`${v.label} ${st[k]}`);
    });
    toast(`已查询 ${r.total} 单：${parts.join(" · ")}` || `已查询 ${r.total} 单`);
    await openContainer(cid);  // 刷新页面数据
  } catch (e) {
    toast(e.message, "err");
  }
  if (btn) { btn.disabled = false; btn.textContent = "📦 查询17TRACK"; }
}

/* 设置弹窗（17TRACK API Key） */
function openSettingsModal() {
  openModal(`
    <div class="modal-head"><h3>⚙️ 设置 · API 密钥</h3><button class="modal-close">×</button></div>
    <div class="modal-body">
      <div class="form-item full" style="margin-bottom:12px">
        <label>17TRACK API Key（17token）</label>
        <input id="sKey" type="password" placeholder="填写后保存即生效" autocomplete="off">
        <div class="hint" style="margin-top:6px">获取方式：注册 <b>api.17track.net</b>（新账号送 200 免费单号）</div>
      </div>
      <div class="form-item full" style="margin-bottom:12px">
        <label>飞驼控制塔 API Token</label>
        <input id="sFtToken" type="password" placeholder="Bearer Token，填写后保存即生效" autocomplete="off">
        <div class="hint" style="margin-top:6px">获取方式：登录 <b>飞驼控制塔</b> → 开发者设置 → API Token</div>
      </div>
      <div class="import-report" id="sReport"></div>
    </div>
    <div class="modal-foot">
      <button class="btn btn-ghost" onclick="closeModal()">关闭</button>
      <button class="btn btn-primary-solid" id="sSave">保存</button>
    </div>`, {
    onMount: async (root) => {
      try {
        const cfg = await api("/api/settings");
        state.apiConfig = cfg;
        const rep = root.querySelector("#sReport");
        rep.innerHTML = [
          cfg["17track_configured"] ? '✅ 17TRACK 已配置' : '⚠ 17TRACK 未配置',
          cfg["freightower_configured"] ? '✅ 飞驼控制塔 已配置' : '⚠ 飞驼控制塔 未配置',
        ].map(s => `<div class="ir-item ${s.includes("✅") ? "ir-ok" : "ir-skip"}">${s}</div>`).join("");
      } catch (e) { /* ignore */ }
      root.querySelector("#sSave").onclick = async () => {
        const key = root.querySelector("#sKey").value.trim();
        const ft = root.querySelector("#sFtToken").value.trim();
        if (!key && !ft) return toast("请至少填写一项", "err");
        try {
          const saved = await api("/api/settings", { method: "POST", body: JSON.stringify({ "17track_api_key": key, "freightower_token": ft }) });
          state.apiConfig = saved;
          toast("已保存，未填写的项目保持原值");
          root.querySelector("#sKey").value = "";
          root.querySelector("#sFtToken").value = "";
          root.querySelector("#sReport").innerHTML = [
            saved["17track_configured"] ? '✅ 17TRACK 已配置' : '⚠ 17TRACK 未配置',
            saved["freightower_configured"] ? '✅ 飞驼控制塔 已配置' : '⚠ 飞驼控制塔 未配置',
          ].map(s => `<div class="ir-item ${s.includes("✅") ? "ir-ok" : "ir-skip"}">${s}</div>`).join("");
        } catch (e) { toast(e.message, "err"); }
      };
    },
  });
}

function parseTransfers(text) {
  /* 把后端 transfer_no（JSON 数组字符串 或 旧单值）解析为字符串数组 */
  if (!text) return [];
  const t = String(text).trim();
  if (t.startsWith("[")) {
    try { const a = JSON.parse(t); if (Array.isArray(a)) return a.map(String); } catch (e) {}
  }
  return t ? [t] : [];
}

function boxPopoverHtml(transfers) {
  /* 箱数 hover 气泡：序号 + 转单号 两列 */
  if (!transfers.length) {
    return `<span class="box-popover"><div class="bp-empty">暂无转单号</div></span>`;
  }
  const rows = transfers.map((t, i) =>
    `<div class="bp-row"><span class="bp-idx">${i + 1}</span><span class="bp-no mono" title="复制" onclick="copyText('${esc(t)}')">${esc(t)}</span></div>`
  ).join("");
  return `<span class="box-popover">
    <div class="bp-title">共 ${transfers.length} 个转单号</div>
    <div class="bp-head"><span class="bp-idx">序号</span><span class="bp-no">转单号</span></div>
    ${rows}
  </span>`;
}

function trackingPopoverHtml(events) {
  /* 物流轨迹 hover 气泡：时间+描述+地点 */
  if (!events || !events.length) return "";
  const rows = events.map(e => {
    const time = (e.event_time || "").slice(5, 16) || "--";
    const cls = e.is_abnormal ? "tp-row-abnormal" : "";
    return `<div class="tp-row ${cls}"><span class="tp-time">${esc(time)}</span><span class="tp-desc">${esc(e.description || e.status)}</span><span class="tp-loc">${esc(e.location || "")}</span></div>`;
  }).join("");
  return `<span class="track-popover">
    <div class="tp-title">📦 物流轨迹 · 共 ${events.length} 个节点</div>
    <div class="tp-head"><span class="tp-time">时间</span><span class="tp-desc">描述</span><span class="tp-loc">地点</span></div>
    ${rows}
  </span>`;
}

function parseBoxValues(jsonStr) {
  /* 解析 box_weights / box_volumes JSON 数组字符串 */
  if (!jsonStr) return [];
  try { const a = JSON.parse(jsonStr); return Array.isArray(a) ? a : []; } catch (e) { return []; }
}

function weightCell(container, o) {
  const tw = o.total_weight || 0;
  const vals = parseBoxValues(o.box_weights);
  if (!tw) return "—";
  if (!vals.length || vals.length <= 1) return `${tw}`;
  const rows = vals.map((v, i) => `<div class="bp-row"><span class="bp-idx">箱${i + 1}</span><span class="bp-no">${v} kg</span></div>`).join("");
  const pop = `<span class="box-popover"><div class="bp-title">共 ${vals.length} 箱</div>${rows}</span>`;
  return `<span style="cursor:default;position:relative">${tw}${pop}</span>`;
}

function volumeCell(container, o) {
  const tv = o.total_volume || 0;
  const vals = parseBoxValues(o.box_volumes);
  if (!tv) return "—";
  if (!vals.length || vals.length <= 1) return `${tv}`;
  const rows = vals.map((v, i) => `<div class="bp-row"><span class="bp-idx">箱${i + 1}</span><span class="bp-no">${v} m³</span></div>`).join("");
  const pop = `<span class="box-popover"><div class="bp-title">共 ${vals.length} 箱</div>${rows}</span>`;
  return `<span style="cursor:default;position:relative">${tv}${pop}</span>`;
}

/* ---------- 货柜详情：打单状态（v15.0.28 照末端打单列表带上产品 / 运费 / 试算进度） ----------
   print_status 还是原来那一份判定（打单系统里的状态 / printed = 海外仓已打单 / '' = 未打单）；
   print_info 是打单系统里这张单的摘要（后端 orders/routes.py 的 _print_info），没有记录时为 null。
   ⚠️ 这一格只往**格子里面**加内容、不加列 —— style.css 里还有按位置写的
   `.order-table td:nth-child(10/11/12)` 规则管着这张表，加一列它们就整体错位。 */
const PRINT_STATUS_TAGS = {
  draft:     ["status-pending", "草稿"],
  error:     ["status-abnormal", "异常"],
  submitted: ["status-delivered", "已提交"],
  confirmed: ["status-delivered", "已确认"],
  shipped:   ["status-delivered", "已发货"],
  delivered: ["status-delivered", "已送达"],
  // v15.3.15：末端打单的面单作废 / 人工上传两个新状态也要在这一格认出来
  cancelled: ["status-abnormal", "已作废"],
  completed: ["status-released", "已完成"],
  printed:   ["status-released", "已打单"],
};
// 已出单（锁住、不再改地址）的状态：带「⬇ 面单」按钮、显示承运商和运单号。
// v15.3.15 把 completed（面单已到手，含人工上传的那一份）也算进来。
const PRINT_LOCKED = ["submitted", "confirmed", "shipped", "delivered", "completed"];

function printInfoLine(o) {
  const pi = o.print_info;
  if (!pi) return "";
  if (pi.calc === "drafting") return '<span class="print-info muted">⏳ 建草稿中…</span>';
  // 厂商-承运商：与末端打单列表同一个写法（DPD / DHL 两家都有，只写承运商有歧义）
  const vc = `${pi.vendor || "ship123"}${pi.carrier ? "-" + pi.carrier : ""}`;
  if (PRINT_LOCKED.includes(o.print_status)) {
    const first = (pi.tracking_no || "").split(/[,、;\s]+/).filter(Boolean)[0] || "";
    const full = [vc, pi.product_name, pi.tracking_no].filter(Boolean).join(" · ");
    return `<span class="print-info" title="${esc(full)}">${esc(vc)}${first ? " · " + esc(first) : ""}</span>`;
  }
  if (o.print_status === "error") return '<span class="print-info danger">点开查看异常原因</span>';
  if (pi.calc === "pending") return '<span class="print-info muted">⏳ 试算中…</span>';
  if (pi.calc === "priced") {
    const amt = `${pi.freight_currency || "$"}${Math.round(pi.freight_cost * 100) / 100}`;
    const name = pi.product_name || vc;
    return `<span class="print-info" title="${esc(vc + " · " + name + " · " + amt)}">${esc(name)} · <b>${esc(amt)}</b></span>`;
  }
  if (pi.calc === "failed") {
    return `<span class="print-info danger" title="${esc(pi.freight_error || "试算失败")}">⚠ 试算失败${pi.freight_error ? "：" + esc(pi.freight_error) : ""}</span>`;
  }
  return '<span class="print-info muted">未试算</span>';
}

function printStatusCell(o) {
  const t = PRINT_STATUS_TAGS[o.print_status];
  const tag = t
    ? `<span class="status-tag ${t[0]}"><span class="dot"></span>${t[1]}</span>`
    : (o.print_status
        ? `<span class="status-tag status-pending"><span class="dot"></span>${esc(o.print_status)}</span>`
        : '<span class="status-tag status-transit" style="background:#fef2f2;color:#dc2626;border:1px solid #fca5a5"><span class="dot"></span>未打单</span>');
  const info = printInfoLine(o);
  const canLabel = o.print_info && o.print_info.id
    && (o.print_status === "printed" || PRINT_LOCKED.includes(o.print_status));
  const labelBtn = canLabel
    ? `<a class="print-label-btn" href="/api/ship123/orders/${o.print_info.id}/label" onclick="event.stopPropagation()" title="下载面单" download>⬇ 面单</a>`
    : "";
  // 打单系统里有这张单 → 点它直接在打单面板里打开（编辑 / 试算结果 / 提交 / 面单）
  if (o.print_info && o.print_info.id) {
    return `<div class="print-cell clickable" title="在打单面板中打开" onclick="openPrintPanelFor(${o.id})">${tag}${info}${labelBtn}</div>`;
  }
  return `<div class="print-cell">${tag}${info}${labelBtn}</div>`;
}

function orderRow(container, o) {
  try {
  const sv = orderDisplayStatus(container, o);
  const transfers = parseTransfers(o.transfer_no);
  const noTransfer = transfers.length === 0;
  const boxCount = o.box_count || 1;
  const addr = o.address || "";
  const oversize = o.is_oversize === "是" ? '<span style="color:var(--warn);font-size:11px">🚚超大件</span>' : "";
  const unloadTag = o.unload_ability === 'none' ? '<span style="color:var(--danger);font-size:11px">🚛需尾板车</span>' : "";

  // 解析每个转单号的状态
  let perTransferStatus = {};
  if (o.transfer_status_json) {
    try { perTransferStatus = JSON.parse(o.transfer_status_json); } catch (e) {}
  }

  // v14.5.7：这一列从「转单号码」改成「转单公司」—— 只显示公司名（DPD / DHL / UPS…），
  // 转单号收进 title（鼠标悬停看完整号码），一眼就能看出"这一单是哪家在派"，
  // 也不再用长号码把表格撑宽。
  // v14.5.9：**不再显示任何状态徽标**（等待揽收 / 查询失败 / 派送途中 / 成功签收…）——
  // 这一列只回答"哪家公司在派"，状态在右边的「订单状态」列里照旧完整显示；
  // 公司名后面挂一串状态，既重复又容易让人误以为"这单有问题"。
  let transferCell;
  if (noTransfer) {
    // 没有转单号：公司空着，只保留原来的「⚠ 待补充」入口（点它补录转单号/车牌号）
    transferCell = `<button class="transfer-pending" title="点击补录转单号/车牌号" onclick="openOrderModal(null, ${o.id})">⚠ 待补充</button>`;
  } else {
    const company = (o.transfer_company || "").trim() || "—";
    transferCell = `<div style="display:flex;flex-direction:column;gap:2px;">
      <span class="transfer-company" style="font-size:12px;font-weight:600;" title="${esc(transfers.join(String.fromCharCode(10)))}">${esc(company)}</span>
    </div>`;
  }
  const trackingMark = noTransfer
    ? ""
    : `<select class="tracking-mark" data-id="${o.id}" onchange="markTracking(this)">
         <option value="">标记物流</option>
         ${["NotFound","InfoReceived","InTransit","AvailableForPickup","OutForDelivery","Delivered","DeliveryFailure","Exception","Expired"].map(v =>
           `<option value="${v}" ${o.tracking_status === v ? "selected" : ""}>${STATUS_LABELS[v].label}</option>`
         ).join("")}
         <option value="" ${!o.tracking_status ? "selected" : ""}>清除标记</option>
       </select>`;
  /* 物流轨迹节点显示 */
  let statusCell;
  const events = o.tracking_events;
  const hasEvents = events && events.length > 0;
  const popoverHtml = hasEvents ? trackingPopoverHtml(events) : "";

  // 每个转单号显示独立状态
  if (transfers.length > 1 && Object.keys(perTransferStatus).length > 0) {
    const perStatusRows = transfers.map(t => {
      const st = perTransferStatus[t] || "";
      const stInfo = STATUS_LABELS[st] || (st === "error" ? { label: "查询失败", cls: "status-abnormal" } : null);
      if (stInfo) {
        return `<span class="status-tag ${stInfo.cls}" style="font-size:11px;padding:2px 8px;margin:1px;"><span class="dot"></span>${esc(stInfo.label)}</span>`;
      }
      return `<span class="status-tag status-pending" style="font-size:11px;padding:2px 8px;margin:1px;"><span class="dot"></span>待查询</span>`;
    }).join("");
    statusCell = `<div style="display:flex;flex-wrap:wrap;gap:2px;align-items:center;">${perStatusRows}</div>${trackingMark ? "<br>" + trackingMark : ""}`;
  } else {
    if (hasEvents) {
      statusCell = `<span class="status-tag ${sv.cls}" tabindex="0" style="cursor:default;position:relative"><span class="dot"></span>${esc(sv.text)}${popoverHtml}</span>${trackingMark ? "<br>" + trackingMark : ""}`;
    } else {
      statusCell = `<span class="status-tag ${sv.cls}"><span class="dot"></span>${esc(sv.text)}</span>${trackingMark ? "<br>" + trackingMark : ""}`;
    }
  }
  // 打单状态（v15.0.28：徽标下面一行产品 / 运费 / 试算进度，见 printStatusCell）
  const printCell = printStatusCell(o);
  // 子箱列表（仅 XYPD 归并的箱子才显示）
  let boxNumbersHtml = "";
  let fullCopyText = o.order_no;
  const isXYPD = o.order_no && String(o.order_no).toUpperCase().startsWith("XYPD");
  if (isXYPD) {
    const boxNumbers = o.box_numbers ? (() => { try { return JSON.parse(o.box_numbers); } catch(e) { return []; } })() : [];
    if (boxNumbers.length > 0) {
      boxNumbersHtml = `<div style="font-size:11px;color:var(--text-3);margin-top:2px;line-height:1.4">${boxNumbers.map(b => `<span class="mono" style="background:var(--bg-soft);padding:1px 4px;border-radius:3px;margin-right:3px">${esc(b)}</span>`).join("")}</div>`;
      fullCopyText = `${o.order_no}==${boxNumbers.join("、")}`;
    }
  }

  return `
    <tr data-order-id="${o.id}">
      <td style="text-align:center"><input type="checkbox" class="order-checkbox" data-id="${o.id}" data-order-no="${esc(o.order_no)}" onchange="updateSelectState()"></td>
      <td class="order-no-cell mono" title="复制订单号" onclick="copyText('${esc(fullCopyText)}')">${esc(o.order_no)}${boxNumbersHtml}${oversize}${unloadTag}</td>
      <td class="box-cell">
        <span class="box-count" tabindex="0">${boxCount}${boxPopoverHtml(transfers)}</span>
      </td>
      <td class="weight-cell" tabindex="0" style="position:relative;cursor:default">${weightCell(container, o)}</td>
      <td class="volume-cell" tabindex="0" style="position:relative;cursor:default">${volumeCell(container, o)}</td>
      <td>${esc(orderSourceInfo(o).label)}</td>
      <td>${transferCell}</td>
      <td>${esc(o.postcode) || "—"}</td>
      <td class="address-cell" title="${esc(addr)}">${esc(addr ? addr.replace(/\n/g, " ") : "—")}</td>
      <td>${statusCell}</td>
      <td>${printCell}</td>
      <td class="cell-actions">
        <button class="btn btn-ghost btn-sm" onclick="openOrderModal(null, ${o.id})">编辑</button>
        <button class="btn btn-danger-ghost btn-sm" onclick="deleteOrder(${o.id})">删除</button>
      </td>
    </tr>`;
  } catch (e) {
    console.error("[orderRow error]", e, o);
    return `<tr><td colspan="12" style="color:var(--danger);padding:8px 14px">⚠ 渲染出错：${esc(o.order_no || "?")}</td></tr>`;
  }
}

/* ---------- 货柜详情：🖨 打单（v15.0.28 照末端打单的打单流程） ----------
   ① 勾选的单里还没进打单系统的（未打单）：先走原来那一步 —— 预览校验地址 → 确认写草稿
      （不合格的写成打单系统里的「异常」单），写完后台自动试算（复用库存打单接口）；
   ② 接着在「打单面板」里打：面板就是末端打单页本身（iframe，只显示这几单），编辑（含包裹明细）、
      试算结果、保存并提交、批量打单（ShipOS 逐箱选发件地址）、面单全在里面 —— 不另写一套。
   组柜出库之后后台已经给出库订单建好草稿并试算过（打单状态列能看到产品和运费），这时直接进②。 */
function panelStatusFor(list) {
  // 面板默认停在哪个页签：有草稿看草稿；全是异常看异常；其余看全部
  if (list.some(o => o.print_status === "draft")) return "draft";
  if (list.length && list.every(o => o.print_status === "error")) return "error";
  return "";
}

async function batchPrintOrders() {
  const selected = getSelectedOrders();
  if (!selected.length) { toast("请先勾选要打单的订单", "err"); return; }
  const drafting = selected.filter(o => o.print_info && o.print_info.calc === "drafting");
  const unprinted = selected.filter(o => !o.print_status && !drafting.includes(o));
  const inSystem = selected.filter(o => o.print_info && o.print_info.id);
  const overseas = selected.filter(o => o.print_status === "printed");
  if (!unprinted.length) {
    if (inSystem.length) { openPrintPanel(inSystem.map(o => o.order_no), { status: panelStatusFor(inSystem) }); return; }
    toast(drafting.length ? "所选订单正在后台建草稿，稍等片刻（打单状态列会自动刷新）"
      : (overseas.length ? "所选订单已由海外仓打单（有转单号），打单系统里没有它们的记录" : "没有可打单的订单"), "err");
    return;
  }
  const orderNos = unprinted.map(o => o.order_no);
  let preview;
  try {
    preview = await api("/api/inventory/preview-print", { method: "POST", body: JSON.stringify({ order_nos: orderNos }), timeout: 120000 });
  } catch (e) {
    toast(e.message, "err");
    return;
  }
  window._printPassed = (preview.passed || []).map(p => ({
    order_no: p.order_no,
    xy_nos: (p.xy_nos && p.xy_nos.length) ? p.xy_nos : [p.order_no],
    postcode: p.postcode || "",
    address1: p.address1 || "",
    address2: p.address2 || "",
  }));
  window._printFailed = (preview.failed || []).map(f => ({ order_no: f.order_no, error: f.error || "" }));
  // 写完草稿后一起进打单面板的单：本次要写的 + 已经在打单系统里的
  window._printPanelNos = [...orderNos, ...inSystem.map(o => o.order_no)];

  let html = `<div class="modal-head"><h3>🖨 打单预览</h3><button class="modal-close">×</button></div><div class="modal-body">`;
  html += `<div>未打单 <b>${unprinted.length}</b> 单：<b>${preview.passed_count || 0}</b> 单合格，<b>${preview.failed_count || 0}</b> 单异常</div>`;
  if (inSystem.length) html += `<div class="hint" style="margin-top:6px;font-size:12px;color:var(--text-3)">另有 ${inSystem.length} 单已在打单系统里，确认后一起进入打单面板。</div>`;
  if (drafting.length) html += `<div class="hint" style="margin-top:4px;font-size:12px;color:var(--text-3)">${drafting.length} 单正在后台建草稿，这次不重复写。</div>`;
  if (preview.passed && preview.passed.length) {
    html += `<table style="margin-top:10px;width:100%"><thead><tr><th>订单号</th><th>收货人</th><th>国家</th><th>城市</th><th>箱数</th></tr></thead><tbody>`;
    for (const p of preview.passed) {
      // 已出单的派送单：确认时后端会拒绝覆盖（防重复出单），这里先标出来
      const lockedTag = p.already_submitted ? ' <span class="warn-text">（已出单，将跳过）</span>' : "";
      html += `<tr><td class="mono">${esc(p.order_no)}${lockedTag}</td><td>${esc(p.recipient_name)}</td><td>${esc(p.country)}</td><td>${esc(p.city)}</td><td>${p.box_count}</td></tr>`;
    }
    html += `</tbody></table>`;
  }
  if (preview.already_submitted && preview.already_submitted.length) {
    html += `<div class="warn-text" style="margin-top:10px">🚫 以下 <b>${preview.already_submitted.length}</b> 单已在打单系统出单，确认时会<b>跳过不覆盖</b>：</div><table style="margin-top:5px;width:100%"><thead><tr><th>订单号</th><th>当前状态</th></tr></thead><tbody>`;
    for (const x of preview.already_submitted) {
      html += `<tr><td class="mono">${esc(x.order_no)}</td><td>${esc(x.status)}</td></tr>`;
    }
    html += `</tbody></table>`;
  }
  if (preview.failed && preview.failed.length) {
    html += `<div class="warn-text" style="margin-top:10px">⚠️ 异常订单（将导入打单系统「异常」，可在打单面板里改地址）：</div><table style="margin-top:5px;width:100%"><thead><tr><th>订单号</th><th>原因</th></tr></thead><tbody>`;
    for (const f of preview.failed) {
      html += `<tr><td class="mono">${esc(f.order_no)}</td><td>${esc(f.error)}</td></tr>`;
    }
    html += `</tbody></table>`;
  }
  if (preview.no_geo && preview.no_geo.length) {
    html += `<div class="warn-text" style="margin-top:10px">📍 以下订单地址未搜到经纬度（可在打单面板的编辑弹窗「详细地址2」手动补）：</div><div class="mono" style="font-size:12px;margin-top:4px">${preview.no_geo.map(g => esc(g.order_no)).join("、")}</div>`;
  }
  html += `</div><div style="padding:12px 16px;display:flex;gap:8px;justify-content:flex-end;border-top:1px solid var(--card-border)">
    <button class="btn btn-ghost" onclick="closeModal()">取消</button>
    <button class="btn btn-primary" id="btnConfirmContainerPrint">确认写草稿，进入打单面板</button>
  </div>`;
  openModal(html, { wide: true, onMount: () => {
    const btn = document.getElementById("btnConfirmContainerPrint");
    if (btn) {
      btn.disabled = !((preview.passed_count || 0) + (preview.failed_count || 0));
      btn.addEventListener("click", confirmContainerPrint);
    }
  }});
}

async function confirmContainerPrint() {
  if (!(window._printPassed && window._printPassed.length) && !(window._printFailed && window._printFailed.length)) {
    toast("没有可处理的订单", "err");
    return;
  }
  const btn = document.getElementById("btnConfirmContainerPrint");
  if (btn) { btn.disabled = true; btn.textContent = "⏳ 写入草稿中…"; }
  try {
    const r = await api("/api/inventory/print", {
      method: "POST",
      body: JSON.stringify({
        order_nos: [...new Set((window._printPassed || []).flatMap(o => o.xy_nos))],
        preview_passed: (window._printPassed || []).map(o => ({ order_no: o.order_no, postcode: o.postcode, address1: o.address1, address2: o.address2 })),
        failed_orders: (window._printFailed || []).map(f => ({ order_no: f.order_no, error: f.error })),
      }),
      timeout: 60000,
    });
    let msg = `已写入草稿：新建 ${r.created} 单，更新 ${r.updated} 单（后台试算中）`;
    if (r.error_created) msg += `；异常 ${r.error_created} 单已导入「异常」`;
    // 已出单被跳过的单必须说出来，否则操作员会以为这几单也重新写了
    if (r.skipped_count) msg += `；已出单跳过 ${r.skipped_count} 单`;
    if (r.failed && r.failed.length) msg += `；失败 ${r.failed.length} 单`;
    toast(msg, (r.failed && r.failed.length) ? "err" : "ok");
    closeModal();
    // 派送单在打单系统里的号可能和柜里的不一样（XYPD / WD 号），把写进去的号也带上
    const nos = [...(window._printPanelNos || []), ...(r.created_nos || []), ...(r.updated_nos || []),
                 ...(r.error_nos || []), ...(r.skipped || []).map(x => x.order_no)];
    await refreshDetailQuietly(state.currentContainer.id);
    openPrintPanel(nos, { status: (r.created || r.updated) ? "draft" : (r.error_created ? "error" : "") });
  } catch (e) {
    toast(e.message, "err");
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = "确认写草稿，进入打单面板"; }
  }
}

/* 打单面板：iframe 里就是末端打单页（embed=1 收起它自己的顶栏，order_nos 限定只看这几单）。
   不挂在 #modalRoot 里 —— 点遮罩就关的话，面板里正在编辑的弹窗会被一下子冲掉；只认「✕ 关闭」。 */
function openPrintPanel(orderNos, { status = "" } = {}) {
  const c = state.currentContainer;
  const nos = [...new Set((orderNos || []).map(n => String(n || "").trim()).filter(Boolean))];
  if (!c || !nos.length) { toast("没有可在打单面板里打开的订单", "err"); return; }
  closePrintPanel(false);
  const theme = document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
  const qs = new URLSearchParams({ embed: "1", order_nos: nos.join(","), status, theme });
  const mask = document.createElement("div");
  mask.id = "printPanelMask";
  mask.className = "print-panel-mask";
  mask.innerHTML = `
    <div class="print-panel" role="dialog" aria-label="打单面板">
      <div class="print-panel-head">
        <h3>🖨 打单 · <span class="mono">${esc(c.container_no)}</span> · ${nos.length} 单</h3>
        <span class="print-panel-hint">与「📦 末端打单」同一套：编辑（含包裹明细）、试算结果、提交、面单都在这里；关闭后货柜详情自动刷新</span>
        <span class="spacer"></span>
        <button class="btn btn-ghost btn-sm" id="printPanelReload" title="重新拉一次列表（试算中的单算完就会显示运费）">🔄 刷新</button>
        <button class="btn btn-ghost btn-sm" id="printPanelClose">✕ 关闭</button>
      </div>
      <iframe class="print-panel-frame" id="printPanelFrame" src="/ship123?${qs}"></iframe>
    </div>`;
  document.body.appendChild(mask);
  document.body.classList.add("print-panel-open");
  mask.querySelector("#printPanelClose").onclick = () => closePrintPanel(true);
  mask.querySelector("#printPanelReload").onclick = () => {
    const w = mask.querySelector("#printPanelFrame").contentWindow;
    if (w && typeof w.s123Reload === "function") w.s123Reload();
    else if (w) w.location.reload();
  };
}

function openPrintPanelFor(orderId) {
  const o = (state.currentContainer?.orders || []).find(x => x.id === orderId);
  if (!o) return;
  // 单张单：异常看「异常」页签（有报错原因那一列），草稿看草稿，其余看全部
  openPrintPanel([o.order_no], { status: o.print_status === "error" ? "error" : (o.print_status === "draft" ? "draft" : "") });
}

function closePrintPanel(refresh) {
  const mask = document.getElementById("printPanelMask");
  if (!mask) return;
  mask.remove();
  document.body.classList.remove("print-panel-open");
  if (refresh && state.currentContainer) refreshDetailQuietly(state.currentContainer.id);
}

/* 货柜详情原地刷新：保留当前筛选、勾选和滚动位置（openContainer 会把筛选重置回「全部」）。
   打单面板关闭后、以及有「建草稿中 / 试算中」的单时（每 8 秒）用它。 */
async function refreshDetailQuietly(cid) {
  if (!state.currentContainer || state.currentContainer.id !== cid) return;
  const truckLocation = state.currentContainer.truck_location;
  try {
    const fresh = await api(`/api/containers/${cid}`);
    if (!state.currentContainer || state.currentContainer.id !== cid) return;   // 等接口期间已经切走了
    if (fresh.transport_type === "truck" && state.currentContainer.truck_location !== truckLocation) {
      // 查询货柜期间，车辆定位操作已返回。保留较新的位置结果。
      fresh.truck_location = state.currentContainer.truck_location;
    }
    const checked = new Set(Array.from(document.querySelectorAll("#orderTable .order-checkbox:checked")).map(cb => cb.dataset.id));
    const y = window.scrollY;
    state.currentContainer = fresh;
    renderDetail();
    document.querySelectorAll("#orderTable .order-checkbox").forEach(cb => { if (checked.has(cb.dataset.id)) cb.checked = true; });
    updateSelectState();
    window.scrollTo({ top: y });
  } catch (e) { console.warn("刷新货柜详情失败:", e); }
}

let _detailPollTimer = null;
function scheduleDetailPoll() {
  clearTimeout(_detailPollTimer);
  const c = state.currentContainer;
  if (!c || !(c.orders || []).some(o => o.print_info && (o.print_info.calc === "pending" || o.print_info.calc === "drafting"))) return;
  const cid = c.id;
  _detailPollTimer = setTimeout(() => {
    if (state.currentView !== "detail" || !state.currentContainer || state.currentContainer.id !== cid) return;
    // 正在填清关日期 / 预计交仓、开着弹窗或打单面板时不刷（整块重画会把输入冲掉），顺延
    const ae = document.activeElement;
    const typing = ae && ae !== document.body && ae.closest && ae.closest("#viewDetail")
      && /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName) && ae.type !== "checkbox";
    if (typing || document.getElementById("printPanelMask") || $("#modalRoot").innerHTML.trim()) { scheduleDetailPoll(); return; }
    refreshDetailQuietly(cid);
  }, 8000);
}

/* ---------- 剪贴板全环境兼容工具函数 (兼容 HTTP 局域网 IP 访问) ---------- */
function copyToClipboard(text) {
  return new Promise((resolve, reject) => {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      navigator.clipboard.writeText(text).then(resolve).catch(() => {
        fallbackCopy(text) ? resolve() : reject();
      });
      return;
    }
    fallbackCopy(text) ? resolve() : reject();
  });
}

function fallbackCopy(text) {
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.top = "-9999px";
    ta.style.left = "-9999px";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch (e) {
    return false;
  }
}

function copyText(t) {
  copyToClipboard(t).then(() => toast(`已复制：${t}`)).catch(() => toast("复制失败", "err"));
}

/* 一键复制当前筛选的订单号+转单号（格式：XY123==01455189254416） */
function copyOrdersWithTransfer() {
  // 与 renderDetail 同一份筛选逻辑（来源 + 状态胶囊）
  const shown = getFilteredDetailOrders();

  if (!shown.length) {
    toast("当前筛选下没有订单", "err");
    return;
  }
  const lines = [];
  for (const o of shown) {
    const transfers = parseTransfers(o.transfer_no);
    let perTransferStatus = {};
    if (o.transfer_status_json) {
      try { perTransferStatus = JSON.parse(o.transfer_status_json); } catch (e) {}
    }
    const transferPart = transfers.length
      ? transfers.map(t => {
          const st = perTransferStatus[t] || "";
          const stLabel = STATUS_LABELS[st] ? STATUS_LABELS[st].label : (st === "error" ? "查询失败" : "");
          return stLabel ? `${esc(t)}（${esc(stLabel)}）` : esc(t);
        }).join("；")
      : "";
    lines.push(`${o.order_no}==${transferPart}`);
  }
  const text = lines.join("\n");

  openModal(`
    <div class="modal-head"><h3>📋 订单+转单号</h3><button class="modal-close">×</button></div>
    <div class="modal-body">
      <p style="font-size:12px;color:var(--text-3);margin-bottom:8px">共 ${shown.length} 条 · 格式：订单号==转单号</p>
      <textarea id="copyArea" readonly style="width:100%;height:320px;font-family:var(--mono);font-size:13px;line-height:1.6;padding:12px;border:1px solid var(--card-border);border-radius:8px;background:var(--bg-soft);resize:none">${esc(text)}</textarea>
    </div>
    <div class="modal-foot">
      <button class="btn btn-ghost" onclick="closeModal()">关闭</button>
      <button class="btn btn-primary-solid" onclick="copyFromModal()">📋 复制到剪贴板</button>
    </div>`, {
    onMount: (root) => {
      root.querySelector("#copyArea").focus();
      root.querySelector("#copyArea").select();
    }
  });
}

function copyFromModal() {
  const area = document.getElementById("copyArea");
  if (!area) return;
  copyToClipboard(area.value).then(() => {
    toast("已复制到剪贴板");
    closeModal();
  }).catch(() => toast("复制失败", "err"));
}

/* ---------- 批量勾选 ---------- */
function toggleSelectAll(master) {
  const table = document.getElementById("orderTable");
  if (!table) return;
  table.querySelectorAll(".order-checkbox").forEach(cb => { cb.checked = master.checked; });
  updateSelectState();
}

function updateSelectState() {
  const table = document.getElementById("orderTable");
  if (!table) return;
  const cbs = table.querySelectorAll(".order-checkbox");
  const checked = table.querySelectorAll(".order-checkbox:checked");
  const master = document.getElementById("selectAll");
  if (master) master.checked = cbs.length > 0 && checked.length === cbs.length;
  const bar = document.getElementById("batchSelectBar");
  const count = document.getElementById("batchSelectCount");
  if (bar && count) {
    count.textContent = checked.length;
    bar.style.display = checked.length > 0 ? "inline" : "none";
  }
}

function getSelectedOrders() {
  const table = document.getElementById("orderTable");
  if (!table) return [];
  const checkedIds = new Set(Array.from(table.querySelectorAll(".order-checkbox:checked")).map(cb => String(cb.dataset.id)));
  return getFilteredDetailOrders().filter(o => checkedIds.has(String(o.id)));
}

function copySelectedOrderNos() {
  const sel = getSelectedOrders();
  if (!sel.length) { toast("请先勾选订单", "err"); return; }
  const lines = sel.map(o => {
    let boxNumbers = [];
    if (o.box_numbers) {
      try {
        const parsed = JSON.parse(o.box_numbers);
        if (Array.isArray(parsed)) boxNumbers = parsed;
      } catch(e) {}
    }
    if (boxNumbers.length > 0) {
      return `${o.order_no}==${boxNumbers.join("、")}`;
    }
    return o.order_no;
  });
  const text = lines.join("\n");
  copyToClipboard(text).then(() => toast(`已复制 ${sel.length} 个订单号`)).catch(() => toast("复制失败", "err"));
}

function copySelectedWithTransfer() {
  const sel = getSelectedOrders();
  if (!sel.length) { toast("请先勾选订单", "err"); return; }

  // 转单号带状态格式化（sep 为分隔符）
  const fmtTransfers = (o, sep) => {
    const transfers = parseTransfers(o.transfer_no);
    let perTransferStatus = {};
    if (o.transfer_status_json) {
      try { perTransferStatus = JSON.parse(o.transfer_status_json); } catch (e) {}
    }
    return transfers.length
      ? transfers.map(t => {
          const st = perTransferStatus[t] || "";
          const stLabel = STATUS_LABELS[st] ? STATUS_LABELS[st].label : (st === "error" ? "查询失败" : "");
          return stLabel ? `${esc(t)}（${esc(stLabel)}）` : esc(t);
        }).join(sep)
      : "";
  };

  const lines = [];
  for (const o of sel) {
    const isXYPD = o.order_no && String(o.order_no).toUpperCase().startsWith("XYPD");
    let boxNumbers = [];
    if (o.box_numbers) {
      try { const p = JSON.parse(o.box_numbers); if (Array.isArray(p)) boxNumbers = p; } catch (e) {}
    }
    if (isXYPD && boxNumbers.length > 0) {
      // XYPD 订单：XYPD号==子XY号列表（顿号）=转单号列表（顿号、带状态）
      lines.push(`${o.order_no}==${boxNumbers.join("、")}=${fmtTransfers(o, "、")}`);
    } else {
      // 非 XYPD（或无子箱）：订单号==转单号（分号、带状态）
      lines.push(`${o.order_no}==${fmtTransfers(o, "；")}`);
    }
  }
  copyToClipboard(lines.join("\n")).then(() => toast(`已复制 ${sel.length} 条订单+转单号`)).catch(() => toast("复制失败", "err"));
}

/* ---------- 多项精确搜索弹窗 ---------- */
let _batchSearchType = "order_no"; // order_no | transfer_no

function showBatchSearchModal() {
  openModal(`
    <div class="modal-head"><h3>📋 多项精确搜索</h3><button class="modal-close">×</button></div>
    <div class="modal-body">
      <div class="form-item" style="margin-bottom:12px">
        <label>搜索类型</label>
        <select id="batchSearchType" onchange="_batchSearchType=this.value">
          <option value="order_no" ${_batchSearchType==="order_no"?"selected":""}>订单号</option>
          <option value="transfer_no" ${_batchSearchType==="transfer_no"?"selected":""}>转单号</option>
        </select>
      </div>
      <p style="font-size:12px;color:var(--text-3);margin-bottom:8px">输入多个号码，支持换行、逗号、空格分隔</p>
      <textarea id="batchSearchInput" style="width:100%;min-height:180px;padding:10px 12px;border-radius:8px;border:1px solid var(--card-border);background:var(--bg);color:var(--text);font-size:13px;resize:vertical;" placeholder="XY12853007114\nXY12853005050\nXY12853004991"></textarea>
    </div>
    <div class="modal-foot">
      <button class="btn btn-primary" onclick="doBatchSearch()">🔍 搜索</button>
      <button class="btn btn-ghost" onclick="closeModal()">取消</button>
    </div>
  `);
}

function doBatchSearch() {
  const text = document.getElementById("batchSearchInput")?.value.trim();
  if (!text) { toast("请输入号码", "err"); return; }
  const lines = text.split(/[\n\r，、；;\s]+/).filter(s => s.trim());
  if (!lines.length) { toast("请输入有效的号码", "err"); return; }
  closeModal();
  // 构造批量搜索关键词：type:number1,number2,...
  const q = `${_batchSearchType}:${lines.join(",")}`;
  searchInput.value = q;
  $("#searchClear").hidden = false;
  doSearch(q);
  toast(`已搜索 ${lines.length} 个${_batchSearchType==="order_no"?"订单号":"转单号"}`);
}

/* ---------- 柜子：新增 / 编辑 ---------- */
/* 箱型可选值：与后端 plugins/orders/models.py 的 CONTAINER_SIZES 一致（tests/test_containers.py 对照） */
const CONTAINER_SIZES = ["20GP", "40GP", "40HQ", "45HQ"];

function openContainerModal(id = null) {
  const c = id ? state.currentContainer : null;
  const t = new Date();
  const yearNow = t.getFullYear();
  const years = [yearNow - 1, yearNow, yearNow + 1];
  // <select> 会静默吃掉不在选项里的值：库里万一有表外的箱型，先补一个选项，免得一保存就被清空
  const curSize = c?.container_size || "";
  const sizeOpts = (curSize && !CONTAINER_SIZES.includes(curSize)) ? [...CONTAINER_SIZES, curSize] : CONTAINER_SIZES;
  openModal(`
    <div class="modal-head"><h3>${c ? "编辑柜子" : "新建柜子"}</h3><button class="modal-close">×</button></div>
    <div class="modal-body">
      <div class="form-grid">
        <div class="form-item">
          <label>柜号 *</label>
          <input id="mContainerNo" value="${esc(c?.container_no || "")}" placeholder="例如 ECMU7323620">
        </div>
        <div class="form-item"><label>箱型（选填）</label>
          <select id="mContainerSize">
            <option value="" ${!curSize ? "selected" : ""}>不填</option>
            ${sizeOpts.map((s) => `<option value="${esc(s)}" ${curSize === s ? "selected" : ""}>${esc(s)}</option>`).join("")}
          </select>
        </div>
        <div class="form-item"><label>属性（普/敏）*</label>
          <select id="mAttr">
            <option value="" ${!c?.attr ? "selected" : ""}>请选择</option>
            <option value="普" ${c?.attr === "普" ? "selected" : ""}>普（普货）</option>
            <option value="敏" ${c?.attr === "敏" ? "selected" : ""}>敏（敏感货）</option>
          </select>
        </div>
        <div class="form-item"><label>柜子类型 *</label>
          <select id="mContainerType">
            <option value="" ${!c?.container_type ? "selected" : ""}>请选择</option>
            <option value="整柜" ${c?.container_type === "整柜" ? "selected" : ""}>整柜</option>
            <option value="拼柜" ${c?.container_type === "拼柜" ? "selected" : ""}>拼柜</option>
          </select>
        </div>
        <div class="form-item"><label>客户ID（整柜必填）</label>
          <input id="mCustomerId" value="${esc(c?.customer_id || "")}" placeholder="整柜时填写客户ID号">
        </div>
        <div class="form-item"><label>运输方式</label>
          <select id="mTransport">
            <option value="sea" ${(!c || c.transport_type === "sea") ? "selected" : ""}>🚢 海运</option>
            <option value="air" ${c?.transport_type === "air" ? "selected" : ""}>✈️ 空运</option>
            <option value="rail" ${c?.transport_type === "rail" ? "selected" : ""}>🚂 铁路</option>
            <option value="truck" ${c?.transport_type === "truck" ? "selected" : ""}>🚛 卡航</option>
          </select>
        </div>
        <div class="form-item"><label>出库年份</label>
          <select id="mYear">${years.map((y) => `<option ${c?.out_year === y ? "selected" : ""}>${y}</option>`).join("")}</select>
        </div>
        <div class="form-item"><label>出库月份</label>
          <input id="mMonth" type="number" min="1" max="12" value="${c?.out_month ?? ""}" placeholder="如 4">
        </div>
        <div class="form-item full"><label>出库日期</label>
          <input id="mDay" type="number" min="1" max="31" value="${c?.out_day ?? ""}" placeholder="如 21">
        </div>
        <div class="form-item"><label>清关完成日期（母本状态）</label>
          <input id="mClearanceDate" type="date" value="${esc(c?.clearance_date || "")}">
        </div>
        <div class="form-item"><label>预计抵达海外仓日期（母本状态，北京时间）</label>
          <input id="mEta" type="date" value="${esc(c?.warehouse_eta_date || "")}">
          ${c?.eta_text ? `<small>原交仓备注：${esc(c.eta_text)}</small>` : ""}
        </div>
        <div class="form-item full"><label>提单号</label>
          <input id="mBlNo" value="${esc(c?.bl_no || "")}" placeholder="用于飞驼查询船期">
        </div>
        <div class="form-item"><label>船期 ETD（预计离港）</label>
          <input id="mShipEtd" value="${esc(c?.ship_etd || "")}" placeholder="如 2026-05-20">
        </div>
        <div class="form-item"><label>船期 ETA（预计到港）</label>
          <input id="mShipEta" value="${esc(c?.ship_eta || "")}" placeholder="如 2026-06-15">
        </div>
        <div class="form-item"><label>甩柜</label>
          <select id="mRolled">
            <option value="0" ${!c?.is_rolled ? "selected" : ""}>否</option>
            <option value="1" ${c?.is_rolled ? "selected" : ""}>是（已甩柜）</option>
          </select>
        </div>
        <div class="form-item full"><label>备注</label>
          <textarea id="mRemark" placeholder="可填船司、航线等补充信息">${esc(c?.remark || "")}</textarea>
        </div>
      </div>
      <p style="font-size:12px;color:var(--text-3);margin-top:8px">💡 清关完成和预计交仓日期是「柜子母本状态」：修改后全柜订单状态自动联动。</p>
    </div>
    <div class="modal-foot">
      <button class="btn btn-ghost" onclick="closeModal()">取消</button>
      <button class="btn btn-primary-solid" id="mSave">${c ? "保存修改" : "创建柜子"}</button>
    </div>`, {
    onMount: (root) => {
      root.querySelector("#mSave").onclick = async () => {
        const no = root.querySelector("#mContainerNo").value.trim();
        if (!no) return toast("柜号不能为空", "err");
        const attr = root.querySelector("#mAttr").value;
        const containerType = root.querySelector("#mContainerType").value;
        const customerId = root.querySelector("#mCustomerId").value.trim();
        const outYear = +root.querySelector("#mYear").value || null;
        const outMonth = +root.querySelector("#mMonth").value || null;
        const outDay = +root.querySelector("#mDay").value || null;
        // 新建柜子时必填校验（编辑不强制）
        if (!c) {
          if (!outMonth || !outDay) return toast("请填写出库月份和日期", "err");
          if (!attr) return toast("请选择属性（普/敏）", "err");
          if (!containerType) return toast("请选择柜子类型（整柜/拼柜）", "err");
          if (containerType === "整柜" && !customerId) return toast("整柜必须填写客户ID号", "err");
        }
        const body = {
          container_no: no,
          attr: attr,
          container_type: containerType,
          container_size: root.querySelector("#mContainerSize").value,
          customer_id: customerId,
          out_year: outYear,
          out_month: outMonth,
          out_day: outDay,
          clearance_date: root.querySelector("#mClearanceDate").value,
          warehouse_eta_date: root.querySelector("#mEta").value.trim(),
          bl_no: root.querySelector("#mBlNo").value.trim(),
          ship_etd: root.querySelector("#mShipEtd").value.trim(),
          ship_eta: root.querySelector("#mShipEta").value.trim(),
          is_rolled: +root.querySelector("#mRolled").value,
          transport_type: root.querySelector("#mTransport").value,
          remark: root.querySelector("#mRemark").value,
        };
        try {
          if (c) { await api(`/api/containers/${c.id}`, { method: "PUT", body: JSON.stringify(body) }); toast("已保存，全柜订单状态已联动"); }
          else { await api("/api/containers", { method: "POST", body: JSON.stringify(body) }); toast("柜子已创建"); }
          closeModal();
          await loadDashboard();
          // 从柜子详情里编辑的：详情页还停在旧数据上（箱型 / 属性等标签不变），重新拉一次
          if (c && state.currentView === "detail") await openContainer(c.id);
        } catch (e) { toast(e.message, "err"); }
      };
    },
  });
}

/* ---------- 订单：包裹明细（v15.0.28，多箱订单的编辑弹窗里显示） ----------
   列与末端打单编辑弹窗的包裹明细一致：分箱号 / 重量 / 长 / 宽 / 高 / 数量。
   有打单草稿时显示草稿里的（那是真正要提交给承运商的），否则显示组柜出库时记下的分箱。 */
function containerBoxes(o) {
  let list = [];
  try { list = JSON.parse(o.box_details_json || "[]"); } catch (e) { list = []; }
  if (!Array.isArray(list)) list = [];
  if (!list.length) {
    // 没有 box_details_json 的老数据：用逐箱重量 / 子箱号拼（没有长宽高）
    const ws = parseBoxValues(o.box_weights);
    const bn = parseBoxValues(o.box_numbers);
    for (let i = 0; i < Math.max(ws.length, bn.length); i++) list.push({ box_no: bn[i] || "", weight: ws[i] });
  }
  // 组柜出库记下的箱序是字符串序（-1、-10、-11…-2）：显示按箱号自然排序
  return list.map((b, i) => ({ b, i }))
    .sort((x, y) => String(x.b.box_no || "").localeCompare(String(y.b.box_no || ""), "en", { numeric: true }) || x.i - y.i)
    .map(x => x.b);
}

function pkgDetailTable(boxes) {
  if (!boxes || !boxes.length) return '<div class="pkg-empty">没有分箱明细</div>';
  const num = (v) => {
    if (v === null || v === undefined || v === "") return "—";
    const n = parseFloat(v);
    return isNaN(n) ? esc(v) : String(Math.round(n * 100) / 100);
  };
  const qtyOf = (b) => (b.quantity ?? b.qty ?? 1);
  const rows = boxes.map((b, i) => `<tr>
      <td class="pkg-idx">${i + 1}</td>
      <td class="mono pkg-boxno-cell" data-box-no="${esc(b.box_no || b.box_number || "")}"${boxSentToCarrier(b) ? ' data-sent="1"' : ""}>${esc(b.box_no || b.box_number || "") || "—"}</td>
      <td class="num">${num(b.weight)}</td><td class="num">${num(b.length)}</td>
      <td class="num">${num(b.width)}</td><td class="num">${num(b.height)}</td>
      <td class="num">${num(qtyOf(b))}</td>
    </tr>`).join("");
  const tw = boxes.reduce((s, b) => s + (parseFloat(b.weight) || 0), 0);
  const tq = boxes.reduce((s, b) => s + (parseFloat(qtyOf(b)) || 0), 0);
  return `<table class="pkg-detail">
    <thead><tr><th>#</th><th>分箱号</th><th class="num">重量(kg)</th><th class="num">长(cm)</th><th class="num">宽(cm)</th><th class="num">高(cm)</th><th class="num">数量</th></tr></thead>
    <tbody>${rows}</tbody>
    <tfoot><tr><td></td><td>合计 ${boxes.length} 箱</td><td class="num">${Math.round(tw * 100) / 100}</td><td></td><td></td><td></td><td class="num">${tq}</td></tr></tfoot>
  </table>`;
}

// v15.3.6 分箱号同源：编辑弹窗里包裹明细的分箱号那一格换成输入框 —— 改了保存时，库存管理 / 末端打单草稿 /
// 本订单里的同一箱一起改（后端 core/box_rename，同一个写事务）。表格仍由 pkgDetailTable 出（只读的那一份不变），
// 这里只把 td.pkg-boxno-cell 换掉。老数据的子箱号只存序号（1 / 2 …，代表「单号-序号」）：输入框里给完整的号。
// 已在末端打单出过面单的箱（承运商认的是这个号）只读。
function boxSentToCarrier(b) {
  return !!(b && (b.printed || b.tracking_no || b.label_path || b.label_pdf || b.shipos_orderid || b.ship123_order_id));
}
function armBoxNoInputs(wrap, orderNo) {
  if (!wrap) return;
  wrap.querySelectorAll("td.pkg-boxno-cell").forEach((td) => {
    let no = td.dataset.boxNo || "";
    if (/^\d+$/.test(no) && orderNo) no = `${orderNo}-${no}`;
    if (!no) return;   // 没有分箱号的箱：没有「原号」可改，留着「—」
    const sent = td.dataset.sent === "1";
    td.innerHTML = `<input class="pkg-boxno" data-orig="${esc(no)}" value="${esc(no)}"`
      + (sent ? ' readonly title="这一箱已在末端打单出过面单，分箱号不能再改"' : ' title="改了保存后，库存管理与末端打单里的这一箱一起改"')
      + ">";
  });
}
function boxNoRenames(root) {
  return Array.from(root.querySelectorAll("input.pkg-boxno"))
    .map((i) => ({ from: i.dataset.orig || "", to: i.value.trim() }))
    .filter((x) => x.from && x.to !== x.from);
}
function boxSyncNote(sync) {
  if (!sync || !sync.renamed) return "";
  const n = Object.keys(sync.renamed).length;
  if (!n) return "";
  const parts = [];
  if (sync.inventory_boxes) parts.push(`库存 ${sync.inventory_boxes} 箱`);
  if ((sync.ship123_orders || []).length) parts.push(`末端打单 ${sync.ship123_orders.length} 单`);
  return `；改了 ${n} 个分箱号` + (parts.length ? `，已同步到${parts.join("、")}` : "");
}

/* ---------- 订单：新增 / 编辑 ---------- */
function openOrderModal(containerId = null, orderId = null) {
  const order = orderId ? state.currentContainer?.orders.find((o) => o.id === orderId) : null;
  const cid = containerId ?? state.currentContainer?.id;
  // v15.0.28：多箱订单（箱数 > 1）显示包裹明细；打单系统里有这张单时改读它的草稿（打开后再换上）
  const showBoxes = !!order && (order.box_count || 1) > 1;
  const shipId = order && order.print_info && order.print_info.id;
  // v15.3.6 分箱号同源：单箱订单没有包裹明细表 —— 有分箱号的给一个「分箱号」输入框，改了保存时三处一起改
  const oneBox = (!showBoxes && order) ? containerBoxes(order) : [];
  let oneBoxNo = oneBox.length === 1 ? String(oneBox[0].box_no || oneBox[0].box_number || "").trim() : "";
  if (/^\d+$/.test(oneBoxNo)) oneBoxNo = `${order.order_no}-${oneBoxNo}`;
  openModal(`
    <div class="modal-head"><h3>${order ? "编辑订单" : "新增订单"}</h3><button class="modal-close">×</button></div>
    <div class="modal-body">
      <div class="form-grid">
        <div class="form-item"><label>订单号 *</label><input id="oNo" value="${esc(order?.order_no || "")}" placeholder="例如 XY12853003986"></div>
        <div class="form-item"><label>箱数</label><input id="oBox" type="number" min="1" value="${order?.box_count || 1}" placeholder="分箱数量"></div>
        ${oneBoxNo ? `<div class="form-item"><label>分箱号</label><input id="oBoxNo1" class="pkg-boxno" data-orig="${esc(oneBoxNo)}" value="${esc(oneBoxNo)}"${boxSentToCarrier(oneBox[0]) ? ' readonly' : ''} title="改了保存后，库存管理与末端打单里的这一箱一起改"></div>` : ""}
        <div class="form-item"><label>单号来源</label><input id="oSource" value="${esc(order?.source || "")}" placeholder="如 德国Forest"></div>
        <div class="form-item"><label>总重量(KG)</label><span class="form-readonly" style="padding:7px 12px;background:var(--bg-soft);border-radius:6px;display:block">${order?.total_weight || 0}</span></div>
        <div class="form-item"><label>总体积(m³)</label><span class="form-readonly" style="padding:7px 12px;background:var(--bg-soft);border-radius:6px;display:block">${order?.total_volume || 0}</span></div>
        <div class="form-item"><label>产品类目</label><input id="oCat" value="${esc(order?.category || "")}" placeholder="DPD散箱 / DHL超大件 / 零担卡派…"></div>
        <div class="form-item"><label>是否超大件</label>
          <select id="oOversize">
            <option value="">未标注</option>
            <option value="是" ${order?.is_oversize === "是" ? "selected" : ""}>是（转单号待海外仓补）</option>
            <option value="否" ${order?.is_oversize === "否" ? "selected" : ""}>否</option>
          </select>
        </div>
        <div class="form-item full"><label>转单号码 / 车牌号（多个用英文逗号、分号或换行分隔）</label><textarea id="oTransfer" placeholder="超大件/零担卡派待海外仓提供后补录；多个用逗号/分号/换行分隔">${esc((order ? parseTransfers(order.transfer_no) : []).join("\n"))}</textarea></div>
        <div class="form-item"><label>收货人邮编</label><input id="oPostcode" value="${esc(order?.postcode || "")}"></div>
        <div class="form-item"><label>物流状态（手动标记）</label>
          <select id="oTracking">
            <option value="">未标记（跟随柜子状态）</option>
            ${["NotFound","InfoReceived","InTransit","AvailableForPickup","OutForDelivery","Delivered","DeliveryFailure","Exception","Expired"].map(v =>
              `<option value="${v}" ${order?.tracking_status === v ? "selected" : ""}>${STATUS_LABELS[v].label}</option>`
            ).join("")}
          </select>
        </div>
        <div class="form-item full"><label>收货地址</label><textarea id="oAddress" placeholder="姓名 / 电话 / 国家省市 / 街道等">${esc(order?.address || "")}</textarea></div>
        <div class="form-item full"><label>状态详情备注</label><input id="oRemark" value="${esc(order?.status_remark || "")}" placeholder="如：已签收 / 退件中…（选填）"></div>
        ${showBoxes ? `<div class="form-item full">
          <label>包裹明细（${order.box_count} 箱）<span class="pkg-src" id="oBoxSrc">· 组柜出库记录</span>
            ${shipId ? `<a href="javascript:void(0)" class="pkg-edit-link" onclick="closeModal();openPrintPanelFor(${order.id})">在打单面板中修改 →</a>` : ""}</label>
          <div class="pkg-detail-wrap" id="oBoxes">${pkgDetailTable(containerBoxes(order))}</div>
        </div>` : ""}
      </div>
      <p style="font-size:12px;color:var(--text-3);margin-top:8px">💡 订单状态由柜子（清关完成 + 预计交仓）和物流上网状态自动推导，无需单独修改。</p>
    </div>
    <div class="modal-foot">
      <button class="btn btn-ghost" onclick="closeModal()">取消</button>
      <button class="btn btn-primary-solid" id="oSave">${order ? "保存修改" : "添加订单"}</button>
    </div>`, {
    wide: showBoxes,
    onMount: (root) => {
      if (showBoxes) armBoxNoInputs(root.querySelector("#oBoxes"), order.order_no);
      if (showBoxes && shipId) {
        api(`/api/ship123/orders/${shipId}`).then((so) => {
          const box = root.querySelector("#oBoxes");
          if (!box || !so || !Array.isArray(so.box_details) || !so.box_details.length) return;   // 弹窗已关 / 草稿没有分箱：留着组柜记录
          if (boxNoRenames(box).length) return;   // v15.3.6：已经开始改分箱号了 —— 不换表，别把改了一半的冲掉
          box.innerHTML = pkgDetailTable(so.box_details);
          armBoxNoInputs(box, order.order_no);
          const src = root.querySelector("#oBoxSrc");
          if (src) src.textContent = `· 打单草稿（${so.box_details.length} 箱）`;
        }).catch(() => {});
      }
      root.querySelector("#oSave").onclick = async () => {
        const no = root.querySelector("#oNo").value.trim();
        if (!no) return toast("订单号不能为空", "err");
        const body = {
          order_no: no,
          box_count: parseInt(root.querySelector("#oBox").value) || 1,
          source: root.querySelector("#oSource").value.trim(),
          category: root.querySelector("#oCat").value.trim(),
          transfer_no: JSON.stringify(
            root.querySelector("#oTransfer").value.split(/[\n;，,\s]+/).map((s) => s.trim()).filter(Boolean)
          ),
          postcode: root.querySelector("#oPostcode").value.trim(),
          address: root.querySelector("#oAddress").value.trim(),
          is_oversize: root.querySelector("#oOversize").value,
          tracking_status: root.querySelector("#oTracking").value,
          status_remark: root.querySelector("#oRemark").value.trim(),
        };
        // v15.3.6 分箱号同源：改了的分箱号一起交上去（后端在同一个写事务里把库存 / 末端打单草稿 / 本订单一起改）
        const renames = boxNoRenames(root);
        if (renames.some((x) => !x.to)) return toast("分箱号不能为空", "err");
        if (renames.length) body.box_renames = renames;
        try {
          if (order) {
            const saved = await api(`/api/orders/${order.id}`, { method: "PUT", body: JSON.stringify(body) });
            toast("已保存" + boxSyncNote(saved && saved.box_sync));
          }
          else {
            let r = await api(`/api/containers/${cid}/orders`, { method: "POST", body: JSON.stringify(body) });
            // 如果订单号已存在于其他柜子，弹窗提示
            if (r.duplicate_warning) {
              const containers = r.existing_containers.join("、");
              const confirmed = confirm(`订单号 "${r.order_no}" 已在柜子 [${containers}] 中存在。\n\n是否仍要在当前柜子中新增该订单？`);
              if (!confirmed) return;
              // 操作人员确认后，强制创建
              r = await api(`/api/containers/${cid}/orders`, { method: "POST", body: JSON.stringify({ ...body, force: true }) });
            }
            toast("订单已添加");
            if (r.need_bind) showRouteSelectForOrders([r.order_no]);
          }
          closeModal();
          await openContainer(cid);
        } catch (e) { toast(e.message, "err"); }
      };
    },
  });
}

/* ---------- 删除 ---------- */
async function deleteOrder(id) {
  if (!confirm("确认从货柜删除该订单？订单会回退到库存管理（订单记录保留，可重新组柜）。")) return;
  try {
    const r = await api(`/api/orders/${id}`, { method: "DELETE" });
    toast(r.restored ? `订单已回退到库存管理（${r.restored} 箱），订单记录已保留` : "订单已回退到库存管理（订单记录已保留）");
    await openContainer(state.currentContainer.id);
  } catch (e) { toast(e.message, "err"); }
}

async function deleteContainer(id) {
  if (!confirm("确认删除该柜子？柜内全部订单将回退到库存。")) return;
  try {
    const r = await api(`/api/containers/${id}`, { method: "DELETE" });
    toast(r.restored_orders ? `柜子已删除，${r.restored_orders} 个订单已回退到库存` : "柜子已删除");
    await loadDashboard();
    showView("dashboard");
  } catch (e) { toast(e.message, "err"); }
}

/* ---------- 导出 ---------- */
// v15.2.0（OMS_demo 合入）：选了来源时可以只导出当前筛选出的这些单（POST /api/export/<cid> 带 order_ids）
async function exportFilteredDetailOrders(cid) {
  if (state.currentContainer?.id !== cid) { toast("请重新打开需要导出的货柜", "err"); return; }
  const rows = getFilteredDetailOrders();
  if (!rows.length) { toast("当前筛选下没有订单", "err"); return; }
  try {
    const response = await fetch(`/api/export/${cid}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ order_ids: rows.map(order => order.id) }) });
    if (!response.ok) { const data = await response.json().catch(() => ({})); throw new Error(data.error || "导出失败，请重试"); }
    const url = URL.createObjectURL(await response.blob()), link = document.createElement("a");
    link.href = url; link.download = `${state.currentContainer.container_no}-筛选订单.xlsx`;
    document.body.appendChild(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000);
    closeModal(); toast(`已导出 ${rows.length} 单`);
  } catch (error) { toast(error.message, "err"); }
}

function openExport(cid) {
  if (state.detailSourceFilter !== null && state.currentContainer?.id === cid) {
    const source = detailSourceGroups(state.currentContainer.orders || []).find(group => group.key === state.detailSourceFilter);
    const count = getFilteredDetailOrders().length;
    openModal(`<div class="modal-head"><h3>⬇ 导出Excel</h3><button class="modal-close">×</button></div><div class="modal-body"><p>当前来源：<b>${esc(source?.label || "已选来源")}</b>；按当前全部筛选条件共 ${count} 单。</p></div><div class="modal-foot"><button class="btn btn-primary-solid" onclick="exportFilteredDetailOrders(${cid})" ${count ? "" : "disabled"}>仅导出当前 ${count} 单</button><button class="btn btn-primary" onclick="closeModal();window.open('/api/export/${cid}','_blank')">导出全柜</button></div>`);
    return;
  }
  const filter = state.detailFilter;
  if (filter !== "all") {
    // 构建筛选描述和导出参数
    let label, params;
    if (filter.startsWith("carrier_")) {
      const name = filter.replace("carrier_", "");
      label = name;
      params = `carrier=${encodeURIComponent(name)}`;
    } else if (filter === "pending_transfer") {
      label = "转单号待补充";
      params = "filter=pending_transfer";
    } else if (filter === "missing_postcode") {
      label = "邮编缺失";
      params = "filter=missing_postcode";
    } else if (filter === "oversize") {
      label = "超大件";
      params = "filter=oversize";
    } else {
      label = STATUS_LABELS[filter] ? STATUS_LABELS[filter].label : filter;
      params = `status=${encodeURIComponent(filter)}`;
    }
    openModal(`
      <div class="modal-head"><h3>⬇ 导出Excel</h3><button class="modal-close">×</button></div>
      <div class="modal-body">
        <p style="margin-bottom:16px;color:var(--text-2)">当前筛选：<b>${label}</b></p>
        <div style="display:flex;gap:10px;flex-wrap:wrap">
          <button class="btn btn-primary-solid" onclick="closeModal();window.open('/api/export/${cid}?${params}','_blank');toast('正在导出${label}数据…')">📦 仅导出 ${label}</button>
          <button class="btn btn-primary" onclick="closeModal();window.open('/api/export/${cid}','_blank');toast('正在导出全部数据…')">📂 导出全部</button>
        </div>
      </div>
    `);
  } else {
    openModal(`
      <div class="modal-head"><h3>⬇ 导出Excel</h3><button class="modal-close">×</button></div>
      <div class="modal-body">
        <p style="margin-bottom:12px">导出当前柜子全部订单</p>
        <p style="margin-bottom:16px;font-size:12px;color:var(--text-3)">💡 如需部分导出，请先点击上方筛选（如 DPD / 转单号待补充），再点导出</p>
        <div style="display:flex;gap:10px;flex-wrap:wrap">
          <button class="btn btn-primary-solid" onclick="closeModal();window.open('/api/export/${cid}','_blank');toast('正在导出全部数据…')">📂 导出全部 Excel</button>
        </div>
      </div>
    `);
  }
}

/* ============================================================
   视图 3：搜索
   ============================================================ */
const searchInput = $("#globalSearch");
let searchTimer = null;
searchInput.addEventListener("input", () => {
  clearTimeout(searchTimer);
  const q = searchInput.value.trim();
  $("#searchClear").hidden = !q;
  if (!q) { showView("dashboard"); return; }
  searchTimer = setTimeout(() => doSearch(q), 280);
});
$("#searchClear").onclick = () => { searchInput.value = ""; searchInput.focus(); showView("dashboard"); };

async function doSearch(q) {
  try {
    // 先尝试匹配柜号或提单号（精确或包含）
    let containerHtml = "";
    const matchedContainers = (state.containers || []).filter(c =>
      (c.container_no && c.container_no.toUpperCase().includes(q.toUpperCase())) ||
      (c.bl_no && c.bl_no.toUpperCase().includes(q.toUpperCase()))
    );
    if (matchedContainers.length) {
      containerHtml = `
        <div style="margin-bottom:16px">
          <div style="font-size:13px;color:var(--text-3);margin-bottom:8px;padding:0 4px">🏭 匹配到 ${matchedContainers.length} 个柜子</div>
          <div class="dashboard-grid">${matchedContainers.map(containerCard).join("")}</div>
        </div>`;
    }

    state.searchResults = await api(`/api/search?q=${encodeURIComponent(q)}`);
    const view = $("#viewSearch");
    view.innerHTML = `
      <div class="view-head"><h2>🔍 搜索结果：${esc(q)}</h2><span style="color:var(--text-3)">共 ${state.searchResults.length} 条</span></div>
      ${containerHtml}
      ${state.searchResults.length ? state.searchResults.map(sri).join("") : '<div class="empty"><div class="empty-icon">🔎</div>没有找到匹配的订单</div>'}`;
    showView("search");
  } catch (e) { toast(e.message, "err"); }
}

/* 搜索结果：点击进入柜子详情并高亮定位该订单 */
async function openContainerAndHighlight(containerId, orderId) {
  await openContainer(containerId);
  setTimeout(() => {
    const row = document.querySelector(`tr[data-order-id="${orderId}"]`);
    if (row) {
      row.classList.add("row-highlight");
      row.scrollIntoView({ behavior: "smooth", block: "center" });
      setTimeout(() => row.classList.remove("row-highlight"), 2600);
    }
  }, 120);
}

/* 搜索结果：直接打开编辑弹窗（补录转单号/车牌号等） */
async function quickEditOrder(containerId, orderId) {
  try {
    const c = await api(`/api/containers/${containerId}`);
    state.currentContainer = c;
    openOrderModal(containerId, orderId);
  } catch (e) { toast(e.message, "err"); }
}

function sri(o) {
  const sv = orderDisplayStatus(o, o);
  const date = o.out_year ? `${o.out_year}-${o.out_month ?? "?"}-${o.out_day ?? "?"}` : "";
  const transfers = parseTransfers(o.transfer_no);
  const noTransfer = transfers.length === 0;
  const boxCount = o.box_count || 1;
  // 解析每个转单号的状态
  let perTransferStatus = {};
  if (o.transfer_status_json) {
    try { perTransferStatus = JSON.parse(o.transfer_status_json); } catch (e) {}
  }
  const transferText = noTransfer ? '<span style="color:var(--warn)">转单号待补充</span>'
    : transfers.map(t => {
        const st = perTransferStatus[t] || "";
        const stLabel = STATUS_LABELS[st] ? STATUS_LABELS[st].label : (st === "error" ? "查询失败" : "");
        return `转单 ${esc(t)}${stLabel ? ` [${esc(stLabel)}]` : ""}`;
      }).join("；");
  return `
    <div class="search-result-item" onclick="openContainerAndHighlight(${o.container_id}, ${o.id})">
      <div class="sri-main">
        <div class="sri-order">${esc(o.order_no)} ${o.is_oversize === "是" ? '<span style="color:var(--warn);font-size:11px">🚚超大件</span>' : ""}${boxCount > 1 ? ` <span class="sri-box" title="箱数">📦${boxCount}</span>` : ""}</div>
        <div class="sri-meta">
          <span class="sri-container">📦 ${esc(o.container_no)}</span>
          <span>出库 ${esc(date)}</span>
          <span>${esc(o.category || "")}</span>
          <span>${transferText}</span>
        </div>
      </div>
      <div style="display:flex;align-items:center;gap:10px;flex-shrink:0">
        <span class="status-tag ${sv.cls}"><span class="dot"></span>${esc(sv.text)}</span>
        <button class="btn btn-primary ${noTransfer ? "" : "btn-sm"}" style="${noTransfer ? "background:var(--warn);color:#fff" : ""}"
          onclick="event.stopPropagation();quickEditOrder(${o.container_id}, ${o.id})">${noTransfer ? "✏️ 补录转单号" : "✏️ 编辑"}</button>
      </div>
    </div>`;
}

/* ============================================================
   按货柜补充导入转单号（专柜补录转单号/产品类目/单号来源）
   ============================================================ */
function openContainerImportTransferModal(cid, containerNo) {
  openModal(`
    <div class="modal-head"><h3>📥 导入转单号（柜号：${esc(containerNo)}）</h3><button class="modal-close">×</button></div>
    <div class="modal-body">
      <p style="color:var(--text-2);font-size:13px;margin-bottom:14px">
        专用于为当前货柜 <b>${esc(containerNo)}</b> 补录 <b>转单号 / 产品类目 / 单号来源</b>。<br>
        支持任意命名的 Excel 文件，系统自动按「订单号/分箱箱号」匹配本柜内订单更新；<b>为空</b>的字段不会覆盖已有数据。
      </p>
      <div class="drop-zone" id="ctzDropZone">
        <div class="dz-icon">📂</div>
        <div>点击选择转单号文件，或拖拽到此处</div>
        <div style="font-size:12px;margin-top:6px">支持 .xlsx / .xlsm 格式</div>
      </div>
      <div class="file-list" id="ctzFileList"></div>
      <div class="import-report" id="ctzReport"></div>
      <input type="file" id="ctzInput" accept=".xlsx,.xlsm" multiple hidden>
    </div>
    <div class="modal-foot">
      <button class="btn btn-ghost" onclick="closeModal()">关闭</button>
      <button class="btn btn-primary-solid" id="ctzDo">开始导入</button>
    </div>`, {
    onMount: (root) => {
      const input = root.querySelector("#ctzInput");
      const dz = root.querySelector("#ctzDropZone");
      const listEl = root.querySelector("#ctzFileList");
      const files = [];
      const renderList = () => {
        listEl.innerHTML = files.map((f, i) => `
          <div class="file-item"><span class="fi-name">${esc(f.name)}</span><button class="fi-del" data-i="${i}">✕</button></div>`).join("");
        listEl.querySelectorAll(".fi-del").forEach((b) => b.onclick = () => { files.splice(+b.dataset.i, 1); renderList(); });
      };
      dz.onclick = () => input.click();
      dz.ondragover = (e) => { e.preventDefault(); dz.classList.add("drag"); };
      dz.ondragleave = () => dz.classList.remove("drag");
      dz.ondrop = (e) => { e.preventDefault(); dz.classList.remove("drag"); files.push(...[...e.dataTransfer.files].filter((f) => /\.(xlsx|xlsm)$/i.test(f.name))); renderList(); };
      input.onchange = () => { files.push(...[...input.files].filter((f) => /\.(xlsx|xlsm)$/i.test(f.name))); input.value = ""; renderList(); };

      root.querySelector("#ctzDo").onclick = async () => {
        if (!files.length) return toast("请先选择文件", "err");
        const fd = new FormData();
        files.forEach((f) => fd.append("files", f));
        const btn = root.querySelector("#ctzDo");
        btn.disabled = true; btn.textContent = "导入中…";
        try {
          const r = await api(`/api/containers/${cid}/import-transfers`, { method: "POST", body: fd });
          let html = "";
          if (r.matched > 0) {
            html += `<div class="ir-item ir-ok">✅ 柜号 ${esc(r.container_no)}：匹配 ${r.matched} 单，更新 ${r.updated} 单</div>`;
          }
          if (r.unmatched && r.unmatched.length) {
            html += `<div class="ir-item ir-skip">⚠ ${r.unmatched.length} 个箱号在本柜未找到（前${Math.min(r.unmatched.length, 10)}个：${esc(r.unmatched.slice(0, 10).join("、"))}）</div>`;
          }
          (r.errors || []).forEach((e) => html += `<div class="ir-item ir-err">⚠ ${esc(e)}</div>`);
          if (!html) html = '<div class="ir-item ir-skip">未匹配到当前柜内的订单</div>';
          root.querySelector("#ctzReport").innerHTML = html;
          files.length = 0; renderList();
          toast("转单号导入完成");
          await openContainer(cid);
        } catch (e) { toast(e.message, "err"); }
        finally { btn.disabled = false; btn.textContent = "开始导入"; }
      };
    },
  });
}
function openTransferModal() {
  openModal(`
    <div class="modal-head"><h3>📥 导入转单号（补录）</h3><button class="modal-close">×</button></div>
    <div class="modal-body">
      <p style="color:var(--text-2);font-size:13px;margin-bottom:14px">
        用于补充柜内订单的 <b>转单号 / 产品类目 / 单号来源</b>（海外仓打单后给的文件）。
        <b>文件名模板：转单号+柜号+普/敏</b>，例如 <code style="background:var(--gray-soft);padding:1px 6px;border-radius:4px">转单号ECMU7323620敏.xlsx</code>。
        系统按「分箱箱号」匹配柜内订单，文件中<b>为空</b>的字段不会覆盖已有数据。
      </p>
      <div class="drop-zone" id="tzDropZone">
        <div class="dz-icon">📂</div>
        <div>点击选择转单号文件，或拖拽到此处</div>
        <div style="font-size:12px;margin-top:6px">可多选多个文件</div>
      </div>
      <div class="file-list" id="tzFileList"></div>
      <div class="import-report" id="tzReport"></div>
      <input type="file" id="tzInput" accept=".xlsx,.xlsm" multiple hidden>
    </div>
    <div class="modal-foot">
      <button class="btn btn-ghost" onclick="closeModal()">关闭</button>
      <button class="btn btn-primary-solid" id="tzDo">开始导入</button>
    </div>`, {
    onMount: (root) => {
      const input = root.querySelector("#tzInput");
      const dz = root.querySelector("#tzDropZone");
      const listEl = root.querySelector("#tzFileList");
      const files = [];
      const renderList = () => {
        listEl.innerHTML = files.map((f, i) => `
          <div class="file-item"><span class="fi-name">${esc(f.name)}</span><button class="fi-del" data-i="${i}">✕</button></div>`).join("");
        listEl.querySelectorAll(".fi-del").forEach((b) => b.onclick = () => { files.splice(+b.dataset.i, 1); renderList(); });
      };
      dz.onclick = () => input.click();
      dz.ondragover = (e) => { e.preventDefault(); dz.classList.add("drag"); };
      dz.ondragleave = () => dz.classList.remove("drag");
      dz.ondrop = (e) => { e.preventDefault(); dz.classList.remove("drag"); files.push(...[...e.dataTransfer.files].filter((f) => /\.(xlsx|xlsm)$/i.test(f.name))); renderList(); };
      input.onchange = () => { files.push(...[...input.files].filter((f) => /\.(xlsx|xlsm)$/i.test(f.name))); input.value = ""; renderList(); };

      root.querySelector("#tzDo").onclick = async () => {
        if (!files.length) return toast("请先选择文件", "err");
        const fd = new FormData();
        files.forEach((f) => fd.append("files", f));
        const btn = root.querySelector("#tzDo");
        btn.disabled = true; btn.textContent = "导入中…";
        try {
          const r = await api("/api/import-transfer", { method: "POST", body: fd });
          let html = "";
          if (r.containers.length) {
            html += `<div class="ir-item ir-ok">✅ 柜号 ${esc(r.containers.join("、"))}：匹配 ${r.matched} 单，更新 ${r.updated} 单</div>`;
            if (r.attr_updated) html += `<div class="ir-item ir-ok">📋 柜子属性已补充为「${esc(r.attr_updated)}」</div>`;
          }
          if (r.unmatched && r.unmatched.length) {
            html += `<div class="ir-item ir-skip">⚠ ${r.unmatched.length} 个箱号在柜内未找到（前${Math.min(r.unmatched.length, 10)}个：${esc(r.unmatched.slice(0, 10).join("、"))}）</div>`;
          }
          r.errors.forEach((e) => html += `<div class="ir-item ir-err">⚠ ${esc(e)}</div>`);
          if (!html) html = '<div class="ir-item ir-skip">未导入任何数据</div>';
          root.querySelector("#tzReport").innerHTML = html;
          files.length = 0; renderList();
          await loadDashboard();
        } catch (e) { toast(e.message, "err"); }
        finally { btn.disabled = false; btn.textContent = "开始导入"; }
      };
    },
  });
}

/* ============================================================
   导入 Excel
   ============================================================ */
function openImportModal() {
  const t = new Date();
  const years = [t.getFullYear() - 1, t.getFullYear(), t.getFullYear() + 1];
  openModal(`
    <div class="modal-head"><h3>📥 导入 Excel</h3><button class="modal-close">×</button></div>
    <div class="modal-body">
      <div class="form-grid" style="margin-bottom:16px">
        <div class="form-item full">
          <label>柜号（非柜号样式的文件需手动填写，如 ECMU7323620）</label>
          <input id="impNo" placeholder="留空则自动从文件名/sheet名识别柜号">
        </div>
        <div class="form-item"><label>出库年份</label>
          <select id="impYear"><option value="">留空</option>${years.map((y) => `<option>${y}</option>`).join("")}</select>
        </div>
        <div class="form-item"><label>出库月份（清单无日期时用）</label>
          <input id="impMonth" type="number" min="1" max="12" placeholder="如 5">
        </div>
        <div class="form-item full"><label>出库日期</label>
          <input id="impDay" type="number" min="1" max="31" placeholder="如 24">
        </div>
        <div class="form-item"><label>运输方式</label>
          <select id="impTransport">
            <option value="sea">🚢 海运</option>
            <option value="air">✈️ 空运</option>
            <option value="rail">🚂 铁路</option>
            <option value="truck">🚛 卡航</option>
          </select>
        </div>
      </div>
      <p style="color:var(--text-2);font-size:13px;margin-bottom:14px">
        支持 .xlsx，一个文件可含多个 sheet。<b>文件名格式</b>：<b>提单号=柜号+普/敏</b>，如 <b>GGZ2994573=GAOU6031946+敏.xlsx</b>，系统自动识别提单号、柜号、属性。
        已存在的柜号自动跳过、不会重复。
      </p>
      <div class="drop-zone" id="dropZone">
        <div class="dz-icon">📂</div>
        <div>点击选择文件，或拖拽到此处</div>
        <div style="font-size:12px;margin-top:6px">可多选多个 Excel 文件</div>
      </div>
      <div class="file-list" id="importFileList"></div>
      <div class="import-report" id="importReport"></div>
      <input type="file" id="importInput" accept=".xlsx,.xlsm" multiple hidden>
    </div>
    <div class="modal-foot">
      <button class="btn btn-ghost" onclick="closeModal()">关闭</button>
      <button class="btn btn-primary-solid" id="doImport">开始导入</button>
    </div>`, {
    onMount: (root) => {
      const input = root.querySelector("#importInput");
      const dz = root.querySelector("#dropZone");
      const listEl = root.querySelector("#importFileList");
      const files = [];
      const renderList = () => {
        listEl.innerHTML = files.map((f, i) => `
          <div class="file-item"><span class="fi-name">${esc(f.name)}</span><button class="fi-del" data-i="${i}">✕</button></div>`).join("");
        listEl.querySelectorAll(".fi-del").forEach((b) => b.onclick = () => { files.splice(+b.dataset.i, 1); renderList(); });
      };
      dz.onclick = () => input.click();
      dz.ondragover = (e) => { e.preventDefault(); dz.classList.add("drag"); };
      dz.ondragleave = () => dz.classList.remove("drag");
      dz.ondrop = (e) => { e.preventDefault(); dz.classList.remove("drag"); files.push(...[...e.dataTransfer.files].filter((f) => /\.(xlsx|xlsm)$/i.test(f.name))); renderList(); };
      input.onchange = () => { files.push(...[...input.files].filter((f) => /\.(xlsx|xlsm)$/i.test(f.name))); input.value = ""; renderList(); };

      root.querySelector("#doImport").onclick = async () => {
        if (!files.length) return toast("请先选择文件", "err");
        const fd = new FormData();
        files.forEach((f) => fd.append("files", f));
        const impNo = root.querySelector("#impNo").value.trim();
        if (impNo) fd.append("container_no", impNo);
        const impYear = root.querySelector("#impYear").value;
        if (impYear) fd.append("out_year", impYear);
        const impMonth = root.querySelector("#impMonth").value.trim();
        if (impMonth) fd.append("out_month", impMonth);
        const impDay = root.querySelector("#impDay").value.trim();
        if (impDay) fd.append("out_day", impDay);
        const impTransport = root.querySelector("#impTransport").value;
        fd.append("transport_type", impTransport);
        const btn = root.querySelector("#doImport");
        btn.disabled = true; btn.textContent = "导入中…";
        try {
          const r = await api("/api/import", { method: "POST", body: fd });
          let html = `<div class="ir-item ir-ok">✅ 成功导入 ${r.containers.length} 个柜子，共 ${r.orders} 条订单</div>`;
          r.containers.forEach((c) => html += `<div class="ir-item ir-ok">📦 ${esc(c.no)} — ${c.orders} 条订单</div>`);
          (r.updated || []).forEach((u) => html += `<div class="ir-item ir-ok">🔄 更新已有柜子 ${esc(u.no)} — ${u.orders} 条订单</div>`);
          r.skipped.forEach((n) => html += `<div class="ir-item ir-skip">⏭ ${esc(n)} 无变化</div>`);
          r.errors.forEach((e) => html += `<div class="ir-item ir-err">⚠ ${esc(e)}</div>`);
          root.querySelector("#importReport").innerHTML = html;
          // 检查未绑定订单，弹出路线选择
          if (r.order_nos && r.order_nos.length > 0) {
            try {
              const checkRes = await fetch("/api/tracking/check-unbound", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ order_nos: r.order_nos }),
              });
              const checkData = await checkRes.json();
              if (checkData.unbound && checkData.unbound.length > 0) {
                showRouteSelectForOrders(checkData.unbound);
              }
            } catch (e) { /* 静默失败 */ }
          }
          files.length = 0; renderList();
          await loadDashboard();
        } catch (e) { toast(e.message, "err"); }
        finally { btn.disabled = false; btn.textContent = "开始导入"; }
      };
    },
  });
}

// ---------------- 路线选择弹窗（订单导入后未绑定轨迹时）----------------
let pendingUnboundOrders = [];

function showRouteSelectForOrders(orders) {
  pendingUnboundOrders = orders;
  $("#routeSelectOrderList").innerHTML = orders.slice(0, 20).map(o => `· ${esc(o)}`).join("<br>") +
    (orders.length > 20 ? `<br>... 等${orders.length}个订单` : '');
  $("#routeSelectInfo").textContent = `共 ${orders.length} 个订单未绑定轨迹模板`;
  $("#routeSelectModal").style.display = "";
}

function hideRouteSelect() { pendingUnboundOrders = []; $("#routeSelectModal").style.display = "none"; }

async function doRouteSelect(routeType) {
  const orders = pendingUnboundOrders.slice();
  hideRouteSelect();
  if (!orders.length) return;
  let ok = 0, fail = 0;
  for (const xy of orders) {
    try {
      const res = await fetch("/api/tracking/auto-bind", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ xy_no: xy, route_type: routeType }),
      });
      if (res.ok) ok++;
      else fail++;
    } catch (e) { fail++; }
  }
  toast(ok > 0 ? `✅ ${ok} 个已自动匹配 · ❌ ${fail} 个失败` : "全部匹配失败", ok > 0 ? "ok" : "err");
}

/* ============================================================
   初始化
   ============================================================ */
document.addEventListener("DOMContentLoaded", async () => {
  initTheme();
  const loggedIn = await checkLogin();
  if (!loggedIn) return;
  const btnNewContainer = $("#btnNewContainer");
  if (btnNewContainer) btnNewContainer.onclick = () => openContainerModal();
  const btnImport = $("#btnImport");
  if (btnImport) btnImport.onclick = () => openImportModal();
  const btnTransfer = $("#btnTransfer");
  if (btnTransfer) btnTransfer.onclick = () => openTransferModal();
  const btnSettings = $("#btnSettings");
  if (btnSettings) btnSettings.onclick = () => openSettingsModal();
  const btnLogout = document.getElementById("btnLogout");
  if (btnLogout) btnLogout.onclick = handleLogout;
  try {
    state.statusFlow = await api("/api/status-flow");
  } catch (e) { /* ignore */ }
  try {
    state.apiConfig = await api("/api/settings");
  } catch (e) { /* ignore */ }
  await loadDashboard();
});
