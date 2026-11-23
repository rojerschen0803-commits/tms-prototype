"use strict";

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);

const ROUTE_LABEL = { sea: "海运", rail: "铁路", air: "空运", truck: "卡航" };

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#39;"}[c]));
}

function stockStatusBadge(item) {
  if (item.status === "in_stock" && ["青田仓", "新疆仓", "深圳仓"].includes(item.stock_warehouse)) {
    return `<span class="badge stock">${esc(item.stock_warehouse)}</span>`;
  }
  return item.logistics?.label
    ? `<span class="badge ${item.status === "loaded" ? "loaded" : "stock"}">${esc(item.logistics.label)}</span>`
    : item.status === "loaded"
    ? `<span class="badge loaded">已装柜 ${esc(item.container_no || "")}</span>`
    : '<span class="badge stock">在库</span>';
}

async function api(url, opts = {}) {
  const { timeout, ...rest } = opts;
  const controller = timeout ? new AbortController() : null;
  const timer = timeout ? setTimeout(() => controller.abort(), timeout) : null;
  const isFileUpload = rest.body instanceof FormData;
  let res;
  try {
    res = await fetch(url, {
      headers: (!isFileUpload && rest.body) ? { "Content-Type": "application/json" } : {},
      signal: controller ? controller.signal : undefined,
      ...rest,
    });
  } finally {
    if (timer) clearTimeout(timer);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = data.error || `请求失败 (${res.status})`;
    if (err === "未登录") { window.location.href = "/login"; throw new Error(err); }
    throw new Error(err);
  }
  return data;
}

async function checkLogin() {
  try {
    const r = await fetch("/api/me");
    if (!r.ok) { window.location.href = "/login"; return false; }
    const u = await r.json();
    const topUser = $("#topUser");
    if (topUser) topUser.textContent = (u.nickname || u.username) + (u.role === "admin" ? " 👑" : "");
    return true;
  } catch (e) { window.location.href = "/login"; return false; }
}

function toast(msg, type = "ok") {
  const t = document.createElement("div");
  t.className = `toast-item ${type}`;
  t.textContent = msg;
  const el = $("#toast");
  if (el) el.appendChild(t);
  setTimeout(() => t.remove(), 3000);
}

function initTheme() {
  const saved = localStorage.getItem("theme");
  if (saved === "dark") document.documentElement.setAttribute("data-theme", "dark");
  const btn = $("#themeToggle");
  const sync = () => { btn.textContent = document.documentElement.getAttribute("data-theme") === "dark" ? "☀️" : "🌙"; };
  sync();
  btn.addEventListener("click", () => {
    const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    localStorage.setItem("theme", next);
    sync();
  });
}

// ---------------- 状态 ----------------
let state = { status: "", flag: "", route: "", air_service: "", attr: "", group_purchase: "", remote: "", printed: "", cod: "", order_nos: "", recipient: "", country: "", batch_from: "", batch_to: "", pay_from: "", pay_to: "", agent_id: "",
  // v15.3.20：状态列表头的「所属仓库」筛选（"" 不筛 / 三个仓名 / none = 未判定）
  stock_warehouse: "" };

// ---------------- 统计卡片 ----------------
async function loadStats() {
  try {
    const s = await api("/api/inventory/stats");
    $("#statEsPt").innerHTML = esc(s.card_es_pt.volume) + '<span class="u">m³</span>';
    $("#statOther").innerHTML = esc(s.card_other.volume) + '<span class="u">m³</span>';
    $("#statAirTotal").innerHTML = esc(s.card_air.total) + '<span class="u">m³</span>';
    $("#statAirNormal").textContent = s.card_air.normal + " m³";
    $("#statAirSens").textContent = s.card_air.sensitive + " m³";
    // v15.2.0（OMS_demo 合入）：第四张卡 —— 卡航 + 经济空运（老后端没有这个字段时显示 0）
    $("#statTruckEconomy").innerHTML = esc(s.card_truck_economy?.volume ?? 0) + '<span class="u">m³</span>';
    $("#stockMeta").textContent = `在库订单 ${s.in_stock_orders} 个`;
  } catch (e) {
    toast(e.message, "err");
  }
}

// 动态统计栏：根据当前筛选/搜索结果的 items 计算件数/毛重/体积（单位在页面 HTML 里）
function updateDynamicStats(items) {
  items = items || [];
  const boxes = items.length;
  const weight = items.reduce((s, i) => s + (Number(i.weight) || 0), 0);
  const volume = items.reduce((s, i) => s + (Number(i.volume) || 0), 0);
  const set = (id, html) => { const e = document.getElementById(id); if (e) e.innerHTML = html; };
  set("statBoxes", String(boxes));
  set("statWeight", weight.toFixed(2));
  set("statVolume", volume.toFixed(3));
}

// 兜底自检：取消「已在打单草稿中消失」的订单的已打单标记（静默执行，失败不影响页面）
async function syncPrintedStatus() {
  try { await api("/api/inventory/sync-printed", { method: "POST" }); } catch (e) {}
}

// ---------------- 批次下拉 ----------------
// （已移除「全部批次」下拉，入库日期范围筛选替代之）

// ---------------- 列表渲染 ----------------
function routeDisplay(item) {
  // v15.2.0（OMS_demo 合入）：优先显示来源表 / 海鸥里的线路原名；空运再按「特快 / 经济」细分
  if (item.source_route_overridden && item.route_name) return item.route_name;
  if (item.source_route_name) return item.source_route_name;
  if (item.route_name) return item.route_name;
  if (item.route_display) return item.route_display;
  if (item.route_type === "air") {
    const service = { economy: "经济空运", express: "特快空运", unclassified: "空运待确认" }[item.air_service] || "空运待确认";
    return service + (item.attr || "普货");
  }
  const base = (ROUTE_LABEL[item.route_type] || "海运") + (item.attr || "普货");
  return base;
}

function loadItems() {
  const q = new URLSearchParams();
  if (state.status) q.set("status", state.status);
  if (state.flag) q.set("flag", state.flag);
  if (state.route) q.set("route_type", state.route);
  if (state.air_service) q.set("air_service", state.air_service);
  if (state.attr) q.set("attr", state.attr);
  if (state.batch_from) q.set("batch_from", state.batch_from);
  if (state.batch_to) q.set("batch_to", state.batch_to);
  if (state.pay_from) q.set("pay_from", state.pay_from);
  if (state.pay_to) q.set("pay_to", state.pay_to);
  if (state.order_nos) q.set("order_nos", state.order_nos);
  if (state.recipient) q.set("recipient", state.recipient);
  if (state.country) q.set("country", state.country);
  if (state.group_purchase) q.set("group_purchase", state.group_purchase);
  if (state.remote) q.set("remote", state.remote);
  if (state.printed) q.set("printed", state.printed);
  if (state.cod) q.set("cod", state.cod);
  if (state.agent_id) q.set("agent_id", state.agent_id);
  if (state.stock_warehouse) q.set("stock_warehouse", state.stock_warehouse);

  return api("/api/inventory/items?" + q.toString())
    .then(items => {
      render(items);
      updateSelectAllBtn();
      refreshDelBtn();
      updateActiveSearchTags();
    })
    .catch(e => { toast(e.message, "err"); });
}

function render(items) {
  state.items = items || [];  // 缓存当前列表数据，供编辑弹窗取整单/分箱字段
  updateDynamicStats(items);  // 动态统计栏随筛选/搜索实时更新
  const tbody = $("#tbody");
  if (!items.length) {
    // v15.3.20：带着筛选条件时别再说「点导入 Excel」——「所属仓库 = 未判定」这类筛选
    // 很容易筛空，提示要说清是筛没了，并告诉人怎么清掉筛选。
    const filtered = anyFilterActive() || state.order_nos || state.recipient || state.country
      || state.batch_from || state.batch_to || state.pay_from || state.pay_to;
    const msg = filtered
      ? "当前筛选条件下没有订单 —— 点胶囊「全部」或表头标签上的「×」清掉筛选"
      : "暂无库存数据，点「导入 Excel」开始入库";
    tbody.innerHTML = `<tr><td colspan="14" class="empty">${esc(msg)}</td></tr>`;
    return;
  }
  // 按订单号分组（保持后端返回顺序）
  const groups = [];
  const idx = {};
  for (const it of items) {
    const key = it.order_no;
    if (!(key in idx)) { idx[key] = groups.length; groups.push({ order_no: key, boxes: [] }); }
    groups[idx[key]].boxes.push(it);
  }

  let html = "";
  for (const g of groups) {
    const n = g.boxes.length;
    // 组级（订单号）汇总：任一箱命中即整单标；超大优先不叠加超长/超重
    const gOversize = g.boxes.some(x => x.is_oversize);
    const gOverlong = !gOversize && g.boxes.some(x => x.is_overlong);
    const gOverweight = !gOversize && g.boxes.some(x => x.is_overweight);
    const gUnloadNone = g.boxes.some(x => x.unload_ability === 'none');
    g.boxes.forEach((b, i) => {
      const isFirst = i === 0;
      const dims = `${b.length}×${b.width}×${b.height}`;
      const attrBadge = b.attr === "敏感"
        ? `<span class="badge sensitive clickable" data-toggle-attr="${esc(g.order_no)}" title="点击切换普货/敏感">敏感</span>`
        : `<span class="badge normal clickable" data-toggle-attr="${esc(g.order_no)}" title="点击切换普货/敏感">普货</span>`;
      const tags = [];
      if (gOversize) tags.push('<span class="badge oversize">超大件</span>');
      else {
        if (gOverlong) tags.push('<span class="badge overlong">超长</span>');
        if (gOverweight) tags.push('<span class="badge overweight">超重</span>');
      }
      if (gUnloadNone) tags.push('<span class="badge unload">需尾板车</span>');
      // v15.2.0：同行预报单带物流阶段（logistics.label）时显示阶段名；
      // v15.3.0（tms_demo 合入）：在库且判得出仓库时先显示「青田仓 / 新疆仓 / 深圳仓」（stockStatusBadge）
      const statusBadge = stockStatusBadge(b);
      const printedBadge = b.is_printed ? ' <span class="badge printed">已打单</span>' : '';
      const codBadge = b.is_cod ? ' <span class="badge cod">货到付款</span>' : '';

      html += "<tr>";
      // 整单勾选（订单号行）
      if (isFirst) {
        html += `<td rowspan="${n}" class="ck-cell"><input type="checkbox" class="ck-order" data-order-no="${esc(g.order_no)}" data-box-count="${n}"></td>`;
      }
      if (isFirst) {
        // 订单号列：始终显示 XY 号（order_no）
        const displayNo = g.order_no;
        const xyNo = g.haiou_order_no && g.haiou_order_no !== displayNo
          ? `<div class="small muted" title="关联海鸥 XY 号">XY：${esc(g.haiou_order_no)}</div>` : "";
        html += `<td rowspan="${n}" class="col-tms-no"><div class="order-cell"><div><span class="mono">${esc(displayNo)}</span> <button class="icon-btn" data-edit-order="${esc(g.order_no)}" title="编辑整单信息">✏️</button>${xyNo}</div></div></td>`;
      }
       // 分箱勾选（每行）
      html += `<td class="ck-cell"><input type="checkbox" class="ck-box" data-box-id="${b.id}" data-box-no="${esc(b.box_no)}" data-order-no="${esc(g.order_no)}"></td>`;
      html += `<td class="mono col-box-no">${esc(b.box_no)}</td>`;
      if (isFirst) html += `<td rowspan="${n}"><span class="mono">${esc(b.customer_id || "—")}</span></td>`;
      if (isFirst) html += `<td rowspan="${n}"><span class="mono">${esc(b.batch_date || "—")}</span></td>`;
      if (isFirst) html += `<td rowspan="${n}"><span class="mono" title="${esc(b.payment_time || "")}">${esc((b.payment_time || "").slice(0, 10) || "—")}</span></td>`;
      html += `<td class="mono">${b.weight}</td>`;
      html += `<td class="mono">${dims}</td>`;
      html += `<td class="mono">${b.volume}</td>`;
      if (isFirst) html += `<td rowspan="${n}">${attrBadge} ${tags.join(" ")}<div style="font-size:11px;color:var(--text-3);margin-top:2px">${esc(routeDisplay(b))}</div></td>`;
      if (isFirst) {
        // v15.3.4：国家列收窄后徽标会折行 ——「偏远·」不拆开，承运商只在逗号后断（<wbr>），不会把 UPS 断成 U / PS
        const remoteTag = b.remote_carriers
          ? ` <span class="badge remote" title="偏远：${esc(b.remote_carriers)}"><span class="remote-head">偏远·</span><wbr>${String(b.remote_carriers).split(",").map((s) => esc(s)).join(",<wbr>")}</span>`
          : '';
        html += `<td rowspan="${n}" class="col-country">${esc(b.country || "")}${remoteTag}</td>`;
      }
      if (isFirst) html += `<td rowspan="${n}" class="addr">${esc(b.warehouse_remark || "")}</td>`;
      if (isFirst) html += `<td rowspan="${n}">${statusBadge}${codBadge}${printedBadge}</td>`;
      html += "</tr>";
    });
  }
  tbody.innerHTML = html;
}

// ---------------- 筛选胶囊（合并一排，多选叠加） ----------------
const FILTER_GROUPS = [
  { key: "flag", items: [
    { v: "not_oversize", label: "非超大件" },
    { v: "overlong", label: "超长" },
    { v: "overweight", label: "超重" },
  ]},
  { key: "route", items: [
    { v: "sea", label: "海运" },
    { v: "rail", label: "铁路" },
    { v: "air", label: "空运" },
    { v: "truck", label: "卡航" },
  ]},
  { key: "air_service", items: [
    { v: "economy", label: "经济空运" },
    { v: "express", label: "特快空运" },
  ]},
  { key: "attr", items: [
    { v: "普货", label: "普货" },
    { v: "敏感", label: "敏感" },
  ]},
  { key: "remote", items: [
    { v: "1", label: "偏远" },
  ]},
  { key: "printed", items: [
    { v: "unprinted", label: "未打单" },
  ]},
  { key: "cod", items: [
    { v: "1", label: "货到付款" },
  ]},
];

function anyFilterActive() {
  return state.status || state.flag || state.route || state.air_service || state.attr || state.group_purchase || state.remote || state.printed || state.cod || state.agent_id || state.stock_warehouse;
}

function renderFilterChips() {
  const box = $("#filterChips");
  if (!box) return;
  let html = `<button class="chip${anyFilterActive() ? "" : " active"}" data-clear-all="1">全部</button><span class="fsep"></span>`;
  for (const g of FILTER_GROUPS) {
    for (const it of g.items) {
      const active = state[g.key] === it.v;
      html += `<button class="chip${active ? " active" : ""}" data-fkey="${g.key}" data-fval="${esc(it.v)}">${esc(it.label)}</button>`;
    }
    html += '<span class="fsep"></span>';
  }
  box.innerHTML = html;
}

function bindFilterChips() {
  $("#filterChips").addEventListener("click", (e) => {
    const btn = e.target.closest("button.chip");
    if (!btn) return;
    if (btn.dataset.clearAll) {
      state.status = ""; state.flag = ""; state.route = ""; state.air_service = ""; state.attr = ""; state.group_purchase = ""; state.remote = ""; state.printed = ""; state.cod = "";
      state.agent_id = "";
      state.stock_warehouse = "";      // v15.3.20：「全部」也清掉状态列的所属仓库筛选
      updateStockWhLabel();
      if ($("#inventoryAgentFilter")) $("#inventoryAgentFilter").value = "";
    } else {
      const key = btn.dataset.fkey;
      const val = btn.dataset.fval;
      // 空运细分（特快 / 经济）隐含线路 = 空运；换到别的线路时清掉细分
      if (key === "air_service" && state.air_service !== val) state.route = "air";
      if (key === "route" && val !== "air") state.air_service = "";
      // 同维度单选 + 再点一次取消
      state[key] = (state[key] === val) ? "" : val;
    }
    renderFilterChips();
    loadItems();
  });
}

// ---------------- 导入 ----------------
function bindImport() {
  const fileInput = $("#fileInput");
  $("#btnImport").addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", async () => {
    const f = fileInput.files[0];
    if (!f) return;
    const fd = new FormData();
    fd.append("file", f);
    // v15.3.18：不再传开关 —— 后端固定按表覆盖，并让已装柜的箱恢复在库。
    try {
      const r = await api("/api/inventory/import", { method: "POST", body: fd });
      // 把「跳过」拆开说清楚：已装柜更新了几箱 / 因为已打单跳过几箱 / 因为没勾开关跳过几箱
      let msg = `导入完成：新增 ${r.inserted}，更新 ${r.updated}`;
      if (r.reset_loaded) msg += `（含已装柜 ${r.reset_loaded} 箱已恢复在库）`;
      const skips = [];
      if (r.skipped_printed) skips.push(`已打单 ${r.skipped_printed} 箱不动`);
      msg += `，跳过 ${r.skipped}` + (skips.length ? `（${skips.join("；")}）` : "");
      msg += detailSyncNote(r.detail_sync);
      if (r.skipped_order_count) {
        const list = r.skipped_order_nos.length > 8
          ? r.skipped_order_nos.slice(0, 8).join("、") + `…等${r.skipped_order_count}个`
          : r.skipped_order_nos.join("、");
        msg += `；⚠️ 已跳过 ${r.skipped_order_count} 个订单号（已在订单查询系统存在）：${list}`;
      }
      if (r.binding) {
        const b = r.binding;
        if (b.error) {
          msg += `；轨迹绑定失败：${b.error}`;
        } else {
          msg += `；绑定轨迹 ${b.bound} 单（已绑跳过 ${b.already_bound}，无匹配 ${b.no_match}）`;
        }
      }
      toast(msg, "ok");
      await loadStats();
      loadItems();
    } catch (e) {
      toast(e.message, "err");
    } finally {
      fileInput.value = "";
    }
  });
}

// ---------------- 组柜出库 ----------------
function openLoadModal() {
  $("#loadMask").style.display = "flex";
  $("#previewBox").style.display = "none";
  $("#loadOrders").value = "";
  $("#packingFileInput").value = "";
  $("#packingFileRow").style.display = $("#newContainerType").value === "整柜" ? "" : "none";
  fillYearOptions($("#newYear"));
  loadContainers();
}

// 出库年份选项：近三年，默认当前年（「组柜出库」弹窗与组柜单面板共用）
function fillYearOptions(sel) {
  if (!sel) return;
  const y = new Date().getFullYear();
  sel.innerHTML = [y - 1, y, y + 1].map(v => `<option value="${v}" ${v === y ? "selected" : ""}>${v}</option>`).join("");
}
function closeLoadModal() { $("#loadMask").style.display = "none"; }

function bindLoadModal() {
  $("#btnLoad").addEventListener("click", openLoadModal);
  $("#loadClose").addEventListener("click", closeLoadModal);
  $("#loadCancel").addEventListener("click", closeLoadModal);
  $("#loadMask").addEventListener("click", (e) => { if (e.target === $("#loadMask")) closeLoadModal(); });

  // 柜子类型切换：整柜显示装箱单上传区
  $("#newContainerType").addEventListener("change", () => {
    const isFull = $("#newContainerType").value === "整柜";
    $("#packingFileRow").style.display = isFull ? "" : "none";
    if (!isFull) $("#packingFileInput").value = "";
  });

  // 模式切换
  $("#modeNew").addEventListener("click", () => switchMode("new"));
  $("#modeAppend").addEventListener("click", () => switchMode("append"));

  // 预览
  $("#btnPreview").addEventListener("click", async () => {
    const raw = $("#loadOrders").value;
    const btn = $("#btnPreview");
    const loading = $("#loadPreviewLoading");
    const loadingText = $("#loadPreviewLoadingText");
    btn.disabled = true;
    loading.style.display = "inline-flex";
    loadingText.textContent = "正在匹配订单，请稍候…";
    const warnTimer = setTimeout(() => { loadingText.textContent = "匹配耗时较长，仍在处理中，请勿关闭窗口…"; }, 20000);
    try {
      const r = await api("/api/inventory/preview-load", { method: "POST", body: JSON.stringify({ order_nos: raw }), timeout: 120000 });
      renderPreview(r);
    } catch (e) {
      const msg = e.name === "AbortError" ? "匹配超时（120秒），请减少输入数量后重试" : e.message;
      toast(msg, "err");
    } finally {
      clearTimeout(warnTimer);
      btn.disabled = false;
      loading.style.display = "none";
    }
  });

  // 确认组柜
  $("#btnConfirmLoad").addEventListener("click", async () => {
    const mode = $("#modeNew").classList.contains("active") ? "new" : "append";
    let containerNo = "";
    if (mode === "new") {
      containerNo = $("#newContainerNo").value.trim();
    } else {
      containerNo = $("#appendContainerSel").value;
    }
    if (!containerNo) { toast("请填写/选择柜号", "err"); return; }

    const fd = new FormData();
    fd.append("order_nos", $("#loadOrders").value);
    fd.append("mode", mode);
    fd.append("container_no", containerNo);
    if (mode === "new") {
      const containerType = $("#newContainerType").value;
      const customerId = $("#newCustomerId").value.trim();
      const outMonth = parseInt($("#newMonth").value, 10) || null;
      const outDay = parseInt($("#newDay").value, 10) || null;
      if (!outMonth || !outDay) { toast("请填写出库月份和日期", "err"); return; }
      if (containerType === "整柜" && !customerId) { toast("整柜必须填写客户ID号", "err"); return; }
      if (containerType === "整柜") {
        const file = $("#packingFileInput").files[0];
        if (!file) { toast("整柜必须上传装箱单（Excel / PDF）", "err"); return; }
        fd.append("packing_file", file);
      }
      fd.append("attr", $("#newAttr").value);
      fd.append("transport_type", $("#newTransport").value);
      fd.append("container_type", containerType);
      fd.append("customer_id", customerId);
      fd.append("out_year", String(parseInt($("#newYear").value, 10) || ""));
      fd.append("out_month", String(outMonth));
      fd.append("out_day", String(outDay));
    }
    try {
      const r = await api("/api/inventory/load", { method: "POST", body: fd });
      let msg = `组柜完成：${r.container_no} 写入 ${r.created_orders} 单，标记 ${r.marked_boxes} 箱`;
      if (r.not_found && r.not_found.length) msg += `；未匹配 ${r.not_found.length} 个`;
      msg += precalcNote(r);
      toast(msg, "ok");
      closeLoadModal();
      await loadStats();
      loadItems();
    } catch (e) { toast(e.message, "err"); }
  });
}

function switchMode(mode) {
  $("#modeNew").classList.toggle("active", mode === "new");
  $("#modeAppend").classList.toggle("active", mode === "append");
  $("#modeNewPanel").style.display = mode === "new" ? "block" : "none";
  $("#modeAppendPanel").style.display = mode === "append" ? "block" : "none";
}

function renderPreview(r) {
  const box = $("#previewBox");
  box.style.display = "block";
  if (!r.items.length) {
    box.innerHTML = '<div class="warn-text">没有在库订单被匹配到</div>';
    return;
  }
  let html = '<table><thead><tr><th>订单号</th><th>箱数</th><th>总重量</th><th>总体积</th><th>线路</th><th>国家</th></tr></thead><tbody>';
  for (const it of r.items) {
    html += `<tr><td class="mono">${esc(it.order_no)}</td><td>${it.box_count}</td><td>${it.total_weight}</td><td>${it.total_volume}</td><td>${esc(routeDisplay(it))}</td><td>${esc(it.country)}</td></tr>`;
  }
  html += "</tbody></table>";
  if (r.not_found && r.not_found.length) {
    html += `<div class="warn-text">⚠️ 未在库存中匹配到：${r.not_found.map(esc).join("、")}</div>`;
  }
  box.innerHTML = html;
}

async function loadContainers() {
  try {
    const list = await api("/api/inventory/containers");
    const sel = $("#appendContainerSel");
    sel.innerHTML = list.length
      ? list.map(c => `<option value="${esc(c.container_no)}">${esc(c.container_no)}（${esc(c.attr || "普")} · ${esc(ROUTE_LABEL[c.transport_type] || "海运")}）</option>`).join("")
      : '<option value="">暂无已有柜</option>';
  } catch (e) { /* ignore */ }
}

// ---------------- 批量删除 ----------------
function collectSelection() {
  const orderNos = new Set();
  const orderBoxCount = {};
  document.querySelectorAll(".ck-order:checked").forEach(c => {
    orderNos.add(c.dataset.orderNo);
    orderBoxCount[c.dataset.orderNo] = parseInt(c.dataset.boxCount || "0", 10);
  });
  // 单独勾选的分箱（排除已随整单删除的）
  const boxIds = new Set();
  document.querySelectorAll(".ck-box:checked").forEach(c => {
    if (!orderNos.has(c.dataset.orderNo)) boxIds.add(c.dataset.boxId);
  });
  return { orderNos, orderBoxCount, boxIds };
}

/* ---------------- 批量打单的勾选口径（v15.3.20）----------------
   需求：「勾选分箱号可批量打单」。末端打单按**整票**出单（后端 /preview-print、/print
   收的是主单号，返回里也只有票级的合格 / 异常），所以勾分箱 = 把这些分箱所属的票拿去打单
   —— 与同页「🏬 批量指定仓库」同一个口径（那里也是 box → 整票）。
   viaBoxes 记的是「只靠勾分箱带进来的票」，弹窗里要说明这些票会整票一起打。 */
function printSelection() {
  const sel = collectSelection();
  const orders = new Set(sel.orderNos);
  const viaBoxes = new Set();
  document.querySelectorAll(".ck-box:checked").forEach(c => {
    const ono = c.dataset.orderNo;
    if (!ono) return;
    if (!sel.orderNos.has(ono)) viaBoxes.add(ono);
    orders.add(ono);
  });
  return { orders, viaBoxes };
}

function refreshDelBtn() {
  const sel = collectSelection();
  const has = sel.orderNos.size > 0 || sel.boxIds.size > 0;
  $("#btnBatchDel").disabled = !has;
  $("#btnCopyOrders").disabled = !has;
  $("#btnBatchPrint").disabled = printSelection().orders.size === 0;
  const warehouseButton = $("#btnBatchWarehouse");
  if (warehouseButton) warehouseButton.disabled = !has;
}

// ---------------- 整票批量指定仓库 ----------------
function bindStockWarehouse() {
  const mask = $("#warehouseMask");
  const confirmButton = $("#btnConfirmWarehouse");
  const warehouseSelect = $("#stockWarehouse");
  const trigger = $("#btnBatchWarehouse");
  // 页面里没有这块 DOM（老 index.html / 被别的改动覆盖过）时直接跳过。
  // 15.3.0 出包时源码树少了「🏬 批量设仓」那一块，而 app.js 是在的 —— 下面
  // null.addEventListener 会把整个 init 打断，库存页连数据都加载不出来。
  if (!mask || !confirmButton || !warehouseSelect || !trigger) return;
  let selection = null;
  let busy = false;
  const close = () => {
    if (busy) return;
    mask.style.display = "none";
    selection = null;
  };
  trigger.addEventListener("click", () => {
    const selected = collectSelection();
    if (!selected.orderNos.size && !selected.boxIds.size) return;
    const numbers = new Set(selected.orderNos);
    document.querySelectorAll(".ck-box:checked").forEach(box => numbers.add(box.dataset.orderNo));
    selection = { order_nos: [...selected.orderNos], box_ids: [...selected.boxIds] };
    $("#warehouseSummary").textContent = `已选择 ${numbers.size} 票订单，将统一指定整票全部箱子的仓库。`;
    warehouseSelect.value = "";
    confirmButton.disabled = true;
    mask.style.display = "flex";
  });
  warehouseSelect.addEventListener("change", () => { confirmButton.disabled = busy || !warehouseSelect.value; });
  $("#warehouseClose").addEventListener("click", close);
  $("#warehouseCancel").addEventListener("click", close);
  mask.addEventListener("click", event => { if (event.target === mask) close(); });
  confirmButton.addEventListener("click", async () => {
    if (busy || !selection || !warehouseSelect.value) return;
    const payload = { ...selection, warehouse: warehouseSelect.value };
    const checkedOrders = new Set([...document.querySelectorAll(".ck-order:checked")].map(box => box.dataset.orderNo));
    const checkedBoxes = new Set([...document.querySelectorAll(".ck-box:checked")].map(box => box.dataset.boxId));
    busy = true;
    confirmButton.disabled = true;
    warehouseSelect.disabled = true;
    confirmButton.textContent = "正在保存…";
    try {
      const result = await api("/api/inventory/warehouse", { method: "POST", body: JSON.stringify(payload) });
      let message = `已将 ${result.updated_orders || 0} 票订单（${result.updated_boxes || 0} 箱）设为${payload.warehouse}`;
      const skipped = result.skipped || [];
      const missing = [...(result.not_found || []), ...(result.not_found_box_ids || [])];
      if (skipped.length) message += `；${skipped.length} 票已装柜或不在库，未修改`;
      if (missing.length) message += `；${missing.length} 项已不在库存中`;
      toast(message, result.updated_orders ? "ok" : "err");
      await loadItems();
      document.querySelectorAll(".ck-order").forEach(box => { box.checked = checkedOrders.has(box.dataset.orderNo); });
      document.querySelectorAll(".ck-box").forEach(box => { box.checked = checkedBoxes.has(box.dataset.boxId); });
      updateSelectAllBtn();
      refreshDelBtn();
      busy = false;
      close();
    } catch (error) {
      toast(error.message, "err");
    } finally {
      busy = false;
      warehouseSelect.disabled = false;
      confirmButton.disabled = !warehouseSelect.value;
      confirmButton.textContent = "确认指定";
    }
  });
}

function openDelModal() {
  const sel = collectSelection();
  if (sel.orderNos.size === 0 && sel.boxIds.size === 0) {
    toast("请先勾选要删除的订单或分箱", "err");
    return;
  }
  const orderBoxes = [...sel.orderNos].reduce((s, o) => s + (sel.orderBoxCount[o] || 0), 0);
  const totalBoxes = orderBoxes + sel.boxIds.size;
  $("#delSummary").innerHTML = `共删 <b>${totalBoxes}</b> 箱，确定吗？`;
  $("#delMask").style.display = "flex";
}

function closeDelModal() { $("#delMask").style.display = "none"; }

function updateSelectAllBtn() {
  const boxes = document.querySelectorAll(".ck-box");
  const allChecked = boxes.length > 0 && [...boxes].every(c => c.checked);
  const btn = $("#btnSelectAll");
  if (btn) btn.textContent = allChecked ? "☐ 取消全选" : "☑ 全选";
}

function bindDelete() {
  // 全选按钮：全选所有分箱（每行都勾上）；再次点击取消全选
  $("#btnSelectAll").addEventListener("click", () => {
    const boxes = document.querySelectorAll(".ck-box");
    const allChecked = boxes.length > 0 && [...boxes].every(c => c.checked);
    const next = !allChecked;
    boxes.forEach(c => { c.checked = next; });
    document.querySelectorAll(".ck-order").forEach(c => { c.checked = false; });
    updateSelectAllBtn();
    refreshDelBtn();
  });

  // 表格内勾选变化（事件委托）
  $("#tbody").addEventListener("change", (e) => {
    const t = e.target;
    if (t.classList.contains("ck-order")) {
      // 整单勾选 → 该订单下的分箱框同步取消（避免重复算）
      const ono = t.dataset.orderNo;
      document.querySelectorAll(".ck-box").forEach(c => { if (c.dataset.orderNo === ono) c.checked = false; });
      updateSelectAllBtn();
    }
    refreshDelBtn();
  });

  $("#btnBatchDel").addEventListener("click", openDelModal);
  $("#delClose").addEventListener("click", closeDelModal);
  $("#delCancel").addEventListener("click", closeDelModal);
  $("#delMask").addEventListener("click", (e) => { if (e.target === $("#delMask")) closeDelModal(); });

  $("#btnConfirmDel").addEventListener("click", async () => {
    const sel = collectSelection();
    if (sel.orderNos.size === 0 && sel.boxIds.size === 0) { closeDelModal(); return; }
    const payload = { order_nos: [...sel.orderNos], box_ids: [...sel.boxIds] };
    try {
      const r = await api("/api/inventory/delete", { method: "POST", body: JSON.stringify(payload) });
      toast(`删除完成：${r.deleted_orders} 个订单、${r.deleted_boxes} 箱`, "ok");
      closeDelModal();
      updateSelectAllBtn();
      await loadStats();
      loadItems();
    } catch (e) { toast(e.message, "err"); }
  });
}

// ---------------- 批量复制（订单号 / 分箱号） ----------------
async function copyCheckedOrders() {
  const sel = collectSelection();
  // 勾了整单 → 复制订单号；勾了分箱 → 复制分箱号；混合勾选 → 合并去重
  const orderNos = [...sel.orderNos];
  const boxNos = [];
  document.querySelectorAll(".ck-box:checked").forEach(c => {
    if (!sel.orderNos.has(c.dataset.orderNo) && c.dataset.boxNo) boxNos.push(c.dataset.boxNo);
  });
  const all = [...new Set([...orderNos, ...boxNos])];
  if (all.length === 0) { toast("请先勾选要复制的订单或分箱", "err"); return; }
  const text = all.join("\n");
  try {
    await navigator.clipboard.writeText(text);
    toast(`已复制 ${all.length} 个号`, "ok");
  } catch (e) {
    // fallback
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    document.body.removeChild(ta);
    toast(`已复制 ${all.length} 个号`, "ok");
  }
}

// ---------------- 编辑订单信息（整单 + 分箱明细） ----------------
let editOrderNo = "";  // 当前编辑的原订单号
let editDeletedBoxIds = [];  // 待删除的分箱 id

function calcBoxVolume(l, w, h) {
  const vol = (parseFloat(l) || 0) * (parseFloat(w) || 0) * (parseFloat(h) || 0) / 1_000_000;
  return Math.round(vol * 1000) / 1000;
}

function renderBoxEditRows(boxes) {
  const tbody = $("#editBoxTbody");
  if (!boxes.length) {
    tbody.innerHTML = '<tr><td colspan="7" style="color:var(--text-3);text-align:center;padding:10px;">暂无分箱，点击「新增分箱」添加</td></tr>';
    return;
  }
  let html = "";
  for (const b of boxes) {
    const vol = calcBoxVolume(b.length, b.width, b.height);
    html += `<tr data-box-id="${b.id || ""}">
      <td><input type="text" class="bf-boxno" value="${esc(b.box_no || "")}" placeholder="箱号"></td>
      <td><input type="number" class="bf-weight" value="${b.weight || ""}" step="0.01" placeholder="KG"></td>
      <td><input type="number" class="bf-length" value="${b.length || ""}" step="0.1" placeholder="CM"></td>
      <td><input type="number" class="bf-width"  value="${b.width  || ""}" step="0.1" placeholder="CM"></td>
      <td><input type="number" class="bf-height" value="${b.height || ""}" step="0.1" placeholder="CM"></td>
      <td class="box-vol">${vol}</td>
      <td><button class="del-box" title="删除此分箱">×</button></td>
    </tr>`;
  }
  tbody.innerHTML = html;
  // 绑定实时体积计算
  tbody.querySelectorAll("input.bf-length, input.bf-width, input.bf-height").forEach(inp => {
    inp.addEventListener("input", (e) => {
      const row = e.target.closest("tr");
      const l = row.querySelector(".bf-length").value;
      const w = row.querySelector(".bf-width").value;
      const h = row.querySelector(".bf-height").value;
      row.querySelector(".box-vol").textContent = calcBoxVolume(l, w, h);
    });
  });
  // 绑定删除
  tbody.querySelectorAll(".del-box").forEach(btn => {
    btn.addEventListener("click", (e) => {
      const row = e.target.closest("tr");
      const bid = row.dataset.boxId;
      if (bid) editDeletedBoxIds.push(parseInt(bid, 10));
      row.remove();
      // 如果删光了，显示空提示
      if (!tbody.querySelectorAll("tr[data-box-id]").length) {
        tbody.innerHTML = '<tr><td colspan="7" style="color:var(--text-3);text-align:center;padding:10px;">暂无分箱，点击「新增分箱」添加</td></tr>';
      }
    });
  });
}

function addBoxRow() {
  const tbody = $("#editBoxTbody");
  // 如果当前是空提示行，先清空
  if (tbody.querySelector("td[colspan]")) tbody.innerHTML = "";
  const tr = document.createElement("tr");
  tr.dataset.boxId = "";
  tr.innerHTML = `<td><input type="text" class="bf-boxno" value="" placeholder="箱号"></td>
    <td><input type="number" class="bf-weight" value="" step="0.01" placeholder="KG"></td>
    <td><input type="number" class="bf-length" value="" step="0.1" placeholder="CM"></td>
    <td><input type="number" class="bf-width"  value="" step="0.1" placeholder="CM"></td>
    <td><input type="number" class="bf-height" value="" step="0.1" placeholder="CM"></td>
    <td class="box-vol">0</td>
    <td><button class="del-box" title="删除此分箱">×</button></td>`;
  tbody.appendChild(tr);
  // 绑定体积计算
  tr.querySelectorAll("input.bf-length, input.bf-width, input.bf-height").forEach(inp => {
    inp.addEventListener("input", () => {
      const l = tr.querySelector(".bf-length").value;
      const w = tr.querySelector(".bf-width").value;
      const h = tr.querySelector(".bf-height").value;
      tr.querySelector(".box-vol").textContent = calcBoxVolume(l, w, h);
    });
  });
  // 绑定删除
  tr.querySelector(".del-box").addEventListener("click", () => {
    tr.remove();
    if (!tbody.querySelectorAll("tr[data-box-id]").length) {
      tbody.innerHTML = '<tr><td colspan="7" style="color:var(--text-3);text-align:center;padding:10px;">暂无分箱，点击「新增分箱」添加</td></tr>';
    }
  });
}

function openOrderEdit(orderNo) {
  const boxes = (state.items || []).filter(it => it.order_no === orderNo);
  if (!boxes.length) { toast("未找到该订单", "err"); return; }
  const b = boxes[0];
  editOrderNo = orderNo;
  editDeletedBoxIds = [];
  $("#editTitle").textContent = "✏️ 编辑订单信息";
  $("#fOrderNo").value = b.order_no || "";
  $("#fCustomerId").value = b.customer_id || "";
  $("#fPaymentTime").value = b.payment_time || "";
  $("#fRecipient").value = b.recipient || "";
  $("#fCountry").value = b.country || "";
  $("#fAddress").value = b.address || "";
  $("#fAddressSecond").value = b.recipient_address_second || "";
  $("#fPostcode").value = b.postcode || "";
  $("#fRouteName").value = b.route_name || "";
  $("#fRouteType").value = b.route_type || "sea";
  $("#fAttr").value = b.attr || "普货";
  $("#fRemark").value = b.warehouse_remark || "";
  $("#orderFields").style.display = "";
  $("#boxListArea").style.display = "";
  renderBoxEditRows(boxes);
  $("#editMask").style.display = "flex";
  loadOrderCompany(orderNo);
}

// ---------------- 编辑弹窗：收件人公司（只读，v15.0.36） ----------------
// 库存表里没有公司名这一列：打单时现算（海鸥单 = 公司名识别 + 附加地址，Excel 单 = 来源表），
// 所以问后端 —— 与打单同一条路径。异步：Excel 来源表第一次解析要几秒，别挡着弹窗。
// 只显示不提交：库存表里没有公司名这一列，saveEdit 不带它（要改公司名去海鸥 / 来源表）。
// v15.3.15 起**其余字段打单是读库存的**：保存后 core/order_sync.py 把收件人 / 邮编 / 门牌号 /
// 国家 / 箱信息推到货柜订单与末端打单的草稿，打单取数据时还会再盖一遍库存现值（已出单的单不动）
// —— 所以别再按「打单不读库存」来理解这个弹窗。
const SHIP_STATUS_LABEL = { draft: "草稿", submitted: "已提交", confirmed: "已确认", shipped: "已发货",
  delivered: "已送达", cancelled: "已取消", error: "异常" };

function orderCompanyHint(d) {
  if (!d.found) {
    if (d.source === "none") return { warn: true, text: "库存里没记来源表 —— 打单时才去上传目录里按单号找，这里不预先查" };
    if (d.source === "excel") return { warn: true, text: `来源表「${d.source_file}」里找不到这单（或文件已不在）—— 打单时会再去上传目录里找` };
    return { warn: true, text: "这单的海鸥数据读不出来（raw_json 缺失或损坏），打单会报「未找到来源 Excel」" };
  }
  const parts = [];
  let warn = false;
  if (d.source === "haiou") {
    if (!d.extra_known) {
      parts.push("海鸥：公司名识别；这单是 15.0.35 之前同步的，附加地址还没补（下一轮同步或补数脚本跑过才有）");
      warn = true;
    } else {
      parts.push(d.extra_address ? `海鸥：公司名识别 + 附加地址「${d.extra_address}」` : "海鸥：公司名识别（这单没有附加地址）");
    }
  } else {
    parts.push(`来源表「${d.source_file}」`);
  }
  const dr = d.draft;
  if (dr) {
    const st = SHIP_STATUS_LABEL[dr.status] || dr.status || "—";
    if (dr.locked) {
      parts.push(`打单系统里是「${st}」，那边的公司名是「${dr.company || "空"}」，不会再变`);
    } else if ((dr.company || "") !== (d.company || "")) {
      parts.push(`打单系统（${st}）里现在是「${dr.company || "空"}」—— 在本页勾上它再点一次「批量打单」才会更新`);
      warn = true;
    } else {
      parts.push(`与打单系统（${st}）一致`);
    }
  }
  return { warn, text: parts.join("；") };
}

async function loadOrderCompany(orderNo) {
  const inp = $("#fCompany"), hint = $("#fCompanyHint");
  inp.value = "";
  hint.className = "field-hint";
  hint.textContent = "读取中…";
  let d;
  try {
    d = await api(`/api/inventory/order-company?order_no=${encodeURIComponent(orderNo)}`);
  } catch (e) {
    if (editOrderNo !== orderNo) return;   // 已经关了弹窗 / 换了一单
    hint.className = "field-hint warn";
    hint.textContent = `读取失败：${e.message}`;
    return;
  }
  if (editOrderNo !== orderNo) return;
  const h = orderCompanyHint(d);
  inp.value = d.company || "";
  hint.className = h.warn ? "field-hint warn" : "field-hint";
  hint.textContent = h.text;
}

function closeEdit() {
  $("#editMask").style.display = "none";
  editOrderNo = "";
  editDeletedBoxIds = [];
}

function collectBoxRows() {
  const rows = document.querySelectorAll("#editBoxTbody tr[data-box-id]");
  const boxes = [];
  rows.forEach(row => {
    const boxNo = row.querySelector(".bf-boxno").value.trim();
    if (!boxNo) return;  // 跳过空箱号
    boxes.push({
      id: row.dataset.boxId ? parseInt(row.dataset.boxId, 10) : null,
      box_no: boxNo,
      weight: parseFloat(row.querySelector(".bf-weight").value) || 0,
      length: parseFloat(row.querySelector(".bf-length").value) || 0,
      width: parseFloat(row.querySelector(".bf-width").value) || 0,
      height: parseFloat(row.querySelector(".bf-height").value) || 0,
    });
  });
  return boxes;
}

// v15.3.6 分箱号同源：改了分箱号时，提示货柜订单 / 末端打单草稿里的同一箱也跟着改了
/* ---------- 订单详情同源的提示（v15.3.15） ----------
   库存这边一保存 / 一导入，就把收件人与箱信息推到「货柜订单」和「末端打单」的草稿上
   （后端 core/order_sync.py）。已出单的末端单不动 —— 那一份要跟承运商那边对得上，
   所以这里要把「几单跟着改了、几单因为已出单没动」说出来，不能让操作员以为改漏了。 */
function detailSyncNote(sync) {
  if (!sync) return "";
  const parts = [];
  const co = (sync.orders || []).filter(x => x && x.changed).length;
  const sp = (sync.ship123 || []).filter(x => x && x.changed).length;
  if (co) parts.push(`货柜订单 ${co} 单`);
  if (sp) parts.push(`末端打单 ${sp} 单`);
  let out = parts.length ? `；已同步到${parts.join("、")}` : "";
  if (sync.skipped_locked) out += `${out ? "，" : "；"}${sync.skipped_locked} 单已出单未改（以出单时那一份为准）`;
  return out;
}

function boxSyncNote(sync) {
  if (!sync || !sync.renamed) return "";
  const n = Object.keys(sync.renamed).length;
  if (!n) return "";
  const parts = [];
  if ((sync.container_orders || []).length) parts.push(`货柜订单 ${sync.container_orders.length} 单`);
  if ((sync.ship123_orders || []).length) parts.push(`末端打单 ${sync.ship123_orders.length} 单`);
  return `；改了 ${n} 个分箱号` + (parts.length ? `，已同步到${parts.join("、")}` : "");
}

async function saveEdit() {
  try {
    const boxes = collectBoxRows();
    if (boxes.length === 0) {
      toast("至少保留一个分箱", "err");
      return;
    }
    const payload = {
      old_order_no: editOrderNo,
      order_no: $("#fOrderNo").value.trim().toUpperCase(),
      customer_id: $("#fCustomerId").value.trim(),
      payment_time: $("#fPaymentTime").value.trim(),
      recipient: $("#fRecipient").value.trim(),
      country: $("#fCountry").value.trim(),
      address: $("#fAddress").value.trim(),
      postcode: $("#fPostcode").value.trim(),
      recipient_address_second: $("#fAddressSecond").value.trim(),
      route_name: $("#fRouteName").value.trim(),
      route_type: $("#fRouteType").value,
      attr: $("#fAttr").value,
      warehouse_remark: $("#fRemark").value.trim(),
      boxes: boxes,
      deleted_box_ids: editDeletedBoxIds,
    };
    const r = await api("/api/inventory/order", { method: "PUT", body: JSON.stringify(payload) });
    toast(`保存成功（${r.updated_boxes} 箱）` + boxSyncNote(r.box_sync) + detailSyncNote(r.detail_sync), "ok");
    closeEdit();
    loadItems();
    loadStats();
  } catch (e) {
    toast(e.message, "err");
  }
}

function bindEdit() {
  // 表格内点击 ✏️ 编辑按钮（事件委托）
  $("#tbody").addEventListener("click", (e) => {
    const oe = e.target.closest("[data-edit-order]");
    if (oe) { openOrderEdit(oe.dataset.editOrder); }
  });
  $("#editClose").addEventListener("click", closeEdit);
  $("#editCancel").addEventListener("click", closeEdit);
  $("#editMask").addEventListener("click", (e) => { if (e.target === $("#editMask")) closeEdit(); });
  $("#btnSaveEdit").addEventListener("click", saveEdit);
  $("#btnAddBoxRow").addEventListener("click", addBoxRow);
}

// ---------------- 批量打单 ----------------
let printPassedOrders = [];
let printFailedOrders = [];
// v15.0.31：收件信息与谷歌校验不一致、要人工逐项选的派送单（预览带 manual_confirm 才会有）
// 每项：{ order_no, xy_nos, recipient_name, country, fields:[{key,label,order,google,same}], diff, choice:{key:"order"|"google"}, ... }
let printConfirmOrders = [];

function openPrintModal() {
  const { orders, viaBoxes } = printSelection();
  if (orders.size === 0) { toast("请先勾选要打单的订单（整单）或分箱", "err"); return; }
  printPassedOrders = [];
  printFailedOrders = [];
  printConfirmOrders = [];
  const note = viaBoxes.size
    ? `<div class="small muted" style="margin-top:6px">其中 ${viaBoxes.size} 票是勾分箱带出来的：末端打单按整票出单，这些票的全部分箱会一起打。</div>`
    : "";
  $("#printOrderList").innerHTML = [...orders].map(o => `<span class="mono">${esc(o)}</span>`).join("、") + note;
  const box = $("#printPreviewBox");
  box.style.display = "none";
  box.innerHTML = "";
  $("#btnConfirmPrint").disabled = true;
  $("#printMask").style.display = "flex";
}

function closePrintModal() { $("#printMask").style.display = "none"; }

function renderPrintPreview(r) {
  const box = $("#printPreviewBox");
  box.style.display = "block";
  // 存完整校验结果（含纠错后地址 + 派送单覆盖的库存 XY 号），确认打单时回传复用
  printPassedOrders = (r.passed || []).map(p => ({
    order_no: p.order_no,                       // XYPD 主单号（末端打单按派送单整体出单）
    xy_nos: (p.xy_nos && p.xy_nos.length) ? p.xy_nos : [p.order_no],  // 该派送单下所有库存 XY 号
    postcode: p.postcode || "",
    address1: p.address1 || "",
    address2: p.address2 || "",
  }));
  // 缓存地址校验失败的订单（确认打单时一并写库到打单系统「异常」界面）
  printFailedOrders = (r.failed || []).map(f => ({ order_no: f.order_no, error: f.error || "" }));
  printConfirmOrders = (r.confirm || []).map(c => ({
    ...c,
    xy_nos: (c.xy_nos && c.xy_nos.length) ? c.xy_nos : [c.order_no],
    fields: c.fields || [],
    choice: {},
  }));
  const confirmCount = printConfirmOrders.length;
  let html = `<div class="del-summary">共 <b>${r.passed_count}</b> 单合格，`
    + (confirmCount ? `<b>${confirmCount}</b> 单需人工确认收件信息，` : "")
    + `<b>${r.failed_count}</b> 单异常</div>`;
  if (confirmCount) html += '<div class="ac-wrap" id="addrConfirmBox"></div>';
  if (r.passed && r.passed.length) {
    html += '<table><thead><tr><th>订单号</th><th>收货人</th><th>国家</th><th>城市</th><th>箱数</th></tr></thead><tbody>';
    for (const p of r.passed) {
      // 已出单的派送单：确认打单时后端会拒绝覆盖（防重复出单），这里先标出来
      const lockedTag = p.already_submitted ? ' <span class="warn-text">（已出单，将跳过）</span>' : '';
      html += `<tr><td class="mono">${esc(p.order_no)}${lockedTag}</td><td>${esc(p.recipient_name)}</td><td>${esc(p.country)}</td><td>${esc(p.city)}</td><td>${p.box_count}</td></tr>`;
    }
    html += "</tbody></table>";
  }
  if (r.already_submitted && r.already_submitted.length) {
    html += `<div class="warn-text" style="margin-top:10px">🚫 以下 <b>${r.already_submitted.length}</b> 单已在打单系统出单，确认打单时会<b>跳过不覆盖</b>（要改信息请先在打单系统删除草稿或移入草稿）：</div>`;
    html += '<table><thead><tr><th>订单号</th><th>当前状态</th></tr></thead><tbody>';
    for (const s of r.already_submitted) {
      html += `<tr><td class="mono">${esc(s.order_no)}</td><td>${esc(s.status)}</td></tr>`;
    }
    html += "</tbody></table>";
  }
  if (r.failed && r.failed.length) {
    html += '<div class="warn-text" style="margin-top:10px">⚠️ 异常订单（将导入打单系统「异常」界面）：</div>';
    html += '<table><thead><tr><th>订单号</th><th>原因</th></tr></thead><tbody>';
    for (const f of r.failed) {
      html += `<tr><td class="mono">${esc(f.order_no)}</td><td>${esc(f.error)}</td></tr>`;
    }
    html += "</tbody></table>";
  }
  if (r.no_geo && r.no_geo.length) {
    html += '<div class="warn-text" style="margin-top:10px">📍 以下订单地址未搜到经纬度（可在编辑弹窗「详细地址2」手动补）：</div>';
    html += '<table><thead><tr><th>订单号</th></tr></thead><tbody>';
    for (const g of r.no_geo) {
      html += `<tr><td class="mono">${esc(g.order_no)}</td></tr>`;
    }
    html += "</tbody></table>";
  }
  box.innerHTML = html;
  renderAddrConfirm();
  $("#btnConfirmPrint").disabled = ((r.passed_count || 0) + (r.failed_count || 0) + confirmCount) === 0;
}

/* ---- v15.0.31 收件信息人工确认 ----
   需求：「批量打单进行的预览校验收件信息时，若谷歌校验收件信息与从海鸥系统订单获取的客户信息不匹配，
   则显示由人工选择确认使用收件人信息（邮编、省、城市、门牌号、详细地址）」。
   每张不一致的派送单一张小表：五个字段 × 海鸥订单 / 谷歌校验；只有不一致的那几行要选，一致的照海鸥写。
   哪一边能不能选由服务端判（字段的 problems，与确认时的复查 confirmed_values_error 同一份规则），
   不合格的选项直接不让选。没选完的单确认时写进打单系统「异常」，原因里写明哪几项不一致。 */
function addrOptionProblem(f, side) { return ((f.problems || {})[side]) || ""; }

function acDiffFields(o) { return o.fields.filter(f => !f.same); }

// 没有能用的值：一致的行（照海鸥写）海鸥这边不合格，或不一致的行两边都不合格 —— 这单只能进「异常」
function acFieldStuck(f) {
  return f.same ? !!addrOptionProblem(f, "order") : !!(addrOptionProblem(f, "order") && addrOptionProblem(f, "google"));
}

function acStuck(o) { return o.fields.some(acFieldStuck); }

function acResolved(o) {
  return !acStuck(o) && acDiffFields(o).every(f => o.choice[f.key] === "order" || o.choice[f.key] === "google");
}

// 选定后的五个值：一致的照海鸥，不一致的按选的那边
function acValues(o) {
  const out = {};
  for (const f of o.fields) out[f.key] = (!f.same && o.choice[f.key] === "google") ? f.google : f.order;
  return out;
}

function acUnresolvedError(o) {
  const parts = acDiffFields(o).map(f => `${f.label}（海鸥 ${f.order || "空"} / 谷歌 ${f.google || "空"}）`);
  if (!acStuck(o)) return "收件信息与谷歌校验不一致、未人工确认：" + parts.join("；");
  const bad = o.fields.filter(acFieldStuck).map(f => addrOptionProblem(f, "order") || addrOptionProblem(f, "google"));
  return `收件信息与谷歌校验不一致、没有合格的值可选（${bad.join("；")}）：` + parts.join("；");
}

function renderAddrConfirm() {
  const wrap = $("#addrConfirmBox");
  if (!wrap) return;
  let html = `<div class="warn-text">🔍 以下 <b>${printConfirmOrders.length}</b> 单的收件信息与谷歌校验不一致，请逐项选择要用哪一边（标黄的行）；`
    + `没选完的单，确认后写进打单系统「异常」：</div>`;
  html += `<div class="ac-bulk"><button class="btn btn-ghost btn-sm" type="button" data-ac-all="order">全部用海鸥订单</button>`
    + `<button class="btn btn-ghost btn-sm" type="button" data-ac-all="google">全部用谷歌校验</button>`
    + `<span class="ac-left" id="acLeft"></span></div>`;
  printConfirmOrders.forEach((o, i) => {
    html += `<div class="ac-order" data-ac-i="${i}">`
      + `<div class="ac-head"><span class="mono">${esc(o.order_no)}</span>`
      + `<span class="ac-who">${esc(o.recipient_name || "")} · ${esc(o.country || o.country_code || "")}`
      + (o.xy_nos.length > 1 || o.xy_nos[0] !== o.order_no ? ` · 库存 ${o.xy_nos.map(esc).join("、")}` : "") + `</span>`
      + `<span class="ac-state"></span>`
      + `<span class="ac-picks"><button class="btn btn-ghost btn-sm" type="button" data-ac-pick="order">整单用海鸥</button>`
      + `<button class="btn btn-ghost btn-sm" type="button" data-ac-pick="google">整单用谷歌</button></span></div>`
      + `<div class="ac-geo">谷歌：${esc(o.google_formatted || "")}`
      + (o.google_precise ? "" : `（谷歌只定位到区域，${esc(o.location_type || "")}，参考价值有限）`) + `</div>`
      + `<table class="ac-table"><thead><tr><th class="col-field">字段</th><th class="col-order">海鸥订单</th><th class="col-google">谷歌校验</th></tr></thead><tbody>`;
    for (const f of o.fields) {
      if (f.same) {
        const tag = (f.order && f.google) ? '<span class="ac-ok">✓ 一致</span>' : "";
        const bad = addrOptionProblem(f, "order");
        html += `<tr class="ac-same"><td class="col-field">${esc(f.label)}</td>`
          + `<td class="col-order">${f.order ? esc(f.order) : '<span class="ac-empty">（空）</span>'}`
          + (bad ? `<span class="ac-why">${esc(bad)}</span>` : "") + `</td>`
          + `<td class="col-google">${f.google ? esc(f.google) : '<span class="ac-empty">—</span>'}${tag}</td></tr>`;
        continue;
      }
      html += `<tr class="ac-diff"><td class="col-field">${esc(f.label)}</td>`;
      for (const side of ["order", "google"]) {
        const why = addrOptionProblem(f, side);
        const checked = o.choice[f.key] === side ? " checked" : "";
        html += `<td class="col-${side}"><label class="${why ? "off" : ""}"${why ? ` title="${esc(why)}"` : ""}>`
          + `<input type="radio" name="ac-${i}-${f.key}" value="${side}" data-ac-i="${i}" data-ac-key="${f.key}"${checked}${why ? " disabled" : ""}>`
          + `<span>${f[side] ? esc(f[side]) : '<span class="ac-empty">（空）</span>'}`
          + `${why ? `<span class="ac-why">${esc(why)}，不能选</span>` : ""}</span></label></td>`;
      }
      html += `</tr>`;
    }
    html += `</tbody></table>`;
    if (o.check_error) html += `<div class="ac-note">原校验：${esc(o.check_error)}</div>`;
    html += `</div>`;
  });
  wrap.innerHTML = html;
  refreshAddrConfirmState();
}

// 只刷新状态（选中项由单选框自己保持，不重画整块）
function refreshAddrConfirmState() {
  let left = 0;
  printConfirmOrders.forEach((o, i) => {
    const card = document.querySelector(`#addrConfirmBox .ac-order[data-ac-i="${i}"]`);
    if (!card) return;
    const stuck = acStuck(o);
    const done = acResolved(o);
    if (!done) left += 1;
    card.classList.toggle("done", done);
    card.classList.toggle("stuck", stuck);
    const pending = acDiffFields(o).filter(f => !o.choice[f.key]).length;
    card.querySelector(".ac-state").textContent = stuck ? "没有合格的值可选，确认后进「异常」"
      : (done ? "已选定" : `待选择 ${pending} 项`);
  });
  const el = $("#acLeft");
  if (el) {
    el.textContent = left ? `还有 ${left} 单没选完` : "全部已选定";
    el.classList.toggle("done", !left);
  }
}

// side = "order" / "google"；不合硬限制的那边跳过（保持没选）
function acPickAll(o, side) {
  for (const f of acDiffFields(o)) {
    if (!addrOptionProblem(f, side)) o.choice[f.key] = side;
  }
}

function bindAddrConfirm() {
  const box = $("#printPreviewBox");
  box.addEventListener("change", (e) => {
    const t = e.target;
    if (!t.matches || !t.matches("input[type=radio][data-ac-key]")) return;
    const o = printConfirmOrders[Number(t.dataset.acI)];
    if (!o) return;
    o.choice[t.dataset.acKey] = t.value;
    refreshAddrConfirmState();
  });
  box.addEventListener("click", (e) => {
    const all = e.target.closest("[data-ac-all]");
    const one = e.target.closest("[data-ac-pick]");
    if (all) {
      printConfirmOrders.forEach(o => acPickAll(o, all.dataset.acAll));
    } else if (one) {
      const card = one.closest(".ac-order");
      const o = card && printConfirmOrders[Number(card.dataset.acI)];
      if (!o) return;
      acPickAll(o, one.dataset.acPick);
    } else {
      return;
    }
    renderAddrConfirm();
  });
}

function bindPrint() {
  $("#btnBatchPrint").addEventListener("click", openPrintModal);
  $("#printClose").addEventListener("click", closePrintModal);
  $("#printCancel").addEventListener("click", closePrintModal);
  $("#printMask").addEventListener("click", (e) => { if (e.target === $("#printMask")) closePrintModal(); });
  bindAddrConfirm();

  $("#btnPreviewPrint").addEventListener("click", async () => {
    const { orders } = printSelection();   // v15.3.20：勾分箱也算（取所属整票）
    if (orders.size === 0) { toast("请先勾选订单或分箱", "err"); return; }
    const btn = $("#btnPreviewPrint");
    const loading = $("#printLoading");
    const loadingText = $("#printLoadingText");
    btn.disabled = true;
    loading.style.display = "inline-flex";
    loadingText.textContent = "正在校验订单数据，请稍候…";
    const warnTimer = setTimeout(() => { loadingText.textContent = "校验耗时较长，仍在处理中，请勿关闭窗口…"; }, 20000);
    try {
      // manual_confirm：海鸥单的收件信息与谷歌校验不一致时交给人选（v15.0.31，只有这个入口传）
      const r = await api("/api/inventory/preview-print", { method: "POST", body: JSON.stringify({ order_nos: [...orders], manual_confirm: true }), timeout: 120000 });
      renderPrintPreview(r);
    } catch (e) {
      const msg = e.name === "AbortError" ? "校验超时（120秒），请减少勾选数量后重试" : e.message;
      toast(msg, "err");
    } finally {
      clearTimeout(warnTimer);
      btn.disabled = false;
      loading.style.display = "none";
    }
  });

  $("#btnConfirmPrint").addEventListener("click", async () => {
    if (!printPassedOrders.length && !printFailedOrders.length && !printConfirmOrders.length) { toast("没有可处理的订单", "err"); return; }
    // v15.0.31：人工确认收件信息 —— 选完的按选定值写草稿，没选完 / 两边都不合格的写进「异常」
    const confirmed = printConfirmOrders.filter(acResolved);
    const unconfirmed = printConfirmOrders.filter(o => !acResolved(o));
    if (unconfirmed.length && !confirm(`还有 ${unconfirmed.length} 单的收件信息没选完（或没有合格的值可选）：\n确认后这些单写进打单系统「异常」，原因里写明哪几项与谷歌不一致，可在打单系统里改。\n\n继续吗？`)) return;
    const btn = $("#btnConfirmPrint");
    const originalText = btn.textContent;
    btn.disabled = true;
    btn.textContent = "⏳ 正在写入草稿…";
    try {
      const r = await api("/api/inventory/print", {
        method: "POST",
        body: JSON.stringify({
          // 后端用库存 XY 号找来源 Excel 并标记已打单；preview_passed 提供 XYPD 主单号及纠错地址
          order_nos: [...new Set([...printPassedOrders, ...confirmed].flatMap(o => o.xy_nos))],
          preview_passed: [
            ...printPassedOrders.map(o => ({
              order_no: o.order_no,
              postcode: o.postcode,
              address1: o.address1,
              address2: o.address2,
            })),
            // 人工选定的五项（manual=true：省 / 城市也用选定的）；choices 只用来记日志
            ...confirmed.map(o => ({ order_no: o.order_no, manual: true, ...acValues(o), choices: { ...o.choice } })),
          ],
          // 地址校验失败的订单：一并写库到打单系统「异常」界面
          failed_orders: [
            ...printFailedOrders.map(f => ({ order_no: f.order_no, error: f.error })),
            ...unconfirmed.flatMap(o => o.xy_nos.map(x => ({ order_no: x, error: acUnresolvedError(o) }))),
          ],
        }),
        timeout: 60000,
      });
      let msg = `打单完成：新建 ${r.created} 单，更新 ${r.updated} 单`;
      if (r.error_created) msg += `；异常 ${r.error_created} 单已导入异常界面`;
      // 已出单被跳过的单必须说出来，否则操作员会以为这几单也重新打了
      if (r.skipped_count) msg += `；已出单跳过 ${r.skipped_count} 单`;
      if (r.failed && r.failed.length) msg += `；失败 ${r.failed.length} 单`;
      msg += `；已标记 ${r.marked_boxes} 箱`;
      toast(msg, r.skipped_count ? "err" : "ok");
      closePrintModal();
      await loadStats();
      loadItems();
    } catch (e) {
      const msg = e.name === "AbortError" ? "写入超时（60秒），请重试" : e.message;
      toast(msg, "err");
    } finally {
      btn.disabled = false;
      btn.textContent = originalText;
    }
  });
}

// ---------------- 线路名称列：点击属性标签切换普货/敏感 ----------------
function bindToggleAttr() {
  $("#tbody").addEventListener("click", async (e) => {
    const el = e.target.closest("[data-toggle-attr]");
    if (!el) return;
    const ono = el.dataset.toggleAttr;
    try {
      const r = await api("/api/inventory/toggle-attr", { method: "POST", body: JSON.stringify({ order_no: ono }) });
      toast(`已切换为「${r.attr}」（${r.updated} 箱）`, "ok");
      loadStats();   // 属性影响统计卡片（西葡普货/敏感+其他/空运）
      loadItems();
    } catch (err) {
      toast(err.message, "err");
    }
  });
}

// ---------------- 日期范围选择器（点表头弹出，双月历，精确到年月日） ----------------
const DR = {
  open: null,        // 'batch' | 'pay' | null
  view: null,        // 左月历显示的年月（Date，当月1号）
  start: null,       // 临时开始日期 'YYYY-MM-DD'
  end: null,         // 临时结束日期 'YYYY-MM-DD'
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
  updateDrText();
}

function updateDrText() {
  const el = $("#drRangeText");
  if (!DR.start && !DR.end) { el.textContent = "请选择开始日期"; return; }
  if (DR.start && !DR.end) { el.textContent = `已选开始：${DR.start}，请选择结束日期（再点同一天 = 当天）`; return; }
  if (DR.start === DR.end) { el.textContent = `当天：${DR.start}`; return; }
  el.textContent = `${DR.start} ~ ${DR.end}`;
}

function openDateRange(column) {
  DR.open = column;
  if (column === "batch") { DR.start = state.batch_from || null; DR.end = state.batch_to || null; }
  else { DR.start = state.pay_from || null; DR.end = state.pay_to || null; }
  const base = DR.start ? new Date(DR.start + "T00:00:00") : new Date();
  DR.view = new Date(base.getFullYear(), base.getMonth(), 1);
  const head = column === "batch" ? $("#batchDateHead") : $("#payDateHead");
  const rect = head.getBoundingClientRect();
  const pop = $("#dateRangePop");
  pop.style.display = "block";
  pop.style.top = (rect.bottom + 4) + "px";
  pop.style.left = Math.min(Math.max(8, rect.left), window.innerWidth - 540) + "px";
  renderDateRange();
}

function closeDateRange() {
  DR.open = null;
  $("#dateRangePop").style.display = "none";
}

function onDrDayClick(key) {
  DR._suppressClose = true;  // 内部点击（重写日历会销毁被点 cell，防止误判为点击外部）
  if (!DR.start || DR.end) {
    // 开始新一轮选择
    DR.start = key; DR.end = null;
  } else {
    if (key < DR.start) { DR.end = DR.start; DR.start = key; }
    else if (key === DR.start) { DR.end = key; } // 再点同一天 → 结束=开始（单天）
    else DR.end = key;
  }
  renderDateRange();
}

function applyDateRange() {
  if (DR.open === "batch") {
    state.batch_from = DR.start || "";
    state.batch_to = DR.end || "";
  } else if (DR.open === "pay") {
    state.pay_from = DR.start || "";
    state.pay_to = DR.end || "";
  }
  updateDateLabels();
  closeDateRange();
  loadItems();
}

function clearDateRange() {
  if (DR.open === "batch") { state.batch_from = ""; state.batch_to = ""; }
  else if (DR.open === "pay") { state.pay_from = ""; state.pay_to = ""; }
  DR.start = null; DR.end = null;
  updateDateLabels();
  closeDateRange();
  loadItems();
}

function updateDateLabels() {
  renderDateLabel("batch", "batchDateLabel", state.batch_from, state.batch_to);
  renderDateLabel("pay", "payDateLabel", state.pay_from, state.pay_to);
}

function renderDateLabel(col, labelId, from, to) {
  const el = $("#" + labelId);
  if (!el) return;
  if (!from && !to) { el.classList.add("empty"); el.innerHTML = ""; return; }
  el.classList.remove("empty");
  const txt = (from && to && from === to)
    ? from                              // 单天：只显示一个日期
    : (from || "最早") + " ~ " + (to || "最晚");
  el.innerHTML = `${esc(txt)}<span class="x" data-clear-date="${col}">×</span>`;
}

function bindDateRange() {
  $("#batchDateHead").addEventListener("click", () => openDateRange("batch"));
  $("#payDateHead").addEventListener("click", () => openDateRange("pay"));

  $("#drPrev").addEventListener("click", () => { DR.view = new Date(DR.view.getFullYear(), DR.view.getMonth() - 1, 1); renderDateRange(); });
  $("#drNext").addEventListener("click", () => { DR.view = new Date(DR.view.getFullYear(), DR.view.getMonth() + 1, 1); renderDateRange(); });

  $("#drDays1").addEventListener("click", (e) => { const d = e.target.closest(".dr-day"); if (d && d.dataset.date) onDrDayClick(d.dataset.date); });
  $("#drDays2").addEventListener("click", (e) => { const d = e.target.closest(".dr-day"); if (d && d.dataset.date) onDrDayClick(d.dataset.date); });

  $("#drConfirm").addEventListener("click", applyDateRange);
  $("#drClear").addEventListener("click", clearDateRange);

  // 点击弹层外部关闭
  document.addEventListener("click", (e) => {
    if (DR._suppressClose) { DR._suppressClose = false; return; }
    if (DR.open && !e.target.closest("#dateRangePop") && !e.target.closest(".date-col-head")) closeDateRange();
  });

  // 表头 label 上的 × 清除
  document.addEventListener("click", (e) => {
    const x = e.target.closest("[data-clear-date]");
    if (!x) return;
    const col = x.dataset.clearDate;
    if (col === "batch") { state.batch_from = ""; state.batch_to = ""; }
    else if (col === "pay") { state.pay_from = ""; state.pay_to = ""; }
    updateDateLabels();
    loadItems();
  });
}

/* ---------------- 状态列：按「所属仓库」筛选（v15.3.20）----------------
   需求：「在库存管理页面，可在订单列表的状态列筛选所属仓库」。
   状态格里本来就印着仓库徽标（stockStatusBadge），所以筛选挂在「状态」表头上，
   交互照日期列那套：点表头弹层、选一项、表头出现带「×」的标签。
   值由服务端判定（warehouses._resolve：人工指定优先、其次自动判定、整票一起判），
   前端只负责把选中的值作为 stock_warehouse 传给 /api/inventory/items ——
   所以统计栏、全选、X-Total-Count 全都跟着筛选后的集合走。 */
const STOCK_WH_OPTIONS = ["青田仓", "新疆仓", "深圳仓"];
const STOCK_WH_NONE = "none";

function stockWhText(value) {
  return value === STOCK_WH_NONE ? "未判定" : value;
}

function updateStockWhLabel() {
  const el = $("#stockWhLabel");
  if (!el) return;
  const value = state.stock_warehouse;
  if (!value) { el.classList.add("empty"); el.innerHTML = ""; return; }
  el.classList.remove("empty");
  el.innerHTML = `${esc(stockWhText(value))}<span class="x" data-clear-stock-wh="1" title="清除所属仓库筛选">×</span>`;
}

function renderStockWhOptions() {
  const pop = $("#stockWhPop");
  if (!pop) return;
  pop.querySelectorAll(".wh-opt").forEach(btn => {
    btn.classList.toggle("active", (btn.dataset.wh || "") === (state.stock_warehouse || ""));
  });
}

function openStockWhPop() {
  const head = $("#stockWhHead");
  const pop = $("#stockWhPop");
  if (!head || !pop) return;
  const rect = head.getBoundingClientRect();
  renderStockWhOptions();
  pop.style.display = "block";
  // 弹层是 fixed：靠表头右对齐，再夹回视口里（窄屏下不跑出右边）
  const width = pop.offsetWidth || 150;
  pop.style.top = (rect.bottom + 4) + "px";
  pop.style.left = Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - width - 8)) + "px";
}

function closeStockWhPop() {
  const pop = $("#stockWhPop");
  if (pop) pop.style.display = "none";
}

function stockWhPopOpen() {
  const pop = $("#stockWhPop");
  return !!pop && pop.style.display !== "none";
}

function setStockWarehouse(value) {
  state.stock_warehouse = value || "";
  updateStockWhLabel();
  renderFilterChips();      // 「全部」胶囊的高亮跟着走
  closeStockWhPop();
  loadItems();
}

function bindStockWarehouseFilter() {
  const head = $("#stockWhHead");
  const pop = $("#stockWhPop");
  if (!head || !pop) return;   // 老 index.html / 被覆盖过：不绑就是不绑，别把 init 打断
  head.addEventListener("click", (e) => {
    if (e.target.closest("[data-clear-stock-wh]")) return;   // 点标签上的 × 不开弹层
    if (stockWhPopOpen()) closeStockWhPop(); else openStockWhPop();
  });
  pop.addEventListener("click", (e) => {
    const btn = e.target.closest(".wh-opt");
    if (!btn) return;
    setStockWarehouse(btn.dataset.wh || "");
  });
  document.addEventListener("click", (e) => {
    if (!stockWhPopOpen()) return;
    if (e.target.closest("#stockWhPop") || e.target.closest("#stockWhHead")) return;
    closeStockWhPop();
  });
  document.addEventListener("click", (e) => {
    if (!e.target.closest("[data-clear-stock-wh]")) return;
    setStockWarehouse("");
  });
  updateStockWhLabel();
}

// ---------------- 组柜单（卡片一键组柜） ----------------
const GROUP_LABEL = { es_pt: "西葡普货", other: "敏感+其他普货", air: "特快空运", truck_economy: "卡航+经济空运" };
let groupCategory = "";
let groupItems = new Map();  // order_no -> 摘要 item

function groupRoute(item) {
  return routeDisplay(item);
}

function calcGroupStats() {
  let oversize = 0, normal = 0, volume = 0;
  for (const it of groupItems.values()) {
    oversize += it.oversize_box_count || 0;
    normal += it.normal_box_count || 0;
    volume += it.total_volume || 0;
  }
  return { oversize, normal, volume: Math.round(volume * 1000) / 1000 };
}

// 柜子属性（普/敏，组柜出库接口必填）。v15.0.29 新增：组柜单原来根本不传 attr，年份补上之后照样被拒「请选择属性（普/敏）」。
// 按组柜单里订单的多数预选（平票取普货，与「组柜出库」弹窗默认一致）；操作员手动改过就不再跟着变
function syncGroupAttr() {
  const sel = $("#gpAttr");
  if (sel.dataset.manual) return;
  let sensitive = 0;
  for (const it of groupItems.values()) if (it.attr === "敏感") sensitive++;
  sel.value = sensitive * 2 > groupItems.size ? "敏" : "普";
}

function renderGroupPanel() {
  const s = calcGroupStats();
  $("#gpOversize").textContent = s.oversize;
  $("#gpNormal").textContent = s.normal;
  $("#gpVolume").textContent = s.volume;
  syncGroupAttr();
  const list = $("#gpList");
  if (!groupItems.size) {
    list.innerHTML = '<div class="gp-empty">组柜单为空，勾选订单点「加入组柜单」或粘贴订单号添加</div>';
  } else {
    let html = "";
    for (const it of groupItems.values()) {
      html += `<div class="gp-row">
        <span class="ono" title="${esc(it.order_no)}">${esc(it.order_no)}</span>
        <span class="boxes">${it.box_count}箱</span>
        <span class="route">${esc(groupRoute(it))}</span>
        <button class="del" data-gp-del="${esc(it.order_no)}" title="移除">×</button>
      </div>`;
    }
    list.innerHTML = html;
  }
  placeGroupPanel();
}

// 面板默认在屏幕正中（CSS：inset 0 + margin auto，跟着视口自己居中）。
// v15.0.30：原来（15.0.29）是按实际大小算出右下角的 left/top；现在只管拖开过的面板 ——
// 拖过的位置保留，只把超出视口的部分收回来（窗口缩小、整柜多一行装箱单时提交按钮不出屏幕）
function placeGroupPanel() {
  const panel = $("#groupPanel");
  if (panel.style.display === "none" || !panel.classList.contains("gp-dragged")) return;
  const m = 12;
  const r = panel.getBoundingClientRect();
  panel.style.left = Math.max(m, Math.min(r.left, window.innerWidth - r.width - m)) + "px";
  panel.style.top = Math.max(m, Math.min(r.top, window.innerHeight - r.height - m)) + "px";
}

// 打开组柜单的两个入口（统计卡「组柜出库」、工具栏「➕ 加入组柜单」）都走这里。
// v15.0.29：原来「加入组柜单」只把面板显示出来、不填出库年份 —— 年份下拉是空的、选不了，
// 提交时 out_year 为空，被服务端以「请填写完整的出库时间（年/月/日）」拒掉
function showGroupPanel(title) {
  const panel = $("#groupPanel");
  if (panel.style.display === "none") {   // 从关着到打开：回到正中（上次拖开的位置不留）
    panel.classList.remove("gp-dragged");
    panel.style.left = panel.style.top = "";
  }
  $("#gpTitle").textContent = title;
  panel.style.display = "flex";
  $("#gpPackingRow").style.display = $("#gpContainerType").value === "整柜" ? "" : "none";
  fillYearOptions($("#gpYear"));
  placeGroupPanel();
}

function openGroupPanel(category) {
  groupCategory = category || "";
  $("#gpPackingFile").value = "";
  delete $("#gpAttr").dataset.manual;   // 换了一批单，属性重新按多数预选
  showGroupPanel("🚚 组柜单" + (GROUP_LABEL[category] ? " · " + GROUP_LABEL[category] : ""));
  api(`/api/inventory/group-summary?category=${category}`)
    .then(items => {
      groupItems.clear();
      for (const it of items) groupItems.set(it.order_no, it);
      renderGroupPanel();
    })
    .catch(e => toast(e.message, "err"));
}

function closeGroupPanel() { $("#groupPanel").style.display = "none"; }

async function addOrdersToGroup(orderNos) {
  if (!orderNos || !orderNos.length) { toast("没有可加入的订单", "err"); return; }
  const q = "order_nos=" + encodeURIComponent(orderNos.join(","));
  try {
    const items = await api(`/api/inventory/group-summary?${q}`);
    let added = 0;
    for (const it of items) {
      if (!groupItems.has(it.order_no)) added++;
      groupItems.set(it.order_no, it);
    }
    renderGroupPanel();
    toast(`已加入 ${added} 单（组柜单共 ${groupItems.size} 单）`, "ok");
  } catch (e) {
    toast(e.message, "err");
  }
}

function addCheckedToGroup() {
  const sel = collectSelection();
  if (sel.orderNos.size === 0) { toast("请先勾选要加入组柜单的订单", "err"); return; }
  if ($("#groupPanel").style.display === "none") {
    groupCategory = "";
    showGroupPanel("🚚 组柜单");
  }
  addOrdersToGroup([...sel.orderNos]);
}

async function addPasteToGroup() {
  const raw = $("#gpPaste").value;
  const parts = raw.split(/[\s,;，；、\n]+/).map(s => s.trim()).filter(Boolean);
  if (!parts.length) { toast("请粘贴订单号", "err"); return; }
  await addOrdersToGroup(parts);
  $("#gpPaste").value = "";
}

// v15.0.28：组柜出库后后台给出库订单建草稿 + 试算（还没打单的才建、没算出价的才算）——
// 告诉操作员去哪看进度，免得以为「组完柜还得自己一单单去打单」
function precalcNote(r) {
  return (r && r.precalc_orders)
    ? `；后台正在为 ${r.precalc_orders} 单建打单草稿并试算运费（货柜详情「打单状态」列可看进度）`
    : "";
}

async function confirmGroupLoad() {
  if (!groupItems.size) { toast("组柜单为空", "err"); return; }
  const containerNo = $("#gpContainerNo").value.trim();
  if (!containerNo) { toast("请填写柜号", "err"); return; }
  const containerType = $("#gpContainerType").value;
  const customerId = $("#gpCustomerId").value.trim();
  const outYear = parseInt($("#gpYear").value, 10) || null;
  const outMonth = parseInt($("#gpMonth").value, 10) || null;
  const outDay = parseInt($("#gpDay").value, 10) || null;
  if (!outYear || !outMonth || !outDay) { toast("请填写完整的出库时间（年/月/日）", "err"); return; }
  if (containerType === "整柜" && !customerId) { toast("整柜必须填写客户ID号", "err"); return; }
  if (containerType === "整柜") {
    const file = $("#gpPackingFile").files[0];
    if (!file) { toast("整柜必须上传装箱单（Excel / PDF）", "err"); return; }
  }
  const orderNos = [...groupItems.keys()];
  const btn = $("#gpConfirm");
  btn.disabled = true;
  btn.textContent = "⏳ 组柜中…";
  try {
    const fd = new FormData();
    fd.append("order_nos", orderNos.join(","));
    fd.append("container_no", containerNo);
    fd.append("container_type", containerType);
    fd.append("attr", $("#gpAttr").value);
    fd.append("customer_id", customerId);
    fd.append("out_year", String(outYear));
    fd.append("out_month", String(outMonth));
    fd.append("out_day", String(outDay));
    if (containerType === "整柜") {
      fd.append("packing_file", $("#gpPackingFile").files[0]);
    }
    const r = await api("/api/inventory/group-load", { method: "POST", body: fd });
    toast(`组柜完成：${r.container_no} 写入 ${r.created_orders} 单，标记 ${r.marked_boxes} 箱` + precalcNote(r), "ok");
    groupItems.clear();
    delete $("#gpAttr").dataset.manual;
    renderGroupPanel();
    $("#gpContainerNo").value = "";
    $("#gpPackingFile").value = "";
    closeGroupPanel();
    await loadStats();
    loadItems();
  } catch (e) {
    toast(e.message, "err");
  } finally {
    btn.disabled = false;
    btn.textContent = "🚚 组柜出库";
  }
}

function bindGroupDrag() {
  const head = $("#gpHead");
  const panel = $("#groupPanel");
  let dragging = false, offX = 0, offY = 0;
  head.addEventListener("mousedown", (e) => {
    if (e.target.closest(".gp-close")) return;   // 点 × 是关面板，不是拖
    dragging = true;
    const rect = panel.getBoundingClientRect();
    offX = e.clientX - rect.left;
    offY = e.clientY - rect.top;
    // 从「居中」切到 left/top：先钉在原地，拖的时候不跳
    panel.style.left = rect.left + "px";
    panel.style.top = rect.top + "px";
    panel.classList.add("gp-dragged");
    e.preventDefault();
  });
  document.addEventListener("mousemove", (e) => {
    if (!dragging) return;
    panel.style.left = Math.max(0, Math.min(window.innerWidth - 80, e.clientX - offX)) + "px";
    panel.style.top = Math.max(0, Math.min(window.innerHeight - 60, e.clientY - offY)) + "px";
  });
  document.addEventListener("mouseup", () => { dragging = false; });
}

function bindGroup() {
  document.querySelectorAll(".stat-group-btn").forEach(btn => {
    btn.addEventListener("click", () => openGroupPanel(btn.dataset.category));
  });
  $("#btnAddToGroup").addEventListener("click", addCheckedToGroup);
  $("#gpAddPaste").addEventListener("click", addPasteToGroup);
  $("#gpClose").addEventListener("click", closeGroupPanel);
  $("#gpConfirm").addEventListener("click", confirmGroupLoad);
  // 悬浮组柜单：整柜显示装箱单上传区
  $("#gpContainerType").addEventListener("change", () => {
    const isFull = $("#gpContainerType").value === "整柜";
    $("#gpPackingRow").style.display = isFull ? "" : "none";
    if (!isFull) $("#gpPackingFile").value = "";
    // v15.0.30：面板高度是定值，多出的这一行由订单列表让出来，不用再重新摆位
  });
  // 属性手动改过就记下来，之后加单不再按多数覆盖（系统预选 ≠ 人工选定）
  $("#gpAttr").addEventListener("change", () => { $("#gpAttr").dataset.manual = "1"; });
  window.addEventListener("resize", placeGroupPanel);
  $("#gpList").addEventListener("click", (e) => {
    const del = e.target.closest("[data-gp-del]");
    if (!del) return;
    groupItems.delete(del.dataset.gpDel);
    renderGroupPanel();
  });
  $("#gpPaste").addEventListener("keydown", (e) => { if (e.ctrlKey && e.key === "Enter") addPasteToGroup(); });
  bindGroupDrag();
}

// ---------------- 多项精确搜索弹窗 ----------------
const SEARCH_TYPE_LABEL = { order_nos: "订单号", recipient: "收货人", country: "国家" };

function updateActiveSearchTags() {
  const box = $("#activeSearchTags");
  const tags = [];
  if (state.order_nos) {
    const vals = state.order_nos.split(/[\s,;，；、\n]+/).filter(Boolean);
    const txt = vals.length > 2 ? `订单号: ${vals.slice(0,2).join(",")}…(${vals.length})` : `订单号: ${vals.join(",")}`;
    tags.push(`<span class="chip active" style="cursor:pointer" data-clear="order_nos" title="清除">${esc(txt)} ×</span>`);
  }
  if (state.recipient) {
    tags.push(`<span class="chip active" style="cursor:pointer" data-clear="recipient" title="清除">收货人: ${esc(state.recipient)} ×</span>`);
  }
  if (state.country) {
    const vals = state.country.split(/[\s,;，；、\n]+/).filter(Boolean);
    const txt = vals.length > 2 ? `国家: ${vals.slice(0,2).join(",")}…(${vals.length})` : `国家: ${vals.join(",")}`;
    tags.push(`<span class="chip active" style="cursor:pointer" data-clear="country" title="清除">${esc(txt)} ×</span>`);
  }
  box.innerHTML = tags.join("");
  box.querySelectorAll("[data-clear]").forEach(el => {
    el.addEventListener("click", () => {
      state[el.dataset.clear] = "";
      updateActiveSearchTags();
      loadItems();
    });
  });
}

function openSearchModal() {
  $("#searchMask").style.display = "flex";
  // 根据当前有值的状态默认选中类型
  if (state.order_nos) $("#searchType").value = "order_nos";
  else if (state.recipient) $("#searchType").value = "recipient";
  else if (state.country) $("#searchType").value = "country";
  else $("#searchType").value = "order_nos";
  syncSearchInput();
  $("#searchInput").focus();
}

function closeSearchModal() { $("#searchMask").style.display = "none"; }

function syncSearchInput() {
  const type = $("#searchType").value;
  $("#searchInput").value = state[type] || "";
}

function doSearch() {
  const type = $("#searchType").value;
  const raw = $("#searchInput").value.trim();
  // 清除其他搜索类型的值（互斥：一次只搜一种）
  state.order_nos = "";
  state.recipient = "";
  state.country = "";
  state[type] = raw;
  updateActiveSearchTags();
  closeSearchModal();
  loadItems();
}

function bindMultiSearch() {
  $("#btnOpenSearch").addEventListener("click", openSearchModal);
  $("#searchClose").addEventListener("click", closeSearchModal);
  $("#searchCancel").addEventListener("click", closeSearchModal);
  $("#searchMask").addEventListener("click", (e) => { if (e.target === $("#searchMask")) closeSearchModal(); });
  $("#searchType").addEventListener("change", syncSearchInput);
  $("#btnDoSearch").addEventListener("click", doSearch);
  // Ctrl+Enter 快捷搜索
  $("#searchInput").addEventListener("keydown", (e) => { if (e.ctrlKey && e.key === "Enter") doSearch(); });
}

// ---------------- 启动 ----------------
/* ---------------- 代理商（v15.0.7 起本页弹窗；v15.2.2 起只剩筛选）----------------
   代理商的新增 / 编辑 / 删除与账单资料（Logo / 英文全称 / 对公账户 / 收款码）从 v15.2.2 起在
   侧边导航「代理商管理」页（/agents，static/agents/app.js）里管，和同行公司 / 账号放在一起。
   本页只保留筛选栏的「代理商」下拉：选项来自 /api/agents。 */
let AGENTS = [];
// v15.2.0（OMS_demo 合入）：筛选栏的「代理商」下拉 —— 选项来自 /api/agents，与代理商弹窗共用 AGENTS
function renderInventoryAgentFilter() {
  const select = $("#inventoryAgentFilter");
  if (!select) return;
  const removed = state.agent_id && !AGENTS.some(agent => String(agent.id) === state.agent_id);
  if (removed) state.agent_id = "";
  select.replaceChildren(new Option("全部代理商", ""), ...AGENTS.map(agent => new Option(agent.display_name || agent.full_name || agent.short_name || String(agent.id), String(agent.id))));
  select.value = state.agent_id;
  if (removed) { renderFilterChips(); loadItems(); }
}

async function loadInventoryAgents() {
  try { AGENTS = await api("/api/agents"); renderInventoryAgentFilter(); }
  catch (error) { toast("代理商筛选加载失败：" + error.message, "err"); }
}


async function init() {
  initTheme();
  const ok = await checkLogin();
  if (!ok) return;

  renderFilterChips();
  bindFilterChips();
  bindDateRange();
  bindStockWarehouseFilter();   // v15.3.20：状态列的「所属仓库」筛选
  bindGroup();
  // v15.2.0：代理商筛选（下拉改了就重拉列表；导出也带上）
  $("#inventoryAgentFilter").addEventListener("change", event => { state.agent_id = event.target.value; renderFilterChips(); loadItems(); });
  await loadInventoryAgents();

  $("#btnRefresh").addEventListener("click", async () => { await loadStats(); await syncPrintedStatus(); loadItems(); });

  // v15.0.2：手动触发海鸥同步 + 失败时把自检结果一起说清楚。
  // 为什么要有：同步平时只在每天 17:30 跑，界面上原来没有入口；
  // 而「token 过期 / 上游不可达 / 起始日期过滤 / 压根还没跑过」这几种原因
  // 在界面上长得一模一样，所以失败时顺手拉一次 /haiyou-sync/status 把原因摆出来。
  const btnHaiou = $("#btnHaiouSync");
  if (btnHaiou) btnHaiou.addEventListener("click", async () => {
    if (!confirm("立刻从海鸥拉取「待发货」订单并同步到库存？\n\n增量去重，已有的会刷新；同时会清理海鸥已作废的订单（有熔断保护）。")) return;
    const old = btnHaiou.textContent;
    btnHaiou.disabled = true;
    btnHaiou.textContent = "同步中…";
    try {
      const r = await api("/api/inventory/haiyou-sync", { method: "POST", body: "{}" });
      const cl = r.cleanup && r.cleanup.removed ? r.cleanup.removed.length : 0;
      const agentHits = Object.entries(r.agent_hits || {})
        .map(([pfx, n]) => `${pfx} ${n} 单`).join("、");
      toast(`海鸥同步完成：拉取 ${r.fetched} 单 / ${r.rows} 箱，新增 ${r.inserted}、更新 ${r.updated}、跳过 ${r.skipped}`
            + (r.binding && r.binding.bound ? `，绑定轨迹 ${r.binding.bound} 单` : "")
            + (cl ? `，清理作废 ${cl} 单` : "")
            // v15.0.9：把「按群昵称认到的代理商」报出来 —— 不报的话，这条规则
            // 到底生效没有，运维在界面上完全看不出来（只能去翻 docker logs）。
            + (agentHits ? `，代理商 ${agentHits}` : "")
            + (r.renumbered ? `（其中 ${r.renumbered} 单换了单号前缀）` : ""), "ok");
      await loadStats();
      loadItems();
    } catch (e) {
      toast("海鸥同步失败：" + e.message, "err");
      // 失败时把自检结果打到控制台 —— 线上排查第一手材料
      try {
        const s = await api("/api/inventory/haiyou-sync/status");
        console.warn("[海鸥同步自检]", s);
        const up = s.upstream || {};
        if (!up.token_configured) toast("原因：config.json 里没有 haiou_token", "err");
        else if (!up.reachable) toast("原因：连不上海鸥接口 —— " + (up.error || ""), "err");
        else if (up.http_status && up.http_status !== 200)
          toast(`原因：海鸥返回 HTTP ${up.http_status} —— 多半是 token 过期，需重新登录刷新 haiou_token`, "err");
      } catch (_) { /* 自检也失败就算了，上面的报错已经给出来了 */ }
    } finally {
      btnHaiou.disabled = false;
      btnHaiou.textContent = old;
    }
  });
  // v15.3.7：勾选后只导出勾选的行（整票 order_nos + 单箱 box_ids），没勾选才导出当前筛选全部
  $("#btnExport").addEventListener("click", () => {
    const params = new URLSearchParams();
    if (state.agent_id) params.set("agent_id", state.agent_id);
    const selected = collectSelection();
    if (selected.orderNos.size) params.set("order_nos", [...selected.orderNos].join(","));
    if (selected.boxIds.size) params.set("box_ids", [...selected.boxIds].join(","));
    const query = params.toString();
    window.location.href = "/api/inventory/export" + (query ? "?" + query : "");
  });
  $("#btnLogout").addEventListener("click", async () => { await api("/api/logout", { method: "POST" }); window.location.href = "/login"; });

  bindImport();
  bindLoadModal();
  bindDelete();
  bindStockWarehouse();
  bindPrint();
  bindToggleAttr();
  bindMultiSearch();
  $("#btnCopyOrders").addEventListener("click", copyCheckedOrders);
  bindEdit();

  await loadStats();
  await syncPrintedStatus();
  loadItems();
}

document.addEventListener("DOMContentLoaded", init);
