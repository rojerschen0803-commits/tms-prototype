"use strict";
// 不可达邮编管理（v15.3.19）。与偏远邮编页同形的增删改查；
// 物流商下拉读**共用**的 carriers 主数据（/api/carriers），这一页不维护主数据。

const $ = (sel) => document.querySelector(sel);

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#39;"}[c]));
}

async function api(url, opts = {}) {
  let res;
  try {
    res = await fetch(url, {
      headers: opts.body ? { "Content-Type": "application/json" } : {},
      ...opts,
    });
  } catch (e) {
    throw new Error("网络错误");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = data.error || `请求失败 (${res.status})`;
    if (err === "未登录") { window.location.href = "/login"; throw new Error(err); }
    throw new Error(err);
  }
  return data;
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
  if (!btn) return;
  const sync = () => { btn.textContent = document.documentElement.getAttribute("data-theme") === "dark" ? "☀️" : "🌙"; };
  sync();
  btn.addEventListener("click", () => {
    const dark = document.documentElement.getAttribute("data-theme") === "dark";
    if (dark) { document.documentElement.removeAttribute("data-theme"); localStorage.setItem("theme", "light"); }
    else { document.documentElement.setAttribute("data-theme", "dark"); localStorage.setItem("theme", "dark"); }
    sync();
  });
}

// 兜底清单：只在 /api/carriers 与 /api/unreachable-postcodes/carriers 都拿不到时用
const DEFAULT_CARRIERS = ["UPS", "DPD", "DHL", "FEDEX", "GLS", "DHL Paket"];
let state = {
  carrier: "", keyword: "", items: [], editingId: null,
  carriers: DEFAULT_CARRIERS.slice(),
  carrierRows: [],
};

function carrierKey(c) { return String(c || "").trim().split(/\s+/)[0].toUpperCase(); }

function renderCarrierChips() {
  const list = state.carriers.length ? state.carriers : DEFAULT_CARRIERS;
  $("#carrierChips").innerHTML =
    `<button class="chip${state.carrier === "" ? " active" : ""}" data-carrier="">全部</button>` +
    list.map(c => `<button class="chip${state.carrier === c ? " active" : ""}" data-carrier="${esc(c)}">${esc(c)}</button>`).join("");
}

async function loadCarriers() {
  let master = [];
  try {
    state.carrierRows = (await api("/api/carriers")) || [];
    master = state.carrierRows.map(r => r.name).filter(Boolean);
  } catch (e) {
    state.carrierRows = [];
  }
  let inUse = [];
  try {
    const rows = await api("/api/unreachable-postcodes/carriers");
    inUse = (rows || []).map(r => r.carrier).filter(Boolean);
  } catch (e) { /* 筛选胶囊少几个不致命 */ }
  const merged = [...new Set([...master, ...inUse])];
  state.carriers = merged.length ? merged : DEFAULT_CARRIERS.slice();
  renderCarrierChips();
  fillCarrierSelect();
}

// ⚠️ 下拉里必须把「当前这条记录的物流商」补成 option：<select> 对不存在的 value 是
//    **静默忽略**的（赋值失败后停在第一项），一保存就把这条记录悄悄改成了别人家。
//    偏远邮编页 / 打单产品下拉都栽过这一跤。
function fillCarrierSelect(current) {
  const sel = $("#fCarrier");
  if (!sel) return;
  const cur = (current !== undefined && current !== null) ? String(current) : sel.value;
  const enabled = state.carrierRows.filter(r => r.enabled !== false).map(r => r.name);
  const list = (enabled.length ? enabled
               : (state.carriers.length ? state.carriers : DEFAULT_CARRIERS)).slice();
  const extra = cur && !list.some(c => c.toUpperCase() === cur.toUpperCase());
  if (extra) list.unshift(cur);
  sel.innerHTML = list.map(c =>
    `<option value="${esc(c)}">${esc(c)}${extra && c === cur ? "（未登记/已停用）" : ""}</option>`
  ).join("");
  if (cur) sel.value = cur;
}

function typeLabel(t) {
  return { prefix: "前缀", exact: "精确", range: "范围" }[t] || t;
}

function render() {
  const tbody = $("#tbody");
  if (!state.items.length) {
    tbody.innerHTML = '<tr><td colspan="6" class="empty">无数据</td></tr>';
  } else {
    tbody.innerHTML = state.items.map(r => `
      <tr>
        <td><span class="carrier-badge carrier-${esc(carrierKey(r.carrier))}">${esc(r.carrier)}</span></td>
        <td><span class="mono">${esc(r.country_code)}</span></td>
        <td><span class="mono">${esc(r.postcode_value)}</span></td>
        <td><span class="type-badge">${esc(typeLabel(r.match_type))}</span></td>
        <td>${esc(r.note || "")}</td>
        <td class="actions">
          <button class="btn btn-ghost btn-sm" data-edit="${r.id}">编辑</button>
          <button class="btn btn-danger-ghost btn-sm" data-del="${r.id}">删除</button>
        </td>
      </tr>`).join("");
  }
  $("#count").textContent = `共 ${state.items.length} 条（最多显示 2000 条，请用筛选缩小范围）`;
}

async function loadItems() {
  const q = new URLSearchParams();
  if (state.carrier) q.set("carrier", state.carrier);
  if (state.keyword) q.set("keyword", state.keyword);
  state.items = await api(`/api/unreachable-postcodes?${q.toString()}`);
  render();
}

function openEdit(record) {
  state.editingId = record ? record.id : null;
  $("#editTitle").textContent = record ? "✏️ 编辑不可达邮编" : "➕ 新增不可达邮编";
  const first = (state.carrierRows.filter(r => r.enabled !== false)[0] || {}).name;
  fillCarrierSelect(record ? record.carrier : (first || "UPS"));
  $("#fCountry").value = record ? record.country_code : "";
  $("#fValue").value = record ? record.postcode_value : "";
  $("#fType").value = record ? record.match_type : "prefix";
  $("#fNote").value = record ? record.note : "";
  $("#editMask").style.display = "flex";
}

function closeEdit() { $("#editMask").style.display = "none"; }

async function save() {
  const payload = {
    carrier: $("#fCarrier").value,
    country_code: $("#fCountry").value.trim(),
    postcode_value: $("#fValue").value.trim(),
    match_type: $("#fType").value,
    note: $("#fNote").value.trim(),
  };
  if (!payload.carrier || !payload.country_code || !payload.postcode_value) {
    toast("物流商 / 国家 / 邮编 不能为空", "err");
    return;
  }
  try {
    if (state.editingId) {
      await api(`/api/unreachable-postcodes/${state.editingId}`, { method: "PUT", body: JSON.stringify(payload) });
      toast("已更新", "ok");
    } else {
      await api("/api/unreachable-postcodes", { method: "POST", body: JSON.stringify(payload) });
      toast("已新增", "ok");
    }
    closeEdit();
    loadCarriers();
    loadItems();
  } catch (e) {
    toast(e.message, "err");
  }
}

async function del(id) {
  if (!confirm("确定删除这条不可达邮编记录？")) return;
  try {
    await api(`/api/unreachable-postcodes/${id}`, { method: "DELETE" });
    toast("已删除", "ok");
    loadCarriers();
    loadItems();
  } catch (e) {
    toast(e.message, "err");
  }
}

function bind() {
  $("#btnAdd").addEventListener("click", () => openEdit(null));
  $("#btnSearch").addEventListener("click", () => { state.keyword = $("#keyword").value.trim(); loadItems(); });
  $("#keyword").addEventListener("keydown", (e) => { if (e.key === "Enter") $("#btnSearch").click(); });
  $("#editClose").addEventListener("click", closeEdit);
  $("#editCancel").addEventListener("click", closeEdit);
  $("#btnSave").addEventListener("click", save);
  $("#carrierChips").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-carrier]");
    if (!btn) return;
    state.carrier = btn.dataset.carrier;
    renderCarrierChips();
    loadItems();
  });
  $("#tbody").addEventListener("click", (e) => {
    const ed = e.target.closest("[data-edit]");
    if (ed) {
      const rec = state.items.find(r => String(r.id) === ed.dataset.edit);
      if (rec) openEdit(rec);
      return;
    }
    const dl = e.target.closest("[data-del]");
    if (dl) del(dl.dataset.del);
  });
  $("#btnLogout").addEventListener("click", async () => { await api("/api/logout", { method: "POST" }); window.location.href = "/login"; });
}

async function init() {
  initTheme();
  bind();
  await loadCarriers();
  try {
    await loadItems();
  } catch (e) {
    $("#tbody").innerHTML = `<tr><td colspan="6" class="empty">${esc(e.message)}</td></tr>`;
  }
}

init();
