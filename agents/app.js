"use strict";
/* 代理商管理页（v15.2.2 新建；v15.2.3：代理商 = 同行公司）
   一张列表：管理员看到全部同行公司（分公司 / 代理）+ 还没建成同行的代理商（含系统默认的虾远）；普通员工看 /api/agents 那份代理商。
   一个弹窗：按行的类型显示公司代码 / 海鸥客户 ID / 订单号前缀 / 简称 / 账单资料（分公司没有前缀与账单资料）。
   新增只有管理员（走 /api/peer/staff/companies：代理保存即建成代理商，前缀撞上还没主人的代理商 → 确认后合并为同一条记录）；
   还没建成同行的代理商可以「建同行」（同一接口，merge_agent_id = 它自己）。
   接口一行没动：/api/agents* 全体员工；/api/peer/staff/companies|accounts|audit 只有管理员，非 GET 的 /api/peer/ 请求带 X-CSRF-Token。
   页面不带功能说明文字（15.2.3 需求 #2）：提示只在出错 / 保存后以 toast 给。 */

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#39;"}[c]));
}

let ME = null;          // /api/me：{username, role, nickname}
let CSRF = "";          // 同行模块的 CSRF（只有管理员会去拿；非 GET 的 /api/peer/ 请求都带上）

async function api(url, opts = {}) {
  const method = (opts.method || "GET").toUpperCase();
  const isFileUpload = opts.body instanceof FormData;
  const headers = Object.assign({}, opts.headers || {});
  if (!isFileUpload && opts.body && typeof opts.body !== "string") opts = Object.assign({}, opts, { body: JSON.stringify(opts.body) });
  if (!isFileUpload && opts.body) headers["Content-Type"] = "application/json";
  if (method !== "GET" && url.startsWith("/api/peer/") && CSRF) headers["X-CSRF-Token"] = CSRF;
  let res;
  try {
    res = await fetch(url, Object.assign({ credentials: "same-origin" }, opts, { headers }));
  } catch (e) {
    throw new Error("网络错误");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data.error || `请求失败 (${res.status})`;
    if (res.status === 401 || msg === "未登录") { window.location.href = "/login"; }
    const err = new Error(msg);
    err.status = res.status;
    err.code = data.code || "";
    err.payload = data;
    throw err;
  }
  return data;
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

function toast(msg, type = "ok") {
  const t = document.createElement("div");
  t.className = `toast-item ${type}`;
  t.textContent = msg;
  const el = $("#toast");
  if (el) el.appendChild(t);
  setTimeout(() => t.remove(), 3500);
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

// 表单内 / 页面顶部的提示条：text 为空就收起
function setMessage(id, text, isError = false) {
  const box = document.getElementById(id);
  if (!box) return;
  box.textContent = text || "";
  box.hidden = !text;
  box.classList.toggle("err", !!text && isError);
}

function fmtDate(value) {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function isAdmin() { return !!ME && ME.role === "admin"; }

// ---------------- 页签 ----------------
const VIEWS = ["agents", "accounts", "audit"];
let currentView = "agents";

function switchView(name) {
  if (!VIEWS.includes(name)) return;
  if (name !== "agents" && !isAdmin()) return;
  currentView = name;
  VIEWS.forEach((key) => {
    const panel = $("#view-" + key);
    if (panel) panel.hidden = key !== name;
  });
  $$("[data-ac-view]").forEach((btn) => {
    const active = btn.dataset.acView === name;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", String(active));
  });
  if (name === "audit" && !auditState.events.length && !auditState.busy) loadAudit();
  try { history.replaceState(null, "", "#" + name); } catch (_) { /* 无所谓 */ }
}

function bindTabs() {
  $$("[data-ac-view]").forEach((btn) => btn.addEventListener("click", () => switchView(btn.dataset.acView)));
}

/* ======================================================================
   ① 代理商 = 同行公司
   行模型（listRows）：管理员 = 同行公司 + 还没建成同行的代理商（含系统默认的虾远 = 总部）；普通员工 = 代理商。
   类型（15.2.4）：1 总部 / 2 分公司 / 3 代理，弹窗里可改；总部只有虾远（固定），挂在虾远下的老分公司类型也固定。
   弹窗模式（agentEditing.mode）：
     agent               直接改一条代理商（PUT /api/agents/<id>）：默认行、还没建成同行的代理商、普通员工看到的任何一行
     company-new         新增同行公司（POST /api/peer/staff/companies；保存即建成代理商（类型 2 / 3），账单资料随后 PUT 到它身上）
     company-edit        编辑同行公司（PUT companies/<id>；代理的账单资料随后 PUT 到它的代理商）
     company-from-agent  把还没建成同行的代理商建成同行（POST companies + merge_agent_id，类型可选、前缀锁定为它自己的）
   订单号前缀唯一、且两个前缀不能互为前缀 —— 后端会再挡一遍，这里只是把错误提前说清楚。
   图片走单独的上传接口（multipart），所以保存分两步：先存文字拿到 id，再传图 / 删图。
   ====================================================================== */
let AGENTS = [];
let COMPANIES = [];
let ACCOUNTS = [];
let adminLoaded = false;        // 管理员：公司 / 账号拉到之后才画列表（免得先画一版只有代理商的）
let adminReadSequence = 0;
const KIND_LABELS = { 1: "总部", 2: "分公司", 3: "代理" };   // 与 core/agent_links.KIND_LABELS 一致（15.2.4）
const KIND_AGENT = 3;                                        // v15.3.2：海鸥客户ID / OMS 只属于「代理」
const AGENT_TEXT_FIELDS = [
  // [input id, 字段名] —— 与 core/agent_bill.TEXT_KEYS 一致（tests/test_v15019 钉着）
  ["agentEnglishName", "english_name"],
  ["agentBankAccount", "bank_account"],
  ["agentBankAccountName", "bank_account_name"],
  ["agentBankName", "bank_name"],
  ["agentBankCode", "bank_code"],
];
const AGENT_IMAGE_KINDS = [["logo", "Logo"], ["wechat_qr", "微信收款码"], ["alipay_qr", "支付宝收款码"]];
const AGENT_IMAGE_MAX = 5 * 1024 * 1024;   // 与后端 core/agent_bill.IMAGE_MAX_BYTES 一致
let agentEditing = null;                    // { mode, agent, company }
let agentImgState = {};                     // kind -> { has, url, meta, file, previewUrl, remove }

async function loadAgents() {
  const box = $("#agentList");
  try {
    AGENTS = await api("/api/agents");
  } catch (e) {
    box.innerHTML = `<div class="empty">加载失败：${esc(e.message)}</div>`;
    return;
  }
  renderAgents();
}

function agentById(id) {
  return id ? AGENTS.find((a) => Number(a.id) === Number(id)) || null : null;
}

// 账单资料齐不齐：缺的项账单上就不印，列表上一眼看得出来
function agentBillChips(a) {
  if (!a) return '<span class="sub">—</span>';
  const img = a.images || {};
  const items = [
    ["Logo", !!img.logo],
    ["英文名", !!(a.english_name || "").trim()],
    ["对公账户", !!(a.bank_account || "").trim()],
    ["微信", !!img.wechat_qr],
    ["支付宝", !!img.alipay_qr],
  ];
  return items.map(([t, on]) => `<span class="ag-chip ${on ? "on" : "off"}">${on ? "✓" : "–"} ${t}</span>`).join("");
}

function kindTag(kind) {
  const k = Number(kind) || 3;
  return ["kind" + k, KIND_LABELS[k] || KIND_LABELS[3]];
}

// 这家同行有自己的代理商（15.2.1 ~ 15.2.3 挂在虾远下的老分公司没有：它挂的是默认代理商）
function companyHasOwnAgent(c) {
  return !!(c && c.inventory_agent_id && c.agent_is_default === false);
}

function agentRow(a) {
  const peer = !!a.peer_company_id;          // 普通员工视角：这家代理商就是某家同行（同一条记录）
  return {
    key: "a:" + a.id, agent: a, company: null, peer,
    name: a.full_name, english: a.english_name || "",
    kind: kindTag(a.kind),
    code: "", haiou: "", prefix: a.order_prefix || "", short: a.short_name || "",
    bill: a, status: null,
    ops: (a.is_default || peer) ? ["edit"] : isAdmin() ? ["edit", "link", "del"] : ["edit", "del"],
  };
}

// 列表的行模型
function listRows() {
  const rows = [];
  if (isAdmin()) {
    for (const c of COMPANIES) {
      const own = companyHasOwnAgent(c);
      const agent = own ? agentById(c.inventory_agent_id) : null;
      rows.push({
        key: "c:" + c.id, company: c, agent, peer: false,
        name: c.name, english: agent ? agent.english_name || "" : "",
        kind: kindTag(c.kind),
        code: c.code || "", haiou: c.haiou_customer_id || "",
        prefix: own ? (c.agent_order_prefix || "") : "", short: own ? (c.agent_short_name || "") : "",
        bill: own ? agent : null,
        status: c.enabled ? ["on", "已启用"] : ["off", "已停用"],
        ops: ["edit", "accounts", c.enabled ? "disable" : "enable", "del"],
      });
    }
    const linked = new Set(COMPANIES.filter(companyHasOwnAgent).map((c) => Number(c.inventory_agent_id)));
    for (const a of AGENTS) {
      if (linked.has(Number(a.id)) || a.peer_company_id) continue;
      rows.push(agentRow(a));
    }
  } else {
    for (const a of AGENTS) rows.push(agentRow(a));
  }
  // 系统默认的虾远排最前
  rows.sort((x, y) => Number(!!(y.agent && y.agent.is_default)) - Number(!!(x.agent && x.agent.is_default)));
  return rows;
}

const OPS = {
  edit: '<button class="btn btn-ghost btn-sm ag-edit">编辑</button>',
  accounts: '<button class="btn btn-ghost btn-sm ag-accounts">账号</button>',
  disable: '<button class="btn btn-danger-ghost btn-sm ag-toggle">停用</button>',
  enable: '<button class="btn btn-primary btn-sm ag-toggle">启用</button>',
  link: '<button class="btn btn-ghost btn-sm ag-link">建同行</button>',
  del: '<button class="icon-btn ag-del">🗑️</button>',
};

function renderAgents() {
  const box = $("#agentList");
  if (isAdmin() && !adminLoaded) { box.innerHTML = '<div class="empty">加载中…</div>'; return; }
  const rows = listRows();
  if (!rows.length) { box.innerHTML = '<div class="empty">暂无数据</div>'; return; }
  const admin = isAdmin();
  const head = ["名称", "类型"].concat(admin ? ["公司代码", "海鸥客户 ID"] : []).concat(["前缀 · 简称", "账单资料"]).concat(admin ? ["状态"] : []).concat(["操作"]);
  const body = rows.map((r) => {
    const cells = [
      `<td class="ag-name">${esc(r.name)}${r.peer ? ' <span class="tag kind2 ag-peer">同行</span>' : ""}${r.english ? `<div class="ag-en">${esc(r.english)}</div>` : ""}</td>`,
      `<td><span class="tag ${r.kind[0]}">${esc(r.kind[1])}</span></td>`,
    ];
    if (admin) cells.push(`<td class="mono">${esc(r.code || "—")}</td>`, `<td class="mono">${esc(r.haiou || "—")}</td>`);
    cells.push(
      `<td>${r.prefix ? `<span class="ag-prefix">${esc(r.prefix)}</span>` : "—"}${r.short ? `<div class="sub">${esc(r.short)}</div>` : ""}</td>`,
      `<td class="ag-bill">${agentBillChips(r.bill)}</td>`,
    );
    if (admin) cells.push(`<td>${r.status ? `<span class="tag ${r.status[0]}">${r.status[1]}</span>` : "—"}</td>`);
    cells.push(`<td class="ops">${r.ops.map((k) => OPS[k]).join("")}</td>`);
    return `<tr data-key="${esc(r.key)}">${cells.join("")}</tr>`;
  }).join("");
  box.innerHTML = `<div class="table-card"><table class="ac agent-table">
    <thead><tr>${head.map((h) => `<th>${h}</th>`).join("")}</tr></thead>
    <tbody>${body}</tbody></table></div>`;
}

function textVal(id) { return $("#" + id).value.trim(); }
function billBody() { const b = {}; AGENT_TEXT_FIELDS.forEach(([id, key]) => { b[key] = textVal(id); }); return b; }
function companyMode() { return !!agentEditing && agentEditing.mode !== "agent"; }
function editingKind() { return Number($("#agentKind").value) || 3; }
// 还没有自己代理商的同行（15.2.1 ~ 15.2.3 挂在虾远下的「分公司」、15.2.0 只填了海鸥客户ID的）：前缀 / 简称选填 —— 填了前缀即建出
// 自己的代理商（撞上还没主人的代理商 → 确认后合并成同一条）；账单资料属于代理商，挂上之前不显示
function legacyCompany(e) {
  return !!(e && e.mode === "company-edit" && e.company && !companyHasOwnAgent(e.company));
}

// 按模式显隐弹窗里的格子：公司代码、海鸥客户 ID（选填）只有同行公司有；类型 / 前缀 / 简称每种模式都有；账单资料属于代理商（老同行挂上之前没有）
function applyAgentKind() {
  const e = agentEditing;
  if (!e) return;
  const company = companyMode();
  const isDefault = !!(e.agent && e.agent.is_default);     // 系统默认代理商（虾远）= 总部，固定
  const legacy = legacyCompany(e);
  $("#agentKindItem").hidden = false;
  // 总部只有虾远一家：这个选项只在它自己的弹窗里出现、且锁定；其余可在 分公司 / 代理 之间改（后端同样校验：老同行要先填前缀挂上代理商）
  $("#agentKind").querySelector('option[value="1"]').hidden = !isDefault;
  if (isDefault) $("#agentKind").value = "1";
  else if (Number($("#agentKind").value) === 1) $("#agentKind").value = "3";
  $("#agentKind").disabled = isDefault;
  const kind = editingKind();
  $("#agentCodeItem").hidden = !company;
  // v15.3.2：海鸥客户ID 只属于「代理」—— 分公司不显示、清空；代理显示且必填（后端同样校验）
  const showHaiou = company && kind === KIND_AGENT;
  $("#agentHaiouItem").hidden = !showHaiou;
  $("#agentHaiouItem").querySelector("label i").hidden = !showHaiou;
  if (!showHaiou) $("#agentHaiou").value = "";
  $("#agentPrefixItem").hidden = false;
  $("#agentShortNameItem").hidden = false;
  $("#agentPrefixItem").querySelector("label i").hidden = legacy;      // 老同行的前缀选填，不标 *
  $("#agentBillSections").hidden = legacy;
  // 默认行（XY）的前缀不可改（库里所有 XY 开头的单都挂在它身上）；从代理商建同行时前缀锁定为它自己的
  $("#agentPrefix").disabled = isDefault || e.mode === "company-from-agent";
}

function openAgentEditor(target, mode) {
  mode = mode || "agent";
  const company = mode === "company-edit" ? target : null;
  // 还没有自己代理商的老同行：它挂的虾远不是「它的」代理商 —— 弹窗里不带虾远的类型（总部）/ 前缀 / 简称 / 账单资料
  const agent = mode === "company-edit" ? (companyHasOwnAgent(target) ? agentById(target.inventory_agent_id) : null) : (mode === "company-new" ? null : target);
  agentEditing = { mode, agent, company };
  const titles = {
    "agent": `编辑 · ${agent ? (agent.display_name || agent.full_name || "") : ""}`,
    "company-new": "新增",
    "company-edit": `编辑 · ${company ? company.name : ""}`,
    "company-from-agent": `建同行 · ${agent ? agent.full_name : ""}`,
  };
  $("#agentTitle").textContent = titles[mode];
  $("#agentKind").value = String(Number(company ? company.kind : (agent ? agent.kind : 0)) || 3);
  $("#agentFullName").value = company ? company.name || "" : (agent ? agent.full_name || "" : "");
  $("#agentCode").value = company ? company.code || "" : "";
  $("#agentHaiou").value = company ? company.haiou_customer_id || "" : "";
  const ownCompanyAgent = !!company && companyHasOwnAgent(company);
  $("#agentPrefix").value = company ? (ownCompanyAgent ? company.agent_order_prefix || (agent ? agent.order_prefix : "") || "" : "") : (agent ? agent.order_prefix || "" : "");
  $("#agentShortName").value = company ? (ownCompanyAgent ? company.agent_short_name || (agent ? agent.short_name : "") || "" : "") : (agent ? agent.short_name || "" : "");
  AGENT_TEXT_FIELDS.forEach(([id, key]) => { $("#" + id).value = (agent && agent[key]) || ""; });
  Object.values(agentImgState).forEach((st) => { if (st.previewUrl) URL.revokeObjectURL(st.previewUrl); });
  agentImgState = {};
  const imgs = (agent && agent.images) || {};
  AGENT_IMAGE_KINDS.forEach(([kind]) => {
    const m = imgs[kind];
    agentImgState[kind] = {
      has: !!m,
      url: m ? `/api/agents/${agent.id}/images/${kind}?v=${encodeURIComponent(m.updated_at || "")}` : "",
      meta: m || null, file: null, previewUrl: "", remove: false,
    };
    renderAgentImage(kind);
  });
  applyAgentKind();
  $("#agentMask").style.display = "flex";
  $("#agentFullName").focus();
}

function closeAgentEditor() { $("#agentMask").style.display = "none"; }

function fmtKB(n) {
  return n >= 1048576 ? (n / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(n / 1024)) + " KB";
}

function renderAgentImage(kind) {
  const st = agentImgState[kind];
  const box = $(`#agentEditView .agent-img[data-kind="${kind}"]`);
  const src = st.file ? st.previewUrl : (st.has && !st.remove ? st.url : "");
  let meta = "未上传";
  if (st.file) meta = `待保存 · ${esc(st.file.name)} · ${fmtKB(st.file.size)}`;
  else if (st.has && st.remove) meta = "保存后移除";
  else if (st.has && st.meta) meta = `${st.meta.mime === "image/jpeg" ? "JPG" : "PNG"} ${st.meta.width}×${st.meta.height} · ${fmtKB(st.meta.size)}`;
  box.innerHTML = `
    <div class="agent-img-preview">${src ? `<img src="${esc(src)}" alt="">` : "<span>无</span>"}</div>
    <div class="agent-img-ops">
      <label class="btn btn-ghost btn-sm">选择图片<input type="file" accept="image/png,image/jpeg" hidden></label>
      ${(st.file || (st.has && !st.remove)) ? '<button type="button" class="btn btn-ghost btn-sm agent-img-rm">移除</button>' : ""}
      ${(st.has && st.remove && !st.file) ? '<button type="button" class="btn btn-ghost btn-sm agent-img-undo">撤销移除</button>' : ""}
      <div class="agent-img-meta">${meta}</div>
    </div>`;
}

function onAgentImageEvent(e) {
  const box = e.target.closest(".agent-img[data-kind]");
  if (!box) return;
  const kind = box.dataset.kind;
  const st = agentImgState[kind];
  if (!st) return;
  if (e.type === "change" && e.target.type === "file") {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    // 先在前端挡掉明显不行的（后端按内容再判一次，扩展名骗不过它）
    if (!/^image\/(png|jpeg)$/.test(f.type)) { toast("只支持 PNG / JPG 图片", "err"); return; }
    if (f.size > AGENT_IMAGE_MAX) { toast(`图片太大（${fmtKB(f.size)}），上限 5 MB`, "err"); return; }
    if (st.previewUrl) URL.revokeObjectURL(st.previewUrl);
    st.file = f;
    st.previewUrl = URL.createObjectURL(f);
    st.remove = false;
    renderAgentImage(kind);
  } else if (e.type === "click" && e.target.classList.contains("agent-img-rm")) {
    if (st.file) {
      if (st.previewUrl) URL.revokeObjectURL(st.previewUrl);
      st.file = null;
      st.previewUrl = "";
    } else {
      st.remove = true;
    }
    renderAgentImage(kind);
  } else if (e.type === "click" && e.target.classList.contains("agent-img-undo")) {
    st.remove = false;
    renderAgentImage(kind);
  }
}

// 直接改一条代理商（agent 模式）：名称 / 简称 / 前缀 + 账单资料一次 PUT
async function saveAgentRecord(agent) {
  const body = Object.assign({ full_name: textVal("agentFullName"), short_name: textVal("agentShortName") }, billBody());
  const pf = $("#agentPrefix");
  // 默认行的前缀输入框是 disabled 的 —— 连字段都不要发，免得后端判成「想改前缀」而报错
  if (!pf.disabled) {
    body.order_prefix = pf.value.trim().toUpperCase();
    if (!body.order_prefix) throw new Error("请填订单号前缀");
  }
  // 类型（15.2.4）：默认行（总部）的下拉是 disabled 的，同样不发
  if (!$("#agentKind").disabled) body.kind = editingKind();
  await api(`/api/agents/${agent.id}`, { method: "PUT", body });
  return agent.id;
}

// 同行公司（company-* 模式）：POST / PUT /api/peer/staff/companies，回整行（含 inventory_agent_id）
async function saveCompany(e) {
  const id = e.company ? e.company.id : "", legacy = legacyCompany(e);
  const body = { name: textVal("agentFullName"), code: textVal("agentCode") };
  if (!body.code) throw new Error("请填公司代码");
  const kind = Number($("#agentKind").value) || KIND_AGENT;
  if (!$("#agentKind").disabled) body.kind = kind;                   // 2 分公司 / 3 代理（总部只有虾远，选不到）
  // v15.3.2：代理必填海鸥客户ID；分公司（公司）不用、连输入框都不显示 → 编辑时把老值清掉
  const haiou = textVal("agentHaiou");
  if (kind === KIND_AGENT) {
    if (!haiou) throw new Error("类型为代理时，海鸥客户 ID 必填");
    if (!/^[0-9]{1,32}$/.test(haiou)) throw new Error("海鸥客户 ID 须为纯数字");
    body.haiou_customer_id = haiou;
  } else if (id) {
    body.haiou_customer_id = null;
  }
  // 前缀：老同行选填（不填只改名称 / 代码 / 启用 / 海鸥客户ID），其余必填；撞上还没主人的代理商 → 下面 409 agent_exists 走合并确认
  const prefix = $("#agentPrefix").value.trim().toUpperCase(), short = textVal("agentShortName");
  if (e.mode === "company-from-agent") body.merge_agent_id = Number(e.agent.id);
  else if (prefix) body.order_prefix = prefix;
  else if (!legacy) throw new Error("请填订单号前缀");
  // 老同行没填前缀时简称不发（发了后端判成「改代理商」→ 400 让先填前缀）；填了简称照发，让后端把原因说清楚
  if (!legacy || prefix || short) body.short_name = short;
  const send = () => api("/api/peer/staff/companies" + (id ? "/" + encodeURIComponent(id) : ""), { method: id ? "PUT" : "POST", body });
  let res;
  try {
    res = await send();
  } catch (error) {
    // 前缀撞上库里还没主人的代理商 → 409 agent_exists：确认后带 merge_agent_id 再发一次，两条合成同一条记录
    if (error.code !== "agent_exists") throw error;
    const hit = (error.payload && error.payload.agent) || AGENTS.find((a) => String(a.order_prefix || "").toUpperCase() === body.order_prefix) || null;
    if (!hit || !confirm(`${error.message}\n\n与代理商「${hit.full_name}」合并为同一条记录？`)) throw error;
    body.merge_agent_id = Number(hit.id);
    res = await send();
  }
  const company = (res && res.company) || null;
  return company || Object.assign({}, e.company || {}, body);
}

// 第二步：图片。一张失败不拦其它几张，最后一起报
async function saveAgentImages(id) {
  const errs = [];
  for (const [kind, label] of AGENT_IMAGE_KINDS) {
    const st = agentImgState[kind];
    if (!st) continue;
    try {
      if (st.file) {
        const fd = new FormData();
        fd.append("file", st.file);
        await api(`/api/agents/${id}/images/${kind}`, { method: "POST", body: fd });
      } else if (st.has && st.remove) {
        await api(`/api/agents/${id}/images/${kind}`, { method: "DELETE" });
      }
    } catch (e) {
      errs.push(e.message.includes(label) ? e.message : `${label}：${e.message}`);
    }
  }
  return errs;
}

async function refreshAll() {
  await loadAgents();
  if (isAdmin()) await loadAdmin();
}

async function saveAgent() {
  const e = agentEditing;
  if (!e) return;
  const btn = $("#agentSave");
  btn.disabled = true;
  try {
    let label = textVal("agentFullName");
    if (!label) throw new Error("请填名称");
    let agentId = null;
    if (e.mode === "agent") {
      agentId = await saveAgentRecord(e.agent);
    } else {
      const company = await saveCompany(e);
      label = company.name || label;
      agentId = companyHasOwnAgent(company) ? company.inventory_agent_id : null;
      // 老同行这次才挂上代理商（新建或合并）：弹窗里没有账单资料那几格，不能拿空表单盖掉代理商原有的（图片同理）
      if (legacyCompany(e)) agentId = null;
      if (agentId) await api(`/api/agents/${agentId}`, { method: "PUT", body: billBody() });
    }
    const errs = agentId ? await saveAgentImages(agentId) : [];
    await refreshAll();
    if (errs.length) {
      // 文字已经存进去了；留在编辑弹窗、按库里的最新状态重画，让人补传失败的那几张
      toast(`资料已保存，图片未传成功：${errs.join("；")}`, "err");
      const fresh = agentById(agentId);
      if (fresh) openAgentEditor(fresh, "agent");
      return;
    }
    toast(`已保存「${label}」`);
    closeAgentEditor();
  } catch (err) {
    toast(err.message, "err");
  } finally {
    btn.disabled = false;
  }
}

// 删同行（15.2.4）：有预报 / 海鸥记录的后端 409 不让删；能删的连它的 OMS 账号一起删，代理商行保留（变回还没建成同行的代理商）
async function deleteCompany(company) {
  if (!confirm(`确认删除「${company.name}」？其 OMS 账号一并删除，代理商记录保留`)) return;
  try {
    await api(`/api/peer/staff/companies/${encodeURIComponent(company.id)}`, { method: "DELETE" });
    toast("已删除");
    await refreshAll();
  } catch (err) {
    toast(err.message, "err");
  }
}

async function toggleCompany(button, company) {
  if (!confirm(`${company.enabled ? "停用" : "启用"}「${company.name}」？`)) return;
  button.disabled = true;
  try {
    await api(`/api/peer/staff/companies/${encodeURIComponent(company.id)}`, { method: "PUT", body: { enabled: !company.enabled } });
    await loadAdmin();
    toast("已更新");
  } catch (e) {
    toast(e.message, "err");
  } finally {
    button.disabled = false;
  }
}

async function onAgentListClick(e) {
  const tr = e.target.closest("tr[data-key]");
  if (!tr) return;
  const row = listRows().find((r) => r.key === tr.dataset.key);
  if (!row) return;
  const t = e.target.classList;
  if (t.contains("ag-edit")) {
    if (row.company) openAgentEditor(row.company, "company-edit");
    else openAgentEditor(row.agent, "agent");
  } else if (t.contains("ag-accounts") && row.company) {
    switchView("accounts");
    $("#accounts-company-filter").value = row.company.id;
    renderAccounts();
    const select = $("#account-company");
    if (row.company.enabled) { select.value = row.company.id; select.dispatchEvent(new Event("change")); }
  } else if (t.contains("ag-toggle") && row.company) {
    toggleCompany(e.target, row.company);
  } else if (t.contains("ag-link") && row.agent) {
    openAgentEditor(row.agent, "company-from-agent");
  } else if (t.contains("ag-del") && row.company) {
    deleteCompany(row.company);
  } else if (t.contains("ag-del") && row.agent) {
    if (!confirm(`确认删除「${row.agent.full_name}」？`)) return;
    try {
      await api(`/api/agents/${row.agent.id}`, { method: "DELETE" });
      toast("已删除");
      await refreshAll();
    } catch (err) {
      toast(err.message, "err");
    }
  }
}

function bindAgents() {
  $("#agentClose").addEventListener("click", closeAgentEditor);
  $("#agentCancel").addEventListener("click", closeAgentEditor);
  $("#agentMask").addEventListener("click", (e) => { if (e.target === $("#agentMask")) closeAgentEditor(); });
  // 前缀即时大写并滤掉非法字符：后端也会 upper()，这里即时反馈免得用户以为自己打错了
  $("#agentPrefix").addEventListener("input", (e) => {
    e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "");
  });
  $("#agentKind").addEventListener("change", applyAgentKind);
  $("#btnAgentAdd").addEventListener("click", () => openAgentEditor(null, "company-new"));
  $("#admin-refresh").addEventListener("click", async (e) => {
    const b = e.currentTarget;
    b.disabled = true;
    try { await refreshAll(); toast("已刷新"); } catch (err) { toast(err.message, "err"); } finally { b.disabled = false; }
  });
  $("#agentSave").addEventListener("click", saveAgent);
  $("#agentList").addEventListener("click", onAgentListClick);
  $("#agentEditView").addEventListener("change", onAgentImageEvent);
  $("#agentEditView").addEventListener("click", onAgentImageEvent);
}

/* ======================================================================
   ② 同行账号（开通账号 / 账号列表 / 编辑弹窗；管理员）
   ====================================================================== */
let accountEditing = null;

function renderAccountCompanyOptions() {
  const select = $("#account-company"), selected = select.value;
  // v15.3.2：OMS 只给类型为代理的代理商 —— 开通账号的下拉里只放代理，分公司/总部不出现
  const omsCompanies = COMPANIES.filter((c) => Number(c.kind) === KIND_AGENT);
  select.replaceChildren(new Option("请选择公司", ""), ...omsCompanies.map((c) => {
    const opt = new Option(c.name + (c.enabled ? "" : "（已停用）"), c.id);
    opt.disabled = !c.enabled;
    return opt;
  }));
  select.value = omsCompanies.some((c) => c.id === selected && c.enabled) ? selected : "";
  for (const id of ["accounts-company-filter", "audit-company"]) {
    const filter = $("#" + id), chosen = filter.value;
    filter.replaceChildren(new Option("全部公司", ""), ...COMPANIES.map((c) => new Option(c.name + (c.enabled ? "" : "（已停用）"), c.id)));
    filter.value = COMPANIES.some((c) => c.id === chosen) ? chosen : "";
  }
}

function renderAccounts() {
  const box = $("#accounts-list");
  const companyId = $("#accounts-company-filter").value;
  const rows = ACCOUNTS.filter((a) => !companyId || a.company_id === companyId);
  if (!rows.length) { box.innerHTML = '<div class="empty">暂无账号</div>'; return; }
  box.innerHTML = `<div class="table-card"><table class="ac">
    <thead><tr><th>账号 / 名称</th><th>所属公司 / 海鸥客户 ID</th><th>类型</th><th>状态</th><th style="width:230px">操作</th></tr></thead>
    <tbody>${rows.map((a) => `
    <tr data-id="${esc(a.id)}">
      <td><strong>${esc(a.username)}</strong><div class="sub">${esc(a.display_name || "")}</div></td>
      <td>${esc(a.company_name)}<div class="sub">${esc(a.haiou_customer_id || "—")}</div></td>
      <td><span class="tag ${kindTag(a.kind)[0]}">${esc(a.kind_label || kindTag(a.kind)[1])}</span></td>
      <td><span class="tag ${a.enabled ? "on" : "off"}">${a.enabled ? "已启用" : "已停用"}</span></td>
      <td class="ops">
        <button class="btn btn-ghost btn-sm acc-edit">编辑 / 重置密码</button>
        <button class="btn ${a.enabled ? "btn-danger-ghost" : "btn-primary"} btn-sm acc-toggle">${a.enabled ? "停用" : "启用"}</button>
      </td>
    </tr>`).join("")}</tbody></table></div>`;
}

async function toggleAccount(button, account) {
  if (!confirm(`${account.enabled ? "停用" : "启用"}账号「${account.username}」？`)) return;
  button.disabled = true;
  try {
    await api(`/api/peer/staff/accounts/${encodeURIComponent(account.id)}`, { method: "PUT", body: { enabled: !account.enabled } });
    await loadAdmin();
    toast("已更新");
  } catch (e) {
    toast(e.message, "err");
  } finally {
    button.disabled = false;
  }
}

function openAccountEditor(account) {
  accountEditing = account;
  $("#accountTitle").textContent = `编辑账号 · ${account.username}`;
  $("#accountDisplayName").value = account.display_name || "";
  $("#accountPassword").value = "";
  setMessage("accountEditMessage", "");
  $("#accountMask").style.display = "flex";
  $("#accountDisplayName").focus();
}

function closeAccountEditor() { $("#accountMask").style.display = "none"; $("#accountPassword").value = ""; }

async function saveAccount() {
  if (!accountEditing) return;
  const body = { display_name: $("#accountDisplayName").value.trim() };
  const password = $("#accountPassword").value;
  if (password) {
    if (password.length < 8) { setMessage("accountEditMessage", "密码至少 8 位", true); return; }
    body.password = password;
  }
  const btn = $("#accountSave");
  btn.disabled = true;
  try {
    await api(`/api/peer/staff/accounts/${encodeURIComponent(accountEditing.id)}`, { method: "PUT", body });
    closeAccountEditor();
    await loadAdmin();
    toast("已保存");
  } catch (e) {
    setMessage("accountEditMessage", e.message, true);
  } finally {
    btn.disabled = false;
  }
}

async function submitAccount(event) {
  event.preventDefault();
  if (!isAdmin()) return;
  const form = $("#account-form"), button = $("#account-submit");
  const body = {
    company_id: form.elements.namedItem("company_id").value,
    username: form.elements.namedItem("username").value.trim(),
    display_name: form.elements.namedItem("display_name").value.trim(),
    password: form.elements.namedItem("password").value,
  };
  button.disabled = true;
  setMessage("account-message", "");
  try {
    await api("/api/peer/staff/accounts", { method: "POST", body });
    form.reset();
    renderAccountCompanyOptions();
    await loadAdmin();
    setMessage("account-message", "账号已开通。");
  } catch (e) {
    setMessage("account-message", e.message, true);
  } finally {
    button.disabled = false;
  }
}

function onAccountListClick(e) {
  const tr = e.target.closest("tr[data-id]");
  if (!tr) return;
  const a = ACCOUNTS.find((x) => x.id === tr.dataset.id);
  if (!a) return;
  if (e.target.classList.contains("acc-edit")) openAccountEditor(a);
  else if (e.target.classList.contains("acc-toggle")) toggleAccount(e.target, a);
}

function bindAccounts() {
  $("#account-form").addEventListener("submit", submitAccount);
  // 选了公司就把主账号名预填成海鸥客户 ID（首个主账号必须是它）
  $("#account-company").addEventListener("change", () => {
    const company = COMPANIES.find((c) => c.id === $("#account-company").value);
    $("#account-username").value = company && company.haiou_customer_id ? company.haiou_customer_id : "";
  });
  $("#accounts-company-filter").addEventListener("change", renderAccounts);
  $("#accounts-list").addEventListener("click", onAccountListClick);
  $("#accountClose").addEventListener("click", closeAccountEditor);
  $("#accountCancel").addEventListener("click", closeAccountEditor);
  $("#accountMask").addEventListener("click", (e) => { if (e.target === $("#accountMask")) closeAccountEditor(); });
  $("#accountSave").addEventListener("click", saveAccount);
  $("#accountPassword").addEventListener("keydown", (e) => { if (e.key === "Enter") saveAccount(); });
}

/* ======================================================================
   ③ 账号管理记录（只读，从不显示凭据；管理员）
   ====================================================================== */
const AUDIT_FIELDS = {
  name: "公司名称", code: "公司代码", enabled: "启用状态", kind: "类型", inventory_agent_id: "TMS 代理商",
  haiou_customer_id: "海鸥客户 ID", short_name: "代理商简称", order_prefix: "订单号前缀", merge_agent_id: "合并代理商",
  username: "登录账号", display_name: "显示名称", password: "密码（已重置）", password_hash: "密码（已重置）",
};
const AUDIT_TARGETS = { company: "同行公司", agent: "代理商" };   // 其余（account）→ OMS 账号
const auditState = { events: [], cursor: null, busy: false, sequence: 0 };

function auditControls() {
  $("#audit-refresh").disabled = auditState.busy;
  $("#audit-more").disabled = auditState.busy || auditState.cursor === null;
  $("#audit-company").disabled = auditState.busy;
  $("#audit-more").hidden = auditState.cursor === null;
}

function renderAudit() {
  const box = $("#account-audit-list");
  if (!auditState.events.length) { box.innerHTML = '<div class="empty">暂无记录</div>'; auditControls(); return; }
  box.innerHTML = `<div class="table-card"><table class="ac">
    <thead><tr><th>时间</th><th>操作人</th><th>操作</th><th>对象</th><th>变更项目</th><th>结果</th></tr></thead>
    <tbody>${auditState.events.map((item) => `
    <tr>
      <td class="mono">${esc(fmtDate(item.at))}</td>
      <td>${esc(item.actorName || "—")}</td>
      <td>${esc(item.actionLabel || "账号操作")}</td>
      <td>${esc(AUDIT_TARGETS[item.targetType] || "OMS 账号")}<div class="sub mono">${esc(item.targetId || "—")}</div></td>
      <td class="sub">${esc(Array.isArray(item.changedFields) ? item.changedFields.filter((v) => typeof v === "string").map((v) => AUDIT_FIELDS[v] || "资料").join("、") || "—" : "—")}</td>
      <td>${item.result === "success" ? '<span class="tag on">成功</span>' : item.result === "failed" ? '<span class="tag off">失败</span>' : esc(item.result || "—")}</td>
    </tr>`).join("")}</tbody></table></div>`;
  auditControls();
}

async function loadAudit(append = false) {
  if (!isAdmin() || auditState.busy || (append && auditState.cursor === null)) return;
  const read = ++auditState.sequence, company = $("#audit-company").value;
  const query = new URLSearchParams({ limit: "50" });
  if (company) query.set("company_id", company);
  if (append) query.set("cursor", String(auditState.cursor));
  auditState.busy = true;
  auditControls();
  setMessage("audit-message", "");
  try {
    const data = await api("/api/peer/staff/audit?" + query);
    if (read !== auditState.sequence || company !== $("#audit-company").value) return;
    const combined = append ? auditState.events.concat(data.events || []) : (data.events || []);
    auditState.events = Array.from(new Map(combined.map((item) => [item.id, item])).values());
    auditState.cursor = Number.isSafeInteger(data.nextCursor) && data.nextCursor > 0 ? data.nextCursor : null;
    renderAudit();
  } catch (e) {
    if (read !== auditState.sequence) return;
    setMessage("audit-message", e.message, true);
  } finally {
    if (read === auditState.sequence) { auditState.busy = false; auditControls(); }
  }
}

function bindAudit() {
  $("#audit-refresh").addEventListener("click", () => loadAudit());
  $("#audit-more").addEventListener("click", () => loadAudit(true));
  $("#audit-company").addEventListener("change", () => loadAudit());
}

/* ---------------- 管理员：公司 + 账号一起拉 ---------------- */
async function loadAdmin() {
  if (!isAdmin()) return;
  const read = ++adminReadSequence;
  const [c, a] = await Promise.all([api("/api/peer/staff/companies"), api("/api/peer/staff/accounts")]);
  if (read !== adminReadSequence) return;
  COMPANIES = c.companies || [];
  ACCOUNTS = a.accounts || [];
  adminLoaded = true;
  renderAccountCompanyOptions();
  renderAccounts();
  renderAgents();          // 列表里的同行公司行要用公司 / 账号
}

async function init() {
  initTheme();
  ME = await checkLogin();
  if (!ME) return;
  $("#btnLogout").addEventListener("click", async () => { await api("/api/logout", { method: "POST" }); window.location.href = "/login"; });
  bindTabs();
  bindAgents();
  bindAccounts();
  bindAudit();
  const admin = isAdmin();
  for (const id of ["tabAccounts", "tabAudit"]) $("#" + id).hidden = !admin;
  $("#btnAgentAdd").hidden = !admin;
  await loadAgents();
  if (admin) {
    try {
      const session = await api("/api/peer/staff/session");
      CSRF = session.csrf_token || "";
      await loadAdmin();
    } catch (e) {
      adminLoaded = true;      // 公司 / 账号拉不到：列表退回只画代理商
      renderAgents();
      setMessage("acMessage", "同行公司 / 账号读取失败：" + e.message, true);
    }
  }
  const fromHash = () => {
    let w = (location.hash || "").slice(1);
    if (w === "companies") w = "agents";     // 15.2.2 的「同行公司」页签 15.2.3 并进了「代理商」
    return VIEWS.includes(w) && (w === "agents" || admin) ? w : "agents";
  };
  switchView(fromHash());
  // 浏览器前进后退带着 #accounts 之类的 hash 进来：同一文档内只换 hash 不会重跑 init
  window.addEventListener("hashchange", () => switchView(fromHash()));
}

document.addEventListener("DOMContentLoaded", init);
