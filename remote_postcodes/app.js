"use strict";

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
  const sync = () => { btn.textContent = document.documentElement.getAttribute("data-theme") === "dark" ? "☀️" : "🌙"; };
  sync();
  btn.addEventListener("click", () => {
    const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    localStorage.setItem("theme", next);
    sync();
  });
}

// 兜底清单：只在 /api/carriers 与 /api/remote-postcodes/carriers 都拿不到时用
// （老库上 carriers 表还没建出来、或接口挂了）。
// ⚠️ DHL 只保留一个名字：DHL Express 与 DHL 是同一家，库里统一记 "DHL"，不要再加回 "DHL Express"
const DEFAULT_CARRIERS = ["UPS", "DPD", "DHL", "FEDEX", "GLS", "DHL Paket"];
let state = {
  carrier: "", keyword: "", items: [], editingId: null,
  carriers: DEFAULT_CARRIERS.slice(),   // 筛选胶囊用：主数据 ∪ 库里真实出现过的名字
  carrierRows: [],                      // 物流商主数据（/api/carriers 原样）
};

function carrierKey(c) { return String(c || "").trim().split(/\s+/)[0].toUpperCase(); }

function renderCarrierChips() {
  const list = state.carriers.length ? state.carriers : DEFAULT_CARRIERS;
  $("#carrierChips").innerHTML =
    `<button class="chip${state.carrier === "" ? " active" : ""}" data-carrier="">全部</button>` +
    list.map(c => `<button class="chip${state.carrier === c ? " active" : ""}" data-carrier="${esc(c)}">${esc(c)}</button>`).join("");
}

// 物流商有两个来源，用途不同，别混：
//   · 主数据 /api/carriers        —— **新增/编辑偏远邮编的下拉**就是它（需求里的「联动」）
//   · 库里出现过 /api/remote-postcodes/carriers —— 只给**筛选胶囊**加码：
//     有些历史写法可能压根没登记进主数据，不列出来就没法筛那些行。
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
    const rows = await api("/api/remote-postcodes/carriers");
    inUse = (rows || []).map(r => r.carrier).filter(Boolean);
  } catch (e) { /* 筛选胶囊少几个不致命 */ }
  const merged = [...new Set([...master, ...inUse])];
  state.carriers = merged.length ? merged : DEFAULT_CARRIERS.slice();
  renderCarrierChips();
  fillCarrierSelect();
}

// 新增/编辑偏远邮编的下拉：**只给启用的物流商**（停用的不该再被选中用于新数据）。
// current 传当前这条记录的物流商 —— 它可能已经停用、甚至压根没登记进主数据，
// ⚠️ 这种情况必须把它**补成一个 option**：<select> 对不存在的 value 是**静默忽略**的
//    （赋值失败后 select 停在第一项），一保存就把这条邮编的物流商悄悄改成了别人家。
//    本仓在打单页的产品下拉上已经栽过一次（14.9.12「伪产品要先补 option」）。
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
  state.items = await api(`/api/remote-postcodes?${q.toString()}`);
  render();
}

function openEdit(record) {
  state.editingId = record ? record.id : null;
  $("#editTitle").textContent = record ? "✏️ 编辑偏远邮编" : "➕ 新增偏远邮编";
  // 先按这条记录重建下拉（见 fillCarrierSelect 里「select 静默吃掉不存在的 value」那段），
  // 再赋值；新增时默认选主数据的第一个启用项，而不是写死的 UPS。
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
      await api(`/api/remote-postcodes/${state.editingId}`, { method: "PUT", body: JSON.stringify(payload) });
      toast("已更新", "ok");
    } else {
      await api("/api/remote-postcodes", { method: "POST", body: JSON.stringify(payload) });
      toast("已新增", "ok");
    }
    closeEdit();
    loadItems();
  } catch (e) {
    toast(e.message, "err");
  }
}

async function del(id) {
  if (!confirm("确定删除这条偏远邮编记录？")) return;
  try {
    await api(`/api/remote-postcodes/${id}`, { method: "DELETE" });
    toast("已删除", "ok");
    loadItems();
  } catch (e) {
    toast(e.message, "err");
  }
}

/* ---------------- 物流商管理（v15.0.13）----------------
   这里改完任何一条都 await loadCarriers()：筛选胶囊与「新增偏远邮编」的下拉
   必须立刻跟着变 —— 需求里的「联动」就是这一下，别让用户刷新页面才看到。 */
function renderCarrierTable() {
  const tb = $("#carrierTbody");
  if (!tb) return;
  const rows = state.carrierRows;
  if (!rows.length) {
    tb.innerHTML = '<tr><td colspan="5" class="empty">还没有物流商，用上面的输入框新增一个</td></tr>';
    return;
  }
  tb.innerHTML = rows.map(r => {
    const n = r.postcode_count || 0;
    const delTitle = n ? `名下还有 ${n} 条偏远邮编，不能删除（请改用停用）` : "删除这个物流商";
    return `
      <tr>
        <td><span class="carrier-badge carrier-${esc(carrierKey(r.name))}">${esc(r.name)}</span></td>
        <td>${esc(r.aliases || "—")}</td>
        <td><span class="mono">${esc(String(n))}</span></td>
        <td>${r.enabled === false ? '<span class="type-badge">停用</span>' : '<span class="type-badge">启用</span>'}</td>
        <td class="actions">
          <button class="btn btn-ghost btn-sm" data-crename="${r.id}">改名/别名</button>
          <button class="btn btn-ghost btn-sm" data-crtoggle="${r.id}">${r.enabled === false ? "启用" : "停用"}</button>
          <button class="btn btn-danger-ghost btn-sm" data-crdel="${r.id}" ${n ? "disabled" : ""} title="${esc(delTitle)}">删除</button>
        </td>
      </tr>`;
  }).join("");
}

async function openCarriers() {
  $("#cName").value = "";
  $("#cAliases").value = "";
  $("#carrierMask").style.display = "flex";
  await loadCarriers();
  renderCarrierTable();
}

function closeCarriers() { $("#carrierMask").style.display = "none"; }

async function carrierAdd() {
  const name = $("#cName").value.trim();
  const aliases = $("#cAliases").value.trim();
  if (!name) { toast("请填写物流商名称", "err"); return; }
  try {
    await api("/api/carriers", { method: "POST", body: JSON.stringify({ name, aliases }) });
    toast(`已新增物流商「${name}」`, "ok");
    $("#cName").value = "";
    $("#cAliases").value = "";
    await loadCarriers();
    renderCarrierTable();
  } catch (e) { toast(e.message, "err"); }
}

async function carrierRename(id) {
  const rec = state.carrierRows.find(r => String(r.id) === String(id));
  if (!rec) return;
  const name = prompt(`物流商名称（改名会同时改掉名下 ${rec.postcode_count || 0} 条偏远邮编上的名字）`, rec.name);
  if (name === null) return;
  const aliases = prompt("别名（逗号分隔，可留空）", rec.aliases || "");
  if (aliases === null) return;
  try {
    const d = await api(`/api/carriers/${id}`, {
      method: "PUT", body: JSON.stringify({ name: name.trim(), aliases: aliases.trim() }),
    });
    toast(d.renamed_postcodes ? `已改名，同时更新了 ${d.renamed_postcodes} 条偏远邮编` : "已保存", "ok");
    await loadCarriers();
    renderCarrierTable();
    await loadItems();
  } catch (e) { toast(e.message, "err"); }
}

async function carrierToggle(id) {
  const rec = state.carrierRows.find(r => String(r.id) === String(id));
  if (!rec) return;
  try {
    await api(`/api/carriers/${id}`, {
      method: "PUT", body: JSON.stringify({ enabled: rec.enabled === false }),
    });
    toast(rec.enabled === false ? "已启用" : "已停用（存量偏远邮编照旧生效）", "ok");
    await loadCarriers();
    renderCarrierTable();
  } catch (e) { toast(e.message, "err"); }
}

async function carrierDel(id) {
  const rec = state.carrierRows.find(r => String(r.id) === String(id));
  if (!rec) return;
  if (!confirm(`确定删除物流商「${rec.name}」？`)) return;
  try {
    await api(`/api/carriers/${id}`, { method: "DELETE" });
    toast("已删除", "ok");
    await loadCarriers();
    renderCarrierTable();
  } catch (e) { toast(e.message, "err"); }
}

/* ---------------- Excel 批量导入 ---------------- */
function downloadTemplate() {
  window.location.href = "/api/remote-postcodes/template";
}

function openImport() {
  $("#importResult").style.display = "none";
  $("#importResult").innerHTML = "";
  $("#importMask").style.display = "flex";
}

function closeImport() { $("#importMask").style.display = "none"; }

function renderImportResult(d) {
  const box = $("#importResult");
  const stat = (k, v) => `<span class="stat">${esc(k)} <b>${esc(String(v))}</b></span>`;
  let html = `<div class="row">` +
    stat("读取行数", d.read) + stat("有效", d.valid) + stat("无效", d.invalid) +
    stat("文件内重复", d.duplicated_in_file) + stat("物流商×国家", d.pairs) + `</div>`;
  if (d.preview) {
    html += `<div class="row">` + stat("将删除", d.would_delete) + stat("将写入", d.would_insert) + `</div>`;
    html += `<div class="ok-txt">以上为预览结果，尚未写库。确认无误后取消勾选「先预览」，再点「开始导入」。</div>`;
  } else {
    html += `<div class="row">` + stat("已删除", d.deleted) + stat("已写入", d.inserted) +
            stat("跳过（已存在）", d.skipped_existing) + `</div>`;
    html += `<div class="ok-txt">导入完成（${esc(d.mode === "replace" ? "覆盖" : "追加")}模式）。</div>`;
  }
  const bc = d.by_carrier || {};
  if (Object.keys(bc).length) {
    html += `<div class="row" style="margin-top:6px">` +
      Object.entries(bc).map(([k, v]) => stat(k, v)).join("") + `</div>`;
  }
  const errs = d.errors || [];
  if (errs.length) {
    html += `<div style="margin-top:8px;color:var(--danger);font-weight:600">跳过的问题行 ${esc(String(d.invalid))} 条${d.errors_more ? "（另有 " + esc(String(d.errors_more)) + " 条未列出）" : ""}：</div>`;
    html += `<ul class="err-list">` + errs.map(e =>
      `<li>第 ${esc(String(e.row))} 行：${esc(e.message)}${e.value ? "（值：" + esc(e.value) + "）" : ""}</li>`).join("") + `</ul>`;
  }
  box.innerHTML = html;
  box.style.display = "block";
}

async function runImport() {
  const f = $("#importFile").files[0];
  if (!f) { toast("请先选择 Excel 文件", "err"); return; }
  const fd = new FormData();
  fd.append("file", f);
  fd.append("mode", $("#importMode").value);
  if ($("#importPreview").checked) fd.append("preview", "1");
  const btn = $("#btnImportRun");
  const old = btn.textContent;
  btn.disabled = true; btn.textContent = "处理中…";
  try {
    const res = await fetch("/api/remote-postcodes/import-excel", { method: "POST", body: fd });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `导入失败 (${res.status})`);
    renderImportResult(data);
    toast(data.preview ? "预览完成，未写库" : `导入完成：写入 ${data.inserted} 条`, "ok");
    if (!data.preview) loadItems();
  } catch (e) {
    toast(e.message, "err");
  } finally {
    btn.disabled = false; btn.textContent = old;
  }
}

function bindEvents() {
  $("#carrierChips").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-carrier]");
    if (!btn) return;
    state.carrier = btn.dataset.carrier;
    renderCarrierChips();
    loadItems();
  });

  $("#btnSearch").addEventListener("click", () => {
    state.keyword = $("#keyword").value.trim();
    loadItems();
  });
  $("#keyword").addEventListener("keydown", (e) => { if (e.key === "Enter") { state.keyword = $("#keyword").value.trim(); loadItems(); } });

  $("#btnAdd").addEventListener("click", () => openEdit(null));
  $("#btnCarriers").addEventListener("click", openCarriers);
  $("#carrierClose").addEventListener("click", closeCarriers);
  $("#carrierCancel").addEventListener("click", closeCarriers);
  $("#carrierMask").addEventListener("click", (e) => { if (e.target === $("#carrierMask")) closeCarriers(); });
  $("#btnCarrierAdd").addEventListener("click", carrierAdd);
  $("#cName").addEventListener("keydown", (e) => { if (e.key === "Enter") carrierAdd(); });
  $("#cAliases").addEventListener("keydown", (e) => { if (e.key === "Enter") carrierAdd(); });
  $("#carrierTbody").addEventListener("click", (e) => {
    const rn = e.target.closest("[data-crename]");
    if (rn) { carrierRename(rn.dataset.crename); return; }
    const tg = e.target.closest("[data-crtoggle]");
    if (tg) { carrierToggle(tg.dataset.crtoggle); return; }
    const dl = e.target.closest("[data-crdel]");
    if (dl && !dl.disabled) carrierDel(dl.dataset.crdel);
  });
  $("#btnTemplate").addEventListener("click", downloadTemplate);
  $("#btnImport").addEventListener("click", openImport);
  $("#importClose").addEventListener("click", closeImport);
  $("#importCancel").addEventListener("click", closeImport);
  $("#importMask").addEventListener("click", (e) => { if (e.target === $("#importMask")) closeImport(); });
  $("#btnImportRun").addEventListener("click", runImport);
  $("#editClose").addEventListener("click", closeEdit);
  $("#editCancel").addEventListener("click", closeEdit);
  $("#editMask").addEventListener("click", (e) => { if (e.target === $("#editMask")) closeEdit(); });
  $("#btnSave").addEventListener("click", save);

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
  try {
    const r = await fetch("/api/me");
    if (!r.ok) { window.location.href = "/login"; return; }
  } catch (e) { window.location.href = "/login"; return; }
  await loadCarriers();
  bindEvents();
  await loadItems();
}

document.addEventListener("DOMContentLoaded", init);
