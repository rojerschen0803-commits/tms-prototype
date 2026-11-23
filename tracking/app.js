"use strict";

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);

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

// ---------------- 异常预警 ----------------
async function loadAlerts() {
  const panel = $("#alertsPanel");
  try {
    const alerts = await api("/api/tracking-viz/alerts");
    if (!alerts.length) {
      panel.innerHTML = '<div class="alert-card alert-info">✅ 当前无异常预警</div>';
      return;
    }
    panel.innerHTML = alerts.map(a => {
      const cls = a.level === "error" ? "alert-error" : "alert-warning";
      return `<div class="alert-card ${cls}">${esc(a.message)}</div>`;
    }).join("");
  } catch (e) {
    panel.innerHTML = `<div class="alert-card alert-error">加载预警失败: ${esc(e.message)}</div>`;
  }
}

// ---------------- 柜子位置 ----------------
async function loadContainers() {
  const panel = $("#containersPanel");
  try {
    const list = await api("/api/tracking-viz/containers");
    if (!list.length) {
      panel.innerHTML = "<p style='color:var(--text-3);font-size:13px;'>暂无带位置数据的柜子</p>";
      return;
    }
    panel.innerHTML = list.map(c => {
      const statusText = c.last_location ? `📍 ${esc(c.last_location)}` : (c.ship_eta ? `ETA ${esc(c.ship_eta)}` : "暂无位置");
      const shipInfo = c.ship_etd ? `开船 ${esc(c.ship_etd)}` : "";
      return `
        <div class="location-card" style="margin-bottom:10px;">
          <div class="location-header">
            <strong>${esc(c.container_no)}</strong>
            <span style="font-size:12px;color:var(--text-3);">${c.attr || ""}</span>
          </div>
          <div style="font-size:13px;">${statusText}</div>
          <div class="location-meta">${shipInfo} ${c.order_count ? `· ${c.order_count} 单` : ""}</div>
        </div>
      `;
    }).join("");
  } catch (e) {
    panel.innerHTML = `<p style="color:#ef4444;font-size:13px;">加载失败: ${esc(e.message)}</p>`;
  }
}

// ---------------- 订单时间轴 ----------------
async function searchOrderTimeline() {
  const input = $("#orderSearch");
  const panel = $("#timelinePanel");
  const q = input.value.trim();
  if (!q) { toast("请输入订单号"); return; }
  panel.innerHTML = "查询中...";
  try {
    // 先搜索订单
    const results = await api(`/api/search?q=${encodeURIComponent(q)}`);
    if (!results.length) {
      panel.innerHTML = "<p style='color:var(--text-3);'>未找到该订单</p>";
      return;
    }
    const order = results[0];
    const timeline = await api(`/api/tracking-viz/orders/${order.id}/timeline`);
    const events = timeline.events || [];
    if (!events.length) {
      panel.innerHTML = `<p style="color:var(--text-3);">订单 ${esc(order.order_no)} 暂无物流轨迹数据</p>`;
      return;
    }
    panel.innerHTML = `
      <div style="margin-bottom:8px;font-weight:500;">订单: ${esc(order.order_no)} · ${esc(order.category || "")}</div>
      ${events.map(e => `
        <div class="timeline-item">
          <div class="timeline-dot ${e.is_abnormal ? 'abnormal' : ''}"></div>
          <div class="timeline-content">
            <div class="timeline-time">${esc(e.event_time)} ${esc(e.location)}</div>
            <div class="timeline-desc">${esc(e.description)} ${e.status ? `<span style="color:var(--text-3);font-size:12px;">[${esc(e.status)}]</span>` : ""}</div>
          </div>
        </div>
      `).join("")}
    `;
  } catch (e) {
    panel.innerHTML = `<p style="color:#ef4444;">查询失败: ${esc(e.message)}</p>`;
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
  loadAlerts();
  loadContainers();

  $("#btnLogout")?.addEventListener("click", async () => {
    try { await api("/api/logout", { method: "POST" }); } catch (e) {}
    window.location.href = "/login";
  });
  $("#themeToggle")?.addEventListener("click", toggleTheme);
  $("#btnSearchOrder")?.addEventListener("click", searchOrderTimeline);
  $("#orderSearch")?.addEventListener("keydown", (e) => { if (e.key === "Enter") searchOrderTimeline(); });
}

init();
