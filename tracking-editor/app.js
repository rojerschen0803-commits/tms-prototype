"use strict";

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);
let IS_ADMIN = false;   // v15.3.10：运输方式纠正只给 admin

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#39;"}[c]));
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
    throw new Error(err);
  }
  return data;
}

async function checkLogin() {
  try {
    const r = await fetch("/api/me");
    if (!r.ok) { window.location.href = "/login"; return false; }
    const u = await r.json();
    IS_ADMIN = u.role === "admin";
    const topUser = document.getElementById("topUser");
    if (topUser) topUser.textContent = (u.nickname || u.username) + (u.role === "admin" ? " 👑" : "");
    return true;
  } catch (e) { window.location.href = "/login"; return false; }
}

function toast(msg, type = "ok") {
  const t = document.createElement("div");
  t.className = `toast-item ${type}`;
  t.textContent = msg;
  const toastEl = document.getElementById("toast");
  if (toastEl) toastEl.appendChild(t);
  setTimeout(() => t.remove(), 2800);
}

// ---------------- Tab 切换 ----------------
function initTabs() {
  $$('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      $$('.tab-btn').forEach(b => b.classList.remove('active'));
      $$('.tab-panel').forEach(p => p.classList.remove('active'));
      btn.classList.add('active');
      const tab = btn.dataset.tab;
      const panel = document.getElementById(`panel-${tab}`);
      if (panel) panel.classList.add('active');
      // 加载对应数据
      if (tab === 'templates') loadTemplates();
      if (tab === 'bindings') loadBindTemplates();
    });
  });
}

// ---------------- 模板管理 ----------------
let editingTemplateId = null;
let selectedTplIds = new Set();

async function loadTemplates() {
  const list = $("#templatesList");
  selectedTplIds.clear();
  try {
    const templates = await api("/api/tracking/templates");
    if (!templates.length) {
      list.innerHTML = '<p style="color:var(--text-3);font-size:13px;">暂无轨迹模板，点击右上角新建</p>';
      updateBatchDeleteBtn();
      return;
    }
    const routeLabels = { sea: "海运", rail: "铁路", air: "特快空运", air_economy: "经济空运", truck: "卡航" };
    list.innerHTML = `
      <div style="display:flex;align-items:center;gap:8px;margin-bottom:8px;padding:0 4px;">
        <input type="checkbox" id="selectAllTpls" style="width:16px;height:16px;cursor:pointer;" onchange="toggleSelectAllTpls(this, ${JSON.stringify(templates.map(t => t.id))})">
        <label for="selectAllTpls" style="font-size:12px;color:var(--text-3);cursor:pointer;">全选</label>
      </div>
    ` + templates.map(t => {
      const nodesPreview = (t.nodes || []).map(n => `${n.date} ${n.text}`).join("<br>");
      return `
        <div class="template-card" style="display:flex;gap:12px;align-items:flex-start;" data-route="${t.route_type}">
          <input type="checkbox" class="tpl-checkbox" value="${t.id}" style="width:15px;height:15px;margin-top:4px;flex-shrink:0;cursor:pointer;" onchange="onTplCheck(this)">
          <div style="flex:1;min-width:0;">
            <div class="template-header">
              <div style="display:flex;align-items:center;gap:8px;">
                <span class="template-name">${esc(t.name)}</span>
                <span class="template-route">${routeLabels[t.route_type] || t.route_type}</span>
              </div>
              <div>
                <button class="btn btn-ghost" style="font-size:12px;" onclick="editTemplate(${t.id})">编辑</button>
                <button class="btn btn-ghost" style="font-size:12px;color:#ef4444;" onclick="deleteTemplate(${t.id})">删除</button>
              </div>
            </div>
            <div class="template-nodes">${esc(nodesPreview)}</div>
          </div>
        </div>
      `;
    }).join("");
  } catch (e) {
    list.innerHTML = `<p style="color:#ef4444;font-size:13px;">加载失败: ${esc(e.message)}</p>`;
  }
  updateBatchDeleteBtn();
}

function updateBatchDeleteBtn() {
  const btn = $("#btnBatchDelete");
  if (btn) btn.style.display = selectedTplIds.size > 0 ? "" : "none";
}

// 生成下月模板（手工补跑入口；每月 20 号主系统后台会自动做同一件事）
async function generateNextMonthTemplates() {
  const now = new Date();
  const next = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  const y = next.getFullYear(), m = next.getMonth() + 1;
  if (!confirm(`按现有批次规律生成 ${y} 年 ${m} 月的海运/铁路/特快空运/经济空运/卡航轨迹模板？\n卡航沿用 20261101 模板，默认每周六发车、提前 6 天出库，可手动改期。\n经济空运每周六出库，仓库收货至清关完成15天，飞行24小时。\n已存在的批次会自动跳过，销售门户的出库计划同步刷新。`)) return;
  const btn = $("#btnGenerateNext");
  if (btn) btn.disabled = true;
  try {
    const r = await api("/api/tracking/templates/generate", { method: "POST", body: JSON.stringify({ year: y, month: m }) });
    const routeLabels = { sea: "海运", rail: "铁路", air: "特快空运", air_economy: "经济空运", truck: "卡航" };
    const plan = r.plan || {};
    const planParts = Object.entries(plan.by_route || {}).filter(([, n]) => n > 0).map(([k, n]) => `${routeLabels[k] || k}${k === "truck" ? "发车" : "出库"} ${n} 次`);
    const box = $("#tplImportResult");
    if (box) {
      const lines = [
        `<b>${r.year} 年 ${r.month} 月模板生成完成</b>：本次新建 ${r.created_count} 个，该月现有模板 ${r.existing_count ?? "?"} 个` +
          (r.created_count === 0 ? "（该月此前已生成过，无需重复）" : ""),
        `出库计划（销售门户）：该月共 ${plan.total ?? 0} 次计划` + (planParts.length ? `（${planParts.join(" · ")}）` : ""),
      ];
      if (r.created && r.created.length) {
        lines.push("新建批次：" + r.created.map(c => `${routeLabels[c.route] || c.route} ${esc(c.name)}`).join("，"));
      }
      box.innerHTML = lines.join("<br>");
      box.style.display = "";
    }
    toast(`已生成 ${r.created_count} 个模板，出库计划 ${plan.total ?? 0} 次`);
    loadTemplates();
  } catch (e) {
    toast(e.message || "生成失败", "err");
  } finally {
    if (btn) btn.disabled = false;
  }
}

window.toggleSelectAllTpls = (cb, ids) => {
  selectedTplIds.clear();
  if (cb.checked) ids.forEach(id => selectedTplIds.add(id));
  document.querySelectorAll(".tpl-checkbox").forEach(el => { el.checked = cb.checked; });
  updateBatchDeleteBtn();
};

window.onTplCheck = (cb) => {
  const id = parseInt(cb.value);
  if (cb.checked) selectedTplIds.add(id);
  else selectedTplIds.delete(id);
  updateBatchDeleteBtn();
};

async function batchDeleteTemplates() {
  if (selectedTplIds.size === 0) return;
  if (!confirm(`确定要删除选中的 ${selectedTplIds.size} 个模板吗？所有绑定数据也会被清除。`)) return;
  const ids = Array.from(selectedTplIds);
  let ok = 0, fail = 0;
  for (const id of ids) {
    try {
      await api(`/api/tracking/templates/${id}`, { method: "DELETE" });
      ok++;
    } catch (e) {
      fail++;
    }
  }
  toast(ok > 0 ? `已删除 ${ok} 个模板` : `删除失败`, ok > 0 ? "ok" : "error");
  if (fail > 0) toast(`${fail} 个删除失败`, "error");
  loadTemplates();
}
function showTemplateModal(title = "新建轨迹模板", template = null) {
  editingTemplateId = template ? template.id : null;
  $("#templateModalTitle").textContent = title;
  $("#templateName").value = template ? template.name : "";
  $("#templateRoute").value = template ? template.route_type : "";
  $("#templateText").value = template ? (template.nodes || []).map(n => `${n.date} ${n.text}`).join("\n") : "";
  $("#templateModal").classList.add("show");
}

function hideTemplateModal() {
  $("#templateModal").classList.remove("show");
  editingTemplateId = null;
}

async function saveTemplate() {
  const name = $("#templateName").value.trim();
  const route_type = $("#templateRoute").value;
  const text = $("#templateText").value.trim();

  if (!name || !route_type || !text) {
    toast("请填写完整信息", "error");
    return;
  }

  try {
    if (editingTemplateId) {
      await api(`/api/tracking/templates/${editingTemplateId}`, {
        method: "PUT",
        body: JSON.stringify({ name, route_type, text }),
      });
      toast("模板更新成功");
    } else {
      await api("/api/tracking/templates", {
        method: "POST",
        body: JSON.stringify({ name, route_type, text }),
      });
      toast("模板创建成功");
    }
    hideTemplateModal();
    loadTemplates();
  } catch (e) {
    toast(e.message, "error");
  }
}

async function deleteTemplate(id) {
  if (!confirm("确定删除该模板？")) return;
  try {
    await api(`/api/tracking/templates/${id}`, { method: "DELETE" });
    toast("模板已删除");
    loadTemplates();
  } catch (e) {
    toast(e.message, "error");
  }
}

// 暴露到全局供onclick调用
window.editTemplate = async (id) => {
  try {
    const t = await api(`/api/tracking/templates/${id}`);
    showTemplateModal("编辑轨迹模板", t);
  } catch (e) {
    toast(e.message, "error");
  }
};
window.deleteTemplate = deleteTemplate;

// ---------------- 导入轨迹模板 Excel ----------------
async function handleTplExcelUpload(e) {
  const file = e.target.files[0];
  if (!file) return;
  const resultEl = $("#tplImportResult");
  resultEl.style.display = "block";
  resultEl.innerHTML = "<p style='color:var(--text-3);'>解析中...</p>";

  const formData = new FormData();
  formData.append("file", file);

  try {
    const res = await fetch("/api/tracking/templates/import-excel", {
      method: "POST",
      body: formData,
    });
    const result = await res.json();
    if (!res.ok) {
      resultEl.innerHTML = `<p style="color:var(--danger);">导入失败: ${esc(result.error)}</p>`;
      if (result.errors) resultEl.innerHTML += `<br><p style="color:var(--warn);">${esc(result.errors.join("<br>"))}</p>`;
      e.target.value = "";
      return;
    }

    const parts = [];
    if (result.created && result.created.length > 0) {
      parts.push(`<p class="br-ok">✅ 创建 ${result.created.length} 个模板</p>`);
      parts.push("<ul style='margin:4px 0 0 16px;'>");
      result.created.forEach(t => {
        parts.push(`<li>${esc(t.name)}（${t.route} · ${t.nodes}个节点）</li>`);
      });
      parts.push("</ul>");
    }
    if (result.skipped && result.skipped.length > 0) {
      parts.push(`<p class="br-warn">⚠️ 跳过 ${result.skipped.length} 个：${esc(result.skipped.join(", "))}</p>`);
    }
    if (result.errors && result.errors.length > 0) {
      parts.push(`<p class="br-err">❌ 错误：${esc(result.errors.join("; "))}</p>`);
    }

    resultEl.innerHTML = parts.join("");
    e.target.value = "";
    loadTemplates();
  } catch (err) {
    resultEl.innerHTML = `<p style="color:var(--danger);">导入失败: ${esc(err.message)}</p>`;
    e.target.value = "";
  }
}

// ---------------- Excel 上传导入（XY号） ----------------
async function handleExcelUpload(e) {
  const file = e.target.files[0];
  if (!file) return;
  const resultEl = $("#excelImportResult");
  resultEl.style.display = "block";
  resultEl.innerHTML = "<p style='color:var(--text-3);'>解析中...</p>";

  const formData = new FormData();
  formData.append("file", file);

  try {
    const res = await fetch("/api/tracking/import-excel", {
      method: "POST",
      body: formData,
    });
    const result = await res.json();
    if (!res.ok) {
      resultEl.innerHTML = `<p style="color:var(--danger);">导入失败: ${esc(result.error)}</p>`;
      if (result.parse_errors) {
        resultEl.innerHTML += `<br><p style="color:var(--warn);">${esc(result.parse_errors.slice(0, 10).join("<br>"))}</p>`;
      }
      toast(result.error, "error");
      return;
    }

    const parts = [];
    const totalBound = (result.success?.length || 0) + (result.updated?.length || 0);
    if (totalBound > 0) {
      const updatedMsg = result.updated?.length > 0 ? `（${result.updated.length} 个覆盖旧绑定）` : "";
      parts.push(`<span class="br-ok">✅ 成功绑定 ${totalBound} 个 XY 号${updatedMsg}</span>`);
    }
    if (result.already_bound && result.already_bound.length > 0) {
      parts.push(`<span class="br-info">ℹ️ 已绑定跳过 ${result.already_bound.length} 个，保留原轨迹</span>`);
    }
    if (result.skipped && result.skipped.length > 0) {
      const skippedList = result.skipped.slice(0, 10).map(s => `${esc(s.xy)}: ${esc(s.reason)}`).join("<br>");
      parts.push(`<span class="br-warn">⚠️ 跳过 ${result.skipped.length} 个：<br>${skippedList}${result.skipped.length > 10 ? "<br>... 等" : ""}</span>`);
    }
    if (result.parse_errors && result.parse_errors.length > 0) {
      parts.push(`<span class="br-warn">⚠️ 解析错误 ${result.parse_errors.length} 行</span>`);
    }

    resultEl.innerHTML = parts.join("<br>");
    if (totalBound > 0) {
      toast(`成功绑定 ${totalBound} 个 XY 号`);
    }
    // 清空文件选择
    e.target.value = "";
  } catch (err) {
    resultEl.innerHTML = `<p style="color:var(--danger);">导入失败: ${esc(err.message)}</p>`;
    toast(err.message, "error");
    e.target.value = "";
  }
}

// ---------------- 订单绑定（模板列表+导入XY） ----------------
async function loadBindTemplates() {
  const list = $("#bindTemplatesList");
  try {
    const templates = await api("/api/tracking/templates");
    if (!templates.length) {
      list.innerHTML = '<p style="color:var(--text-3);font-size:13px;">暂无轨迹模板，请先在「轨迹模板」页创建</p>';
      return;
    }
    const routeLabels = { sea: "海运", rail: "铁路", air: "特快空运", air_economy: "经济空运", truck: "卡航" };
    list.innerHTML = templates.map(t => {
      const nodesPreview = (t.nodes || []).slice(0, 3).map(n => `${n.date} ${n.text}`).join("<br>")
        + ((t.nodes || []).length > 3 ? `<br><span style="color:var(--text-3);">... 等${t.nodes.length}个节点</span>` : "");
      return `
        <div class="bind-template-card" data-tid="${t.id}" data-route="${t.route_type}">
          <div class="bind-template-header">
            <div class="bth-left">
              <span class="bth-name">${esc(t.name)}</span>
              <span class="bth-route">${routeLabels[t.route_type] || t.route_type}</span>
            </div>
            <span class="bth-arrow">▶</span>
          </div>
          <div class="bind-template-body">
            <div class="xy-list-area" style="display:none;"></div>
            <div style="font-size: 12px; color: var(--text-3); margin-top: 10px; line-height: 1.6;">
              ${esc(nodesPreview)}
            </div>
            <textarea class="import-xy-area" placeholder="粘贴XY号，支持换行、逗号、空格分隔..."></textarea>
            <div class="bind-actions">
              <span class="bind-hint">支持换行 / 逗号 / 空格分隔</span>
              <button class="btn btn-primary-solid btn-sm btn-do-import">导入并绑定</button>
            </div>
            <div class="bind-result"></div>
          </div>
        </div>
      `;
    }).join("");
  } catch (e) {
    list.innerHTML = `<p style="color:#ef4444;font-size:13px;">加载失败: ${esc(e.message)}</p>`;
  }
}

// 绑定页路线筛选
window.filterBindTemplates = (route) => {
  document.querySelectorAll("#panel-bindings .chip").forEach(c => c.classList.remove("active"));
  const chip = document.querySelector(`#panel-bindings .chip[onclick*="'${route}'"]`);
  if (chip) chip.classList.add("active");
  document.querySelectorAll("#bindTemplatesList .bind-template-card").forEach(card => {
    card.style.display = (route === "all" || card.dataset.route === route) ? "" : "none";
  });
};

// 切换绑定视图：模板导入 / 所有绑定
window.switchBindView = (view) => {
  document.querySelectorAll("#bindViewImport, #bindViewAll").forEach(c => c.classList.remove("active"));
  $("#bindView" + (view === "import" ? "Import" : "All")).classList.add("active");
  if (view === "import") {
    $("#bindTemplatesList").style.display = "";
    $("#allBindingsList").style.display = "none";
    $("#bindImportActions").style.display = "";
    $("#bindFilterRow").style.display = "";
  } else {
    $("#bindTemplatesList").style.display = "none";
    $("#allBindingsList").style.display = "";
    $("#bindImportActions").style.display = "none";
    $("#bindFilterRow").style.display = "none";
    loadAllBindings();
  }
};

// 加载所有绑定关系（不分模板）
async function loadAllBindings() {
  const list = $("#allBindingsList");
  list.innerHTML = "加载中...";
  try {
    const bindings = await api("/api/tracking/all-bindings");
    if (!bindings.length) {
      list.innerHTML = '<p style="color:var(--text-3);font-size:13px;">暂无绑定记录</p>';
      return;
    }
    const routeLabels = { sea: "海运", rail: "铁路", air: "特快空运", air_economy: "经济空运", truck: "卡航" };
    list.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
        <label style="display:flex;align-items:center;gap:6px;font-size:13px;cursor:pointer;">
          <input type="checkbox" id="selectAllBindings" onchange="toggleSelectAllBindings(this)">
          全选 (${bindings.length} 条)
        </label>
        <button class="btn btn-danger btn-sm" id="btnBatchDeleteBindings" onclick="batchDeleteBindings()" disabled>🗑️ 批量删除</button>
      </div>
      <table class="xy-list-table" style="width:100%;">
        <thead>
          <tr>
            <th style="width:30px;"><input type="checkbox" id="selectAllBindingsTop" onchange="toggleSelectAllBindings(this)"></th>
            <th>XY 订单号</th>
            <th>绑定模板</th>
            <th>路线</th>
            <th>节点数</th>
            <th>绑定时间</th>
          </tr>
        </thead>
        <tbody>
          ${bindings.map(b => `
            <tr>
              <td><input type="checkbox" class="binding-checkbox" data-bid="${b.id}" data-xy="${esc(b.xy_no)}" onchange="updateBatchDeleteBtn()"></td>
              <td><strong>${esc(b.xy_no)}</strong></td>
              <td>${esc(b.template_name || "")}</td>
              <td>${routeLabels[b.route_type] || b.route_type || ""}</td>
              <td>${(b.adjusted_nodes || []).length}</td>
              <td>${esc(b.created_at || "")}</td>
            </tr>
          `).join("")}
        </tbody>
      </table>
    `;
  } catch (e) {
    list.innerHTML = `<p style="color:#ef4444;font-size:13px;">加载失败: ${esc(e.message)}</p>`;
  }
}

// 全选/取消全选
window.toggleSelectAllBindings = (cb) => {
  document.querySelectorAll(".binding-checkbox").forEach(c => c.checked = cb.checked);
  document.querySelectorAll("#selectAllBindings, #selectAllBindingsTop").forEach(c => c.checked = cb.checked);
  updateBatchDeleteBtn();
};

// 更新批量删除按钮状态
window.updateBatchDeleteBtn = () => {
  const checked = document.querySelectorAll(".binding-checkbox:checked");
  const btn = $("#btnBatchDeleteBindings");
  if (btn) btn.disabled = checked.length === 0;
};

// 批量删除绑定
window.batchDeleteBindings = async () => {
  const checked = document.querySelectorAll(".binding-checkbox:checked");
  if (!checked.length) return;
  const xyList = Array.from(checked).map(c => c.dataset.xy);
  if (!confirm(`确定要删除 ${checked.length} 个绑定记录吗？\n\n${xyList.slice(0, 10).join("、")}${xyList.length > 10 ? " 等" : ""}\n\n注意：仅删除轨迹编辑器中的绑定，不影响订单管理系统。`)) return;

  let ok = 0, fail = 0;
  for (const cb of checked) {
    const bid = cb.dataset.bid;
    try {
      await api(`/api/tracking/bindings/${bid}`, { method: "DELETE" });
      ok++;
    } catch (e) { fail++; }
  }
  toast(ok > 0 ? `已删除 ${ok} 个，失败 ${fail} 个` : "删除失败", ok > 0 ? "ok" : "err");
  loadAllBindings();
};

// 模板库路线筛选
window.filterTemplates = (route) => {
  document.querySelectorAll("#panel-templates .chip").forEach(c => c.classList.remove("active"));
  const chip = document.querySelector(`#panel-templates .chip[onclick*="'${route}'"]`);
  if (chip) chip.classList.add("active");
  document.querySelectorAll("#templatesList .template-card").forEach(card => {
    card.style.display = (route === "all" || card.dataset.route === route) ? "flex" : "none";
  });
};

// 绑定页事件委托：展开/收起 + 加载绑定列表 + 导入 + 删除
async function loadBindingsForCard(card) {
  const tid = parseInt(card.dataset.tid);
  const listArea = card.querySelector(".xy-list-area");
  listArea.innerHTML = '<p style="color:var(--text-3);font-size:12px;">加载中...</p>';
  listArea.style.display = "block";
  try {
    const bindings = await api(`/api/tracking/templates/${tid}/bindings`);
    if (!bindings.length) {
      listArea.innerHTML = '<p style="color:var(--text-3);font-size:12px;">暂无已绑定的 XY 号</p>';
      return;
    }
    listArea.innerHTML = `
      <div class="xy-list">
        <div class="xy-list-header">
          <span>已绑定 ${bindings.length} 个 XY 号</span>
        </div>
        <table class="xy-list-table">
          <thead><tr><th>XY 号</th><th style="text-align:center;">箱数</th><th>节点数</th><th>绑定时间</th><th></th></tr></thead>
          <tbody>
            ${bindings.map(b => `
              <tr>
                <td class="xy-no">${esc(b.xy_no)}</td>
                <td style="text-align:center;">${b.box_count || 1}</td>
                <td class="xy-nodes-count">${(b.adjusted_nodes || []).length} 个节点</td>
                <td style="color:var(--text-3);">${esc((b.created_at || "").slice(0, 10))}</td>
                <td style="text-align:right;">
                  <button class="btn-tiny del" data-delete-bid="${b.id}" data-delete-xy="${esc(b.xy_no)}">删除</button>
                </td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
    `;
  } catch (e) {
    listArea.innerHTML = `<p style="color:#ef4444;font-size:12px;">加载失败: ${esc(e.message)}</p>`;
  }
}

async function deleteBinding(bid, xyNo, card) {
  if (!confirm(`确定删除 XY 号 "${xyNo}" 的绑定吗？`)) return;
  try {
    await api(`/api/tracking/bindings/${bid}`, { method: "DELETE" });
    toast(`已删除 ${xyNo}`);
    loadBindingsForCard(card);
  } catch (e) {
    toast(e.message, "error");
  }
}

function initBindEvents() {
  const list = $("#bindTemplatesList");
  if (!list) return;

  list.addEventListener("click", async (e) => {
    // 点击头部展开/收起
    const header = e.target.closest(".bind-template-header");
    if (header) {
      const card = header.closest(".bind-template-card");
      const wasOpen = card.classList.contains("open");
      card.classList.toggle("open");
      // 首次展开时加载绑定列表
      if (!wasOpen) {
        loadBindingsForCard(card);
      }
      return;
    }

    // 点击删除按钮
    const delBtn = e.target.closest("[data-delete-bid]");
    if (delBtn) {
      const bid = parseInt(delBtn.dataset.deleteBid);
      const xyNo = delBtn.dataset.deleteXy;
      const card = delBtn.closest(".bind-template-card");
      deleteBinding(bid, xyNo, card);
      return;
    }

    // 点击导入按钮
    const btn = e.target.closest(".btn-do-import");
    if (btn) {
      const card = btn.closest(".bind-template-card");
      const tid = parseInt(card.dataset.tid);
      const textarea = card.querySelector(".import-xy-area");
      const resultEl = card.querySelector(".bind-result");
      const text = textarea.value.trim();

      if (!text) { toast("请输入 XY 号列表", "error"); return; }

      btn.disabled = true;
      btn.textContent = "导入中...";
      resultEl.innerHTML = "";

      try {
        const result = await api(`/api/tracking/templates/${tid}/import-xy`, {
          method: "POST",
          body: JSON.stringify({ xy_list: text }),
        });

        const parts = [];
        if (result.success && result.success.length > 0) {
          parts.push(`<span class="br-ok">✅ 成功绑定 ${result.success.length} 个 XY 号</span>`);
        }
        if (result.already_bound && result.already_bound.length > 0) {
          parts.push(`<span class="br-info">ℹ️ 已绑定跳过 ${result.already_bound.length} 个</span>`);
        }
        if (result.mismatched && result.mismatched.length > 0) {
          const list = result.mismatched.map(m => m.xy).join("、");
          parts.push(`<span class="br-warn">⚠️ 路线不一致跳过 ${result.mismatched.length} 个：${esc(list)}</span>`);
        }
        if (result.failed && result.failed.length > 0) {
          parts.push(`<span class="br-err">❌ 失败 ${result.failed.length} 个</span>`);
        }

        resultEl.innerHTML = parts.join("<br>");
        if (result.success && result.success.length > 0) {
          toast(`成功绑定 ${result.success.length} 个 XY 号`);
          // 刷新绑定列表
          loadBindingsForCard(card);
        }
      } catch (err) {
        resultEl.innerHTML = `<span class="br-err">导入失败: ${esc(err.message)}</span>`;
        toast(err.message, "error");
      } finally {
        btn.disabled = false;
        btn.textContent = "导入并绑定";
      }
    }
  });
}

// ---------------- 轨迹预览 ----------------
async function previewTracking() {
  const xyNo = $("#previewOrderInput").value.trim();
  if (!xyNo) { toast("请输入 XY 号"); return; }
  const panel = $("#previewPanel");
  panel.innerHTML = "加载中...";
  try {
    const resp = await fetch(`/api/client/tracking?xy_no=${encodeURIComponent(xyNo)}&all=1`);
    const data = await resp.json();

    // 未绑定但订单系统有记录 → 弹出路线选择
    if (resp.ok && data.need_bind) {
      showRouteSelect(xyNo);
      return;
    }

    if (!resp.ok) {
      panel.innerHTML = `<p style="color:#ef4444;">${esc(data.error || "查询失败")}</p>`;
      return;
    }

    const routeLabels = { sea: "🚢 海运", rail: "🚂 铁路", air: "✈️ 特快空运", air_economy: "✈️ 经济空运", truck: "🚛 卡航" };
    const routeEmoji = { sea: "🚢", rail: "🚂", air: "✈️", air_economy: "✈️", truck: "🚛" };
    const bindingId = data.binding_id || null;
    
    // 生成可编辑的节点 HTML
    const nodesHtml = data.nodes.map((n, idx) => `
      <div class="timeline-item" data-idx="${idx}" data-binding="${bindingId || ''}">
        <div class="timeline-dot ${n.is_delay ? 'delay' : ''} ${n.is_cleared ? 'cleared' : ''}"></div>
        <div class="timeline-content" style="flex:1;display:flex;align-items:center;gap:8px;">
          <span class="timeline-date">${esc(n.date)}</span>
          <span class="timeline-text">${esc(n.text)}</span>
          ${bindingId ? `<button class="btn btn-ghost btn-sm btn-edit-node" data-idx="${idx}" style="padding:2px 8px;font-size:11px;">✏️</button>` : ''}
        </div>
      </div>
    `).join("");

    panel.innerHTML = `
      <div style="margin-bottom: 16px;display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
        <strong>${esc(data.xy_no || xyNo)}</strong>
        ${(data.box_count || 1) > 1 ? `<span style="font-size:12px;color:var(--primary);background:var(--primary-soft);padding:1px 6px;border-radius:8px;">${data.box_count}箱</span>` : ''}
        <span style="font-size:14px;font-weight:600;color:var(--primary);background:var(--primary-soft);padding:2px 10px;border-radius:12px;">
          ${routeLabels[data.route_type] || data.route_type || ""}
        </span>
        <span style="font-size:12px;color:var(--text-3);">· ${esc(data.template_name || "")}</span>
        ${IS_ADMIN && bindingId ? `<button class="btn btn-ghost btn-sm" id="btnRouteChange" style="padding:2px 9px;font-size:11px;">✏️ 改线路</button>` : ""}
      </div>
      <div class="timeline-preview" id="previewTimeline">
        ${data.nodes.length === 0 ? '<p style="color:var(--text-3);font-size:13px;">暂无可见轨迹节点</p>' : nodesHtml}
      </div>
      <p style="font-size: 12px; color: var(--text-3); margin-top: 12px;">
        提示：客户只能看到当前日期及之前的轨迹节点
      </p>
    `;

    const routeChangeBtn = panel.querySelector("#btnRouteChange");
    if (routeChangeBtn) routeChangeBtn.onclick = () => openRouteChangeModal(data.xy_no || xyNo);

    // 绑定编辑按钮事件
    if (bindingId) {
      panel.querySelectorAll(".btn-edit-node").forEach(btn => {
        btn.onclick = (e) => {
          const item = e.target.closest(".timeline-item");
          const idx = parseInt(item.dataset.idx);
          enterNodeEditMode(item, idx, data.nodes[idx], data.nodes, bindingId);
        };
      });
    }
  } catch (e) {
    panel.innerHTML = `<p style="color:#ef4444;">预览失败: ${esc(e.message)}</p>`;
  }
}

// 进入节点编辑模式
function enterNodeEditMode(item, idx, node, allNodes, bindingId) {
  const content = item.querySelector(".timeline-content");
  content.innerHTML = `
    <input type="text" class="edit-date" value="${esc(node.date)}" style="width:140px;padding:4px 8px;border:1px solid var(--card-border);border-radius:4px;background:var(--card);color:var(--text);font-size:12px;">
    <input type="text" class="edit-text" value="${esc(node.text)}" style="flex:1;padding:4px 8px;border:1px solid var(--card-border);border-radius:4px;background:var(--card);color:var(--text);font-size:12px;">
    <button class="btn btn-primary btn-sm btn-save-node" style="padding:2px 10px;font-size:11px;">保存</button>
    <button class="btn btn-ghost btn-sm btn-cancel-node" style="padding:2px 10px;font-size:11px;">取消</button>
  `;
  
  content.querySelector(".btn-save-node").onclick = async () => {
    const newDate = content.querySelector(".edit-date").value.trim();
    const newText = content.querySelector(".edit-text").value.trim();
    if (!newDate || !newText) { toast("日期和描述不能为空"); return; }
    
    // 更新节点数组，标记为已编辑
    const updatedNodes = allNodes.map((n, i) => i === idx ? { ...n, date: newDate, text: newText, _edited: true } : { ...n });
    
    try {
      await api(`/api/tracking/bindings/${bindingId}`, {
        method: "PUT",
        body: JSON.stringify({ adjusted_nodes: updatedNodes }),
      });
      toast("已保存");
      previewTracking(); // 重新渲染
    } catch (err) {
      toast(err.message, "err");
    }
  };
  
  content.querySelector(".btn-cancel-node").onclick = () => {
    previewTracking(); // 重新渲染，恢复显示模式
  };
}

// ---------------- 路线选择弹窗（未绑定XY自动匹配） ----------------
let pendingAutoBindXy = null;

function showRouteSelect(xyNo) {
  pendingAutoBindXy = xyNo;
  $("#routeSelectInfo").textContent = `「${esc(xyNo)}」尚未绑定轨迹模板，请选择路线类型：`;
  $("#routeSelectModal").style.display = "";
  // 绑定点击事件
  document.querySelectorAll("#routeSelectBtns .route-chip").forEach(btn => {
    btn.onclick = () => doAutoBind(xyNo, btn.dataset.route);
  });
}

function hideRouteSelect() {
  pendingAutoBindXy = null;
  $("#routeSelectModal").style.display = "none";
}

async function doAutoBind(xyNo, routeType) {
  hideRouteSelect();
  const panel = $("#previewPanel");
  panel.innerHTML = "自动匹配中...";
  try {
    const res = await fetch("/api/tracking/auto-bind", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ xy_no: xyNo, route_type: routeType }),
    });
    const data = await res.json();
    if (!res.ok) {
      panel.innerHTML = `<p style="color:#ef4444;">${esc(data.error || "自动匹配失败")}</p>`;
      return;
    }
    toast(`已自动绑定到「${esc(data.template_name)}」`);
    previewTracking(); // 重新查询展示轨迹
  } catch (e) {
    panel.innerHTML = `<p style="color:#ef4444;">自动匹配失败: ${esc(e.message)}</p>`;
  }
}

// ---------------- 运输方式纠正（v15.3.10，仅 admin） ----------------
const ROUTE_EMOJI = { sea: "🚢", rail: "🚂", air: "✈️", air_economy: "✈️", truck: "🚛" };
const ROUTE_TEXT = { sea: "海运", rail: "铁路", air: "特快空运", air_economy: "经济空运", truck: "卡航" };
let routeChangeXy = null;
let routeChangeOptions = null;

function routeChangeNameFor(oldName, routeType) {
  const label = ROUTE_TEXT[routeType] || routeType;
  const old = String(oldName || "").trim();
  const labels = ["特快空运", "经济空运", "海运", "铁路", "卡航", "空运"];
  for (const prefix of labels) {
    if (old.indexOf(prefix) === 0) return label + old.slice(prefix.length);
  }
  return old ? label + old : label;
}

function routeDateValue(text) {
  const m = String(text || "").match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
}

function fillRouteChangeTemplates(routeType) {
  const select = $("#routeChangeTemplate");
  const all = (routeChangeOptions && routeChangeOptions.templates) || [];
  const templates = all.filter(t => t.route_type === routeType);
  select.innerHTML = templates.map(t =>
    '<option value="' + t.id + '">' + esc(t.name) + ' · ' + t.nodes + ' 个节点</option>').join("");
  const oldName = ((routeChangeOptions.inventory || [])[0] || {}).route_name || "";
  $("#routeChangeName").value = routeChangeNameFor(oldName, routeType);
  if (!templates.length) {
    select.innerHTML = '<option value="">该线路暂无模板</option>';
    return;
  }
  const binding = routeChangeOptions.binding;
  let wanted = binding && binding.route_type === routeType ? binding.template_id : null;
  if (!wanted) {
    const base = routeDateValue(binding && binding.first_node_date);
    let best = null;
    for (const t of templates) {
      const day = routeDateValue(t.first_node_date);
      if (day === null) continue;
      const diff = base === null ? 0 : Math.abs(day - base);
      if (best === null || diff < best.diff) best = { id: t.id, diff: diff };
    }
    wanted = best ? best.id : templates[0].id;
  }
  select.value = String(wanted);
}

async function openRouteChangeModal(xyNo) {
  try {
    const data = await api("/api/tracking/orders/" + encodeURIComponent(xyNo) + "/route-options");
    routeChangeXy = data.xy_no || xyNo;
    routeChangeOptions = data;
    const routes = data.routes || [];
    $("#routeChangeRoute").innerHTML = routes.map(r =>
      '<option value="' + r.key + '">' + (ROUTE_EMOJI[r.key] || "") + " " + esc(r.label) + "</option>").join("");
    const current = (data.binding && data.binding.route_type) ||
      ((data.inventory || [])[0] || {}).route_type || "sea";
    $("#routeChangeRoute").value = current;
    fillRouteChangeTemplates(current);
    const boxes = (data.inventory || []).reduce((n, x) => n + Number(x.boxes || 0), 0);
    $("#routeChangeBoxes").textContent = boxes;
    $("#routeChangeSync").disabled = boxes === 0;
    $("#routeChangeSync").checked = boxes > 0;
    $("#routeChangeReason").value = "";
    const container = data.container
      ? " · 已装柜 " + esc(data.container.container_no) + "（" + esc(data.container.transport_type || "-") + "）"
      : " · 未装柜";
    $("#routeChangeSummary").innerHTML =
      "当前：" + esc(ROUTE_TEXT[current] || current) +
      " · 模板 " + esc((data.binding || {}).template_name || "无") +
      " · " + ((data.binding || {}).nodes || 0) + " 个节点" + container +
      "<br>人工纠正会写审计；选「按模板重建」会覆盖这一票手工改过的节点。";
    $("#routeChangeModal").classList.add("show");
  } catch (e) {
    toast(e.message, "err");
  }
}

function hideRouteChangeModal() {
  $("#routeChangeModal").classList.remove("show");
  routeChangeXy = null;
  routeChangeOptions = null;
}

async function saveRouteChange() {
  if (!routeChangeXy) return;
  const templateId = Number($("#routeChangeTemplate").value);
  if (!templateId) { toast("请选择轨迹模板", "err"); return; }
  const checked = document.querySelector('input[name="routeNodesMode"]:checked');
  const body = {
    route_type: $("#routeChangeRoute").value,
    template_id: templateId,
    nodes_mode: checked ? checked.value : "rebuild",
    sync_inventory: $("#routeChangeSync").checked,
    route_name: $("#routeChangeName").value.trim(),
    reason: $("#routeChangeReason").value.trim(),
  };
  const btn = $("#btnSaveRouteChange");
  btn.disabled = true;
  try {
    const res = await api("/api/tracking/orders/" + encodeURIComponent(routeChangeXy) + "/route", {
      method: "POST", body: JSON.stringify(body),
    });
    const c = res.change || {};
    toast("已改：" + (ROUTE_TEXT[c.old_route] || c.old_route || "") + " → " +
      (ROUTE_TEXT[c.new_route] || c.new_route) + "，库存 " + (c.inventory_boxes || 0) + " 箱");
    hideRouteChangeModal();
    previewTracking();
  } catch (e) {
    toast(e.message, "err");
  } finally {
    btn.disabled = false;
  }
}

// ---------------- 主题 ----------------
function initTheme() {
  const saved = localStorage.getItem("theme") || "light";
  document.documentElement.setAttribute("data-theme", saved);
  const btn = $("#themeToggle");
  if (btn) btn.textContent = saved === "dark" ? "☀️" : "🌙";
}

function toggleTheme() {
  const current = document.documentElement.getAttribute("data-theme") || "light";
  const next = current === "dark" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", next);
  localStorage.setItem("theme", next);
  const btn = $("#themeToggle");
  if (btn) btn.textContent = next === "dark" ? "☀️" : "🌙";
}

// ---------------- 初始化 ----------------
async function init() {
  await checkLogin();
  initTheme();
  initTabs();
  loadTemplates();

  $("#btnLogout")?.addEventListener("click", async () => {
    try { await api("/api/logout", { method: "POST" }); } catch (e) {}
    window.location.href = "/login";
  });
  $("#themeToggle")?.addEventListener("click", toggleTheme);

  // 模板管理
  $("#btnNewTemplate")?.addEventListener("click", () => showTemplateModal());
  $("#btnGenerateNext")?.addEventListener("click", generateNextMonthTemplates);
  $("#btnSaveTemplate")?.addEventListener("click", saveTemplate);
  $("#btnCancelTemplate")?.addEventListener("click", hideTemplateModal);
  $("#tplExcelInput")?.addEventListener("change", handleTplExcelUpload);
  $("#btnBatchDelete")?.addEventListener("click", batchDeleteTemplates);

  // 订单绑定（模板列表+导入XY）
  initBindEvents();
  $("#excelUploadInput")?.addEventListener("change", handleExcelUpload);

  // 预览
  $("#btnPreview")?.addEventListener("click", previewTracking);
  // 运输方式纠正弹窗（admin）
  $("#routeChangeRoute")?.addEventListener("change", (e) => fillRouteChangeTemplates(e.target.value));
  $("#btnSaveRouteChange")?.addEventListener("click", saveRouteChange);
  $("#btnCancelRouteChange")?.addEventListener("click", hideRouteChangeModal);
  $("#routeChangeModal")?.addEventListener("click", (e) => { if (e.target.id === "routeChangeModal") hideRouteChangeModal(); });
  $("#previewOrderInput")?.addEventListener("keydown", (e) => { if (e.key === "Enter") previewTracking(); });
}

init();
