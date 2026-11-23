"use strict";
/* 管理员管理页（v15.3.8 新建）：TMS 员工账号 = users 表 —— 添加 / 编辑（显示名称、角色、启用 / 停用）/ 重置密码。
   接口：GET /api/admins（列表 + 角色 + CSRF 令牌）、POST /api/admins、PUT /api/admins/<id>、POST /api/admins/<id>/password，
   只有管理员；写请求带 X-CSRF-Token。账号建好后不可改、不提供删除（停用即可）；自己那一行的角色 / 状态不能改。
   规则以后端为准（plugins/admins/models.py），这里的校验只是提前提示。 */

const $ = (sel) => document.querySelector(sel);

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#39;"}[c]));
}

let ACCOUNTS = [];
let ROLES = [];
let ME_ID = null;
let CSRF = "";
let PW_MIN = 12;
let PW_MAX = 128;
let editing = null;      // null = 添加；否则是正在编辑的账号
let resetting = null;    // 正在重置密码的账号

const USERNAME_RE = /^[A-Za-z0-9][A-Za-z0-9._@-]{2,63}$/;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;

async function api(url, opts = {}) {
  const method = (opts.method || "GET").toUpperCase();
  const headers = Object.assign({}, opts.headers || {});
  let body = opts.body;
  if (body !== undefined && typeof body !== "string") body = JSON.stringify(body);
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (method !== "GET" && CSRF) headers["X-CSRF-Token"] = CSRF;
  let res;
  try {
    res = await fetch(url, { method, headers, body, credentials: "same-origin", cache: "no-store" });
  } catch (e) {
    throw new Error("网络错误，请稍后再试");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401) { window.location.href = "/login"; }
    const err = new Error(data.error || `请求失败 (${res.status})`);
    err.status = res.status;
    err.code = data.code || "";
    throw err;
  }
  return data;
}

function toast(msg, type = "ok") {
  const t = document.createElement("div");
  t.className = `toast-item ${type}`;
  t.textContent = msg;
  const el = $("#toast");
  if (el) el.appendChild(t);
  setTimeout(() => t.remove(), 4500);
}

function setMessage(id, text) {
  const box = document.getElementById(id);
  if (!box) return;
  box.textContent = text || "";
  box.hidden = !text;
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

async function checkLogin() {
  try {
    const r = await fetch("/api/me", { credentials: "same-origin", cache: "no-store" });
    if (!r.ok) { window.location.href = "/login"; return null; }
    const u = await r.json();
    const topUser = $("#topUser");
    if (topUser) topUser.textContent = (u.nickname || u.username) + (u.role === "admin" ? " 👑" : "");
    return u;
  } catch (e) { window.location.href = "/login"; return null; }
}

function fmtTime(v) {
  return v ? esc(String(v).slice(0, 16)) : "—";
}

// ---------------------------------------------------------------- 列表
async function loadAccounts() {
  try {
    const data = await api("/api/admins");
    ACCOUNTS = data.accounts || [];
    ROLES = data.roles || [];
    ME_ID = data.me;
    CSRF = data.csrf_token || CSRF;
    PW_MIN = data.password_min || PW_MIN;
    PW_MAX = data.password_max || PW_MAX;
    renderAccounts();
  } catch (e) {
    $("#accountList").innerHTML = `<div class="empty">加载失败：${esc(e.message)}</div>`;
  }
}

function renderAccounts() {
  const box = $("#accountList");
  if (!ACCOUNTS.length) { box.innerHTML = '<div class="empty">还没有账号</div>'; return; }
  const rows = ACCOUNTS.map((a) => {
    const known = ROLES.some((r) => r.value === a.role);
    return `<tr data-id="${a.id}" class="${a.enabled ? "" : "am-off"}">
      <td class="col-username">${esc(a.username)}${a.is_self ? '<span class="am-self">我</span>' : ""}</td>
      <td class="col-nickname">${esc(a.nickname) || "—"}</td>
      <td class="col-role"><span class="am-role${known ? "" : " bad"}">${esc(a.role_label)}</span></td>
      <td class="col-status"><span class="am-status ${a.enabled ? "on" : "off"}">${a.enabled ? "启用" : "已停用"}</span></td>
      <td class="col-created">${fmtTime(a.created_at)}</td>
      <td class="col-reset">${fmtTime(a.password_reset_at)}</td>
      <td class="col-ops">
        <button class="btn btn-ghost btn-sm am-edit" type="button" data-id="${a.id}">✏️ 编辑</button>
        <button class="btn btn-ghost btn-sm am-reset" type="button" data-id="${a.id}">🔑 重置密码</button>
      </td>
    </tr>`;
  }).join("");
  box.innerHTML = `<div class="am-table-card"><table class="am" id="accountTable">
    <thead><tr><th class="col-username">账号</th><th class="col-nickname">显示名称</th><th class="col-role">角色</th>
      <th class="col-status">状态</th><th class="col-created">创建时间</th><th class="col-reset">最近重置密码</th><th class="col-ops">操作</th></tr></thead>
    <tbody>${rows}</tbody></table></div>`;
  box.querySelectorAll(".am-edit").forEach((b) => b.addEventListener("click", () => openEdit(+b.dataset.id)));
  box.querySelectorAll(".am-reset").forEach((b) => b.addEventListener("click", () => openReset(+b.dataset.id)));
}

function findAccount(id) {
  return ACCOUNTS.find((a) => a.id === id) || null;
}

// ---------------------------------------------------------------- 密码
function generatePassword(length = 16) {
  // 去掉容易看错的 0 O o 1 l I；至少一个大写、一个小写、一个数字
  const upper = "ABCDEFGHJKLMNPQRSTUVWXYZ", lower = "abcdefghijkmnpqrstuvwxyz", digits = "23456789", extra = "-_.@";
  const all = upper + lower + digits + extra;
  const pick = (set) => {
    const limit = 256 - (256 % set.length);
    const buf = new Uint8Array(1);
    for (;;) { crypto.getRandomValues(buf); if (buf[0] < limit) return set[buf[0] % set.length]; }
  };
  for (;;) {
    let s = "";
    for (let i = 0; i < length; i++) s += pick(all);
    if (/[A-Z]/.test(s) && /[a-z]/.test(s) && /[0-9]/.test(s)) return s;
  }
}

function passwordProblem(pw, username) {
  if (pw.length < PW_MIN || pw.length > PW_MAX || !pw.trim()) return `密码需为 ${PW_MIN}–${PW_MAX} 个字符`;
  if (CONTROL_RE.test(pw)) return "密码不能含换行、制表符等控制字符";
  if (username && pw.trim().toLowerCase() === username.trim().toLowerCase()) return "密码不能和账号相同";
  return "";
}

async function copyText(input) {
  const text = input.value;
  if (!text) return false;
  try {
    if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return true; }
  } catch (e) { /* 退回下面的老办法 */ }
  input.focus();
  input.select();
  try { return document.execCommand("copy"); } catch (e) { return false; }
}

// ---------------------------------------------------------------- 添加 / 编辑
function fillRoles(selected) {
  $("#fRole").innerHTML = ROLES.map((r) => `<option value="${esc(r.value)}">${esc(r.label)}</option>`).join("");
  // 老数据里角色不在三种之内时补一个选项显示它（select 会静默吃掉不存在的 value）
  if (selected && !ROLES.some((r) => r.value === selected)) {
    $("#fRole").insertAdjacentHTML("afterbegin", `<option value="${esc(selected)}" disabled>${esc(selected)}（不能登录员工端）</option>`);
  }
  $("#fRole").value = selected || "user";
}

function openModal(id) { document.getElementById(id).style.display = "flex"; }
function closeModal(id) { document.getElementById(id).style.display = "none"; }

function openAdd() {
  editing = null;
  $("#accountTitle").textContent = "添加账号";
  $("#fUsername").value = "";
  $("#fUsername").readOnly = false;
  $("#fNickname").value = "";
  fillRoles("user");
  $("#fRole").disabled = false;
  $("#fEnabledItem").hidden = true;
  $("#fPasswordItem").hidden = false;
  $("#fPassword").value = "";
  $("#fPassword").placeholder = `${PW_MIN}–${PW_MAX} 个字符`;
  setMessage("accountMessage", "");
  openModal("accountMask");
  $("#fUsername").focus();
}

function openEdit(id) {
  const a = findAccount(id);
  if (!a) return;
  editing = a;
  $("#accountTitle").textContent = "编辑账号";
  $("#fUsername").value = a.username;
  $("#fUsername").readOnly = true;
  $("#fNickname").value = a.nickname || "";
  fillRoles(a.role);
  $("#fRole").disabled = !!a.is_self;
  $("#fRole").title = a.is_self ? "不能修改自己的角色（请另一位管理员操作）" : "";
  $("#fEnabledItem").hidden = false;
  $("#fEnabled").value = a.enabled ? "1" : "0";
  $("#fEnabled").disabled = !!a.is_self;
  $("#fEnabled").title = a.is_self ? "不能停用自己的账号" : "";
  $("#fPasswordItem").hidden = true;
  setMessage("accountMessage", "");
  openModal("accountMask");
  $("#fNickname").focus();
}

async function saveAccount() {
  const nickname = $("#fNickname").value.trim();
  const role = $("#fRole").value;
  setMessage("accountMessage", "");
  if (nickname.length > 40) { setMessage("accountMessage", "显示名称最多 40 个字符"); return; }
  const btn = $("#accountSave");
  try {
    btn.disabled = true;
    if (!editing) {
      const username = $("#fUsername").value.trim();
      const password = $("#fPassword").value;
      if (!USERNAME_RE.test(username)) { setMessage("accountMessage", "账号需为 3–64 位英文字母、数字或 . _ @ -，并以字母或数字开头"); return; }
      const bad = passwordProblem(password, username);
      if (bad) { setMessage("accountMessage", bad); return; }
      const res = await api("/api/admins", { method: "POST", body: { username, nickname, role, password } });
      closeModal("accountMask");
      toast(`已添加账号 ${res.account.username}（${res.account.role_label}），请把初始密码告诉本人`);
    } else {
      const body = { nickname };
      if (!editing.is_self) {
        body.role = role;
        body.enabled = $("#fEnabled").value === "1";
      }
      if (!editing.is_self && editing.enabled && !body.enabled
          && !confirm(`确定停用「${editing.username}」？\n\n停用后这个账号马上退出登录、不能再登录，随时可以在这里重新启用。`)) return;
      const res = await api(`/api/admins/${editing.id}`, { method: "PUT", body });
      closeModal("accountMask");
      toast(res.changed && res.changed.length ? `已保存 ${res.account.username}` : "没有改动");
    }
    await loadAccounts();
  } catch (e) {
    setMessage("accountMessage", e.message);
  } finally {
    btn.disabled = false;
  }
}

// ---------------------------------------------------------------- 重置密码
function openReset(id) {
  const a = findAccount(id);
  if (!a) return;
  resetting = a;
  $("#pwTarget").innerHTML = `账号 <b>${esc(a.username)}</b>${a.nickname ? "（" + esc(a.nickname) + "）" : ""}${a.is_self ? " —— 这是你自己的账号" : ""}`;
  $("#pwNew").value = "";
  $("#pwNew").placeholder = `${PW_MIN}–${PW_MAX} 个字符`;
  setMessage("pwMessage", "");
  openModal("pwMask");
  $("#pwNew").focus();
}

async function savePassword() {
  const a = resetting;
  if (!a) return;
  const password = $("#pwNew").value;
  const bad = passwordProblem(password, a.username);
  setMessage("pwMessage", bad);
  if (bad) return;
  const tip = a.is_self
    ? "确定重置你自己的密码？\n\n当前页面保持登录；其它浏览器 / 电脑上的登录会退出。"
    : `确定重置「${a.username}」的密码？\n\n这个账号已登录的页面会马上退出，需要用新密码重新登录。`;
  if (!confirm(tip)) return;
  const btn = $("#pwSave");
  try {
    btn.disabled = true;
    await api(`/api/admins/${a.id}/password`, { method: "POST", body: { password } });
    closeModal("pwMask");
    toast(a.is_self ? "已重置你自己的密码" : `已重置 ${a.username} 的密码，请把新密码告诉本人`);
    await loadAccounts();
  } catch (e) {
    setMessage("pwMessage", e.message);
  } finally {
    btn.disabled = false;
  }
}

// ---------------------------------------------------------------- 入口
function bind() {
  $("#btnRefresh").addEventListener("click", loadAccounts);
  $("#btnAdd").addEventListener("click", openAdd);
  $("#accountSave").addEventListener("click", saveAccount);
  $("#accountCancel").addEventListener("click", () => closeModal("accountMask"));
  $("#accountClose").addEventListener("click", () => closeModal("accountMask"));
  $("#fPasswordGen").addEventListener("click", () => { $("#fPassword").value = generatePassword(); });
  $("#pwGen").addEventListener("click", () => { $("#pwNew").value = generatePassword(); });
  $("#pwCopy").addEventListener("click", async () => { toast((await copyText($("#pwNew"))) ? "已复制" : "复制失败，请手动选中复制", "ok"); });
  $("#pwSave").addEventListener("click", savePassword);
  $("#pwCancel").addEventListener("click", () => closeModal("pwMask"));
  $("#pwClose").addEventListener("click", () => closeModal("pwMask"));
  $("#btnLogout").addEventListener("click", async () => {
    try { await api("/api/logout", { method: "POST" }); } catch (e) { /* 照样回登录页 */ }
    window.location.href = "/login";
  });
}

// 走查 / 排障用：页面函数挂到 window（与其它员工页一致）
Object.assign(window, { amLoad: loadAccounts, amOpenAdd: openAdd, amOpenEdit: openEdit, amOpenReset: openReset,
                        amSaveAccount: saveAccount, amSavePassword: savePassword, amGeneratePassword: generatePassword });

document.addEventListener("DOMContentLoaded", async () => {
  initTheme();
  bind();
  const me = await checkLogin();
  if (!me) return;
  if (me.role !== "admin") { $("#accountList").innerHTML = '<div class="empty">仅管理员可以使用管理员管理</div>'; return; }
  await loadAccounts();
});
