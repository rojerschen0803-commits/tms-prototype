/* PROTO-PATH：原型模式下把 TMS 的绝对路由改成相对 html */
var __BASE = (function () {
  try {
    var ss = document.getElementsByTagName('script');
    for (var i = 0; i < ss.length; i++) {
      if (ss[i].src && /tms-shell\.js/.test(ss[i].src)) return ss[i].src.replace(/tms-shell\.js.*$/, '');
    }
  } catch (e) {}
  return '';
})();
function __p(p) {
  var q = '';
  var qi = String(p).indexOf('?');
  if (qi >= 0) { q = String(p).slice(qi); p = String(p).slice(0, qi); }
  var map = {
    '/': 'index.html',
    '/inventory': 'inventory/index.html',
    '/warehouse': 'warehouse/index.html',
    '/peer/staff': 'peer/staff.html',
    '/ship123': 'ship123/index.html',
    '/ship123/plan': 'ship123/plan.html',
    '/agents': 'agents/index.html',
    '/admins': 'admins/index.html',
    '/tracking-editor': 'tracking-editor/index.html',
    '/remote-postcodes': 'remote_postcodes/index.html',
    '/unreachable-postcodes': 'unreachable_postcodes/index.html'
  };
  return (map[p] ? __BASE + map[p] : p) + q;
}
/* Shared staff navigation; page features and authorization remain in their modules. */
(() => {
  "use strict";

  async function init() {
    const body = document.body;
    if (!body || !body.classList.contains("tms-shell") || document.getElementById("tms-shell-sidebar")) return;
    // 嵌在货柜详情「🖨 打单」面板 iframe 里的末端打单页（/ship123?embed=1）不要侧边导航：外层页面已经有一份，
    // 而且 body.tms-shell 会给页面让出侧栏宽度 —— 连 class 一起去掉
    if (new URLSearchParams(window.location.search).get("embed") === "1") { body.classList.remove("tms-shell"); return; }
    // Resolve permissions before adding links: dedicated operators must never
    // briefly see navigation to modules they cannot use.
    let role = "";
    try {
      const response = await fetch("/api/me", { credentials: "same-origin", cache: "no-store" });
      if (response.ok) {
        const identity = await response.json();
        role = identity.role || identity.user?.role || "";
      }
    } catch (_) { /* Unknown identities receive no module links. */ }
    if (document.getElementById("tms-shell-sidebar")) return;
    const peerOnly = role === "peer_operator";

    const drawings = {
      orders: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M9 4v5M8 14h8M8 17h5"/>',
      inventory: '<path d="m3 9 9-6 9 6v11H3Z"/><path d="M8 20v-7h8v7M3 9h18"/>',
      warehouse: '<path d="M3 21V9.5L12 4l9 5.5V21"/><path d="M3 21h18"/><path d="M9 21v-6h6v6"/><path d="M7 12h4M7 15h4"/>',
      peer: '<circle cx="9" cy="7" r="3"/><path d="M3 20v-3a6 6 0 0 1 12 0v3M17 4a3 3 0 0 1 0 6M18 14a5 5 0 0 1 3 5"/>',
      print: '<path d="M6 8V3h12v5M6 17H3V9h18v8h-3"/><path d="M6 14h12v7H6ZM17 11h1"/>',
      tracking: '<circle cx="5" cy="6" r="2"/><circle cx="19" cy="18" r="2"/><path d="M5 8v7a3 3 0 0 0 3 3h9M10 6h6a3 3 0 0 1 3 3v4"/>',
      remote: '<path d="M19 10c0 5-7 11-7 11S5 15 5 10a7 7 0 0 1 14 0Z"/><circle cx="12" cy="10" r="2.5"/>',
      unreach: '<circle cx="12" cy="12" r="9"/><path d="m5.6 5.6 12.8 12.8"/>',
      agents: '<path d="M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8Z"/><circle cx="7.5" cy="7.5" r="1.5"/>',
      admins: '<circle cx="9" cy="7.5" r="3.5"/><path d="M2.5 20v-1a6.5 6.5 0 0 1 9.4-5.8"/><path d="M17.5 12 21 13.5v2.8c0 2.3-1.5 4.2-3.5 5-2-.8-3.5-2.7-3.5-5v-2.8Z"/>',
      plan: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18"/><path d="M8 3v4M16 3v4"/>',
      menu: '<path d="M4 6h16M4 12h16M4 18h16"/>'
    };
    const svg = name => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${drawings[name]}</svg>`;
    const fullGroups = [
      { label: "业务模块", items: [
        ["/", "货柜与订单", "orders"],
        ["/inventory", "库存管理", "inventory"],
        ["/warehouse", "仓库管理", "warehouse", [
          ["/warehouse?view=pkgs", "仓库包裹"],
          ["/warehouse?view=moves", "移仓管理"],
          ["/warehouse?view=rounds", "发运班次"],
          ["/warehouse?view=whs", "仓库列表"]
        ]],
        ["/peer/staff", "同行预报与集包", "peer"],
        ["/ship123", "末端打单", "print"],
        ["/ship123/plan", "发货计划", "plan"],
        ["/agents", "代理商管理", "agents"],
        // v15.3.8：管理员管理（TMS 员工账号 = users 表）只给管理员；接口本身也是 admin_required
        ...(role === "admin" ? [["/admins", "管理员管理", "admins"]] : [])
      ] },
      { label: "工具", items: [
        ["/tracking-editor", "轨迹编辑", "tracking"],
        ["/remote-postcodes", "偏远邮编", "remote"],
        // v15.3.19：不可达邮编（这家物流商根本不派送该邮编）。与偏远邮编共用 carriers 主数据，
        // 物流商仍然只在偏远邮编页的「🚚 物流商」里维护。
        ["/unreachable-postcodes", "不可达邮编", "unreach"]
      ] }
    ];
    const groups = peerOnly
      ? [{ label: "业务模块", items: [["/peer/staff", "同行预报与集包", "peer"]] }]
      : ["admin", "user"].includes(role) ? fullGroups : [];

    const sidebar = document.createElement("aside");
    sidebar.id = "tms-shell-sidebar";
    sidebar.className = "tms-shell-sidebar";
    sidebar.setAttribute("aria-label", "TMS 工作台导航");
    const brand = document.createElement("a");
    brand.className = "tms-shell-brand";
    brand.href = __p(peerOnly || !role ? "/peer/staff" : "/");
    brand.setAttribute("aria-label", peerOnly ? "虾远国际 同行预报与集包" : "虾远国际 TMS 工作台首页");
    brand.innerHTML = '<img src="' + __BASE + 'logo.png" alt="虾远国际"><span class="tms-shell-wordmark"><strong>虾远国际</strong><small>TMS 工作台</small></span>';
    sidebar.appendChild(brand);

    const close = document.createElement("button");
    close.type = "button";
    close.className = "tms-shell-close";
    close.textContent = "×";
    close.setAttribute("aria-label", "收起导航");
    sidebar.appendChild(close);

    const navigation = document.createElement("nav");
    navigation.className = "tms-shell-navigation";
    navigation.setAttribute("aria-label", "TMS 业务模块");
    const links = [];
    const pathname = window.location.pathname.replace(/\/+$/, "") || "/";
    const currentUrl = String(window.location.href || "").split("?")[0].split("#")[0];
    groups.forEach(group => {
      const section = document.createElement("div");
      section.className = "tms-shell-group";
      const label = document.createElement("p");
      label.className = "tms-shell-group-label";
      label.textContent = group.label;
      section.appendChild(label);
      const list = document.createElement("ul");
      list.className = "tms-shell-menu";
      group.items.forEach(([path, title, icon, children]) => {
        const item = document.createElement("li");

        // —— 带二级菜单的父项：点击可上下展开 / 收起 ——
        if (Array.isArray(children) && children.length) {
          item.className = "tms-shell-parent";

          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "tms-shell-link tms-shell-parent-btn";
          btn.innerHTML = svg(icon);
          const pTitle = document.createElement("span");
          pTitle.textContent = title;
          btn.appendChild(pTitle);
          const arrow = document.createElement("span");
          arrow.className = "tms-shell-arrow";
          arrow.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>';
          btn.appendChild(arrow);

          const sub = document.createElement("ul");
          sub.className = "tms-shell-submenu";

          const hereInSub = currentUrl.indexOf("/warehouse/index.html") >= 0;
          let curView = "";
          try { curView = new URLSearchParams(window.location.search).get("view") || ""; } catch (e) {}

          children.forEach(([cpath, ctitle]) => {
            const cli = document.createElement("li");
            const clink = document.createElement("a");
            clink.className = "tms-shell-link tms-shell-sublink";
            clink.href = __p(cpath);
            const ct = document.createElement("span");
            ct.textContent = ctitle;
            clink.appendChild(ct);
            const cview = cpath.indexOf("view=") >= 0 ? cpath.split("view=")[1] : "";
            if (hereInSub && cview && cview === curView) clink.setAttribute("aria-current", "page");
            cli.appendChild(clink);
            sub.appendChild(cli);
            links.push(clink);
          });

          const openKey = "tms-shell-open-" + path;
          let remembered = null;
          try { remembered = localStorage.getItem(openKey); } catch (e) {}
          const open = hereInSub || remembered === "1";
          if (open) { item.classList.add("is-open"); btn.setAttribute("aria-expanded", "true"); }
          else { btn.setAttribute("aria-expanded", "false"); }

          btn.addEventListener("click", () => {
            const willOpen = !item.classList.contains("is-open");
            item.classList.toggle("is-open", willOpen);
            btn.setAttribute("aria-expanded", willOpen ? "true" : "false");
            try { localStorage.setItem(openKey, willOpen ? "1" : "0"); } catch (e) {}
          });

          item.appendChild(btn);
          item.appendChild(sub);
          list.appendChild(item);
          return;
        }

        // —— 普通菜单项 ——
        const link = document.createElement("a");
        link.className = "tms-shell-link";
        link.href = __p(path);
        link.innerHTML = svg(icon);
        const titleNode = document.createElement("span");
        titleNode.textContent = title;
        link.appendChild(titleNode);
        if (__p(path).split("?")[0] === currentUrl ||
            (path === "/peer/staff" && currentUrl.indexOf("/peer/staff.html") >= 0)) {
          link.setAttribute("aria-current", "page");
        }
        links.push(link);
        item.appendChild(link);
        list.appendChild(item);
      });
      section.appendChild(list);
      navigation.appendChild(section);
    });
    sidebar.appendChild(navigation);
    const footer = document.createElement("div");
    footer.className = "tms-shell-footer";
    footer.textContent = "内部员工工作台";
    sidebar.appendChild(footer);

    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "tms-shell-toggle";
    toggle.setAttribute("aria-controls", sidebar.id);
    toggle.setAttribute("aria-expanded", "false");
    toggle.setAttribute("aria-label", "展开导航");
    toggle.innerHTML = svg("menu") + '<span>菜单</span>';
    const backdrop = document.createElement("button");
    backdrop.type = "button";
    backdrop.className = "tms-shell-backdrop";
    backdrop.hidden = true;
    backdrop.tabIndex = -1;
    backdrop.setAttribute("aria-label", "收起导航");
    body.prepend(backdrop, sidebar, toggle);

    const main = body.querySelector("main") || body.querySelector(".app");
    if (main) {
      if (!main.id) main.id = "tms-shell-main";
      if (!main.hasAttribute("tabindex")) main.tabIndex = -1;
      const skip = document.createElement("a");
      skip.className = "tms-shell-skip";
      skip.href = "#" + main.id;
      skip.textContent = "跳至主要内容";
      skip.addEventListener("click", () => main.focus());
      body.prepend(skip);
    }

    const mobile = window.matchMedia("(max-width: 980px)");
    let opened = false;
    const focusable = () => [brand, close, ...links];
    function setOpen(value, restoreFocus = false) {
      opened = mobile.matches && Boolean(value);
      body.classList.toggle("tms-nav-open", opened);
      backdrop.hidden = !opened;
      toggle.setAttribute("aria-expanded", String(opened));
      toggle.setAttribute("aria-label", opened ? "收起导航" : "展开导航");
      const hidden = mobile.matches && !opened;
      sidebar.inert = hidden;
      if (hidden) sidebar.setAttribute("aria-hidden", "true");
      else sidebar.removeAttribute("aria-hidden");
      focusable().forEach(element => {
        if (hidden) element.setAttribute("tabindex", "-1");
        else element.removeAttribute("tabindex");
      });
      if (opened) {
        sidebar.setAttribute("role", "dialog");
        sidebar.setAttribute("aria-modal", "true");
        (links.find(link => link.hasAttribute("aria-current")) || links[0] || brand).focus();
      } else {
        sidebar.removeAttribute("role");
        sidebar.removeAttribute("aria-modal");
        if (restoreFocus && mobile.matches) toggle.focus();
      }
    }
    toggle.addEventListener("click", () => setOpen(!opened, opened));
    close.addEventListener("click", () => setOpen(false, true));
    backdrop.addEventListener("click", () => setOpen(false, true));
    sidebar.addEventListener("click", event => {
      if (opened && event.target.closest("a[href]")) setOpen(false);
    });
    document.addEventListener("keydown", event => {
      if (!opened) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        setOpen(false, true);
      } else if (event.key === "Tab") {
        const elements = focusable();
        const first = elements[0], last = elements[elements.length - 1];
        if (event.shiftKey && (document.activeElement === first || !sidebar.contains(document.activeElement))) {
          event.preventDefault(); last.focus();
        } else if (!event.shiftKey && (document.activeElement === last || !sidebar.contains(document.activeElement))) {
          event.preventDefault(); first.focus();
        }
      }
    }, true);
    const viewportChanged = () => setOpen(false);
    if (mobile.addEventListener) mobile.addEventListener("change", viewportChanged);
    else mobile.addListener(viewportChanged);
    window.addEventListener("pageshow", viewportChanged);
    setOpen(false);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init, { once: true });
  else init();
})();
