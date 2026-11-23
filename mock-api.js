/* ============================================================
   虾远 TMS / OMS 原型 — Mock 接口层
   拦截所有 /api/ 请求，返回本地真实数据快照（window.__XY_MOCK__）
   不联网、不写库、不改动任何线上数据
   ============================================================ */
(function () {
  var M = window.__XY_MOCK__ || {};
  var origFetch = window.fetch ? window.fetch.bind(window) : null;

  // OMS 客户端（/peer）的会话对象：原型固定为一个已登录的客户账号
  var SESSION = M.peerSession || {
    user: {
      id: 1,
      company_id: 1,
      company_name: '德威国际物流',
      display_name: '陈先生',
      username: 'admin',
      username_display: 'admin'
    },
    csrf_token: 'proto-csrf-token'
  };

  function res(data) {
    var body = JSON.stringify(data === undefined ? {} : data);
    return {
      ok: true, status: 200, statusText: 'OK',
      headers: { get: function (k) { return k && k.toLowerCase() === 'content-type' ? 'application/json' : null; } },
      json: function () { return Promise.resolve(data === undefined ? {} : data); },
      text: function () { return Promise.resolve(body); },
      clone: function () { return res(data); }
    };
  }
  function notFound(msg) {
    return { ok: false, status: 404, headers: { get: function () { return 'application/json'; } },
      json: function () { return Promise.resolve({ error: msg || 'not found' }); },
      text: function () { return Promise.resolve('{"error":"not found"}'); } };
  }
  function qs(u) {
    var i = u.indexOf('?'), o = {};
    if (i < 0) return o;
    u.slice(i + 1).split('&').forEach(function (kv) {
      if (!kv) return;
      var p = kv.split('=');
      o[decodeURIComponent(p[0])] = decodeURIComponent(p[1] || '');
    });
    return o;
  }
  function paginate(arr, q, def) {
    var page = parseInt(q.page || '1', 10) || 1;
    var size = parseInt(q.page_size || def || 20, 10) || 20;
    var total = arr.length;
    return {
      items: arr.slice((page - 1) * size, page * size),
      page: page, page_size: size, total: total,
      total_pages: Math.max(1, Math.ceil(total / size))
    };
  }
  function buildDetail(id) {
    var base = (M.containers || []).filter(function (c) { return String(c.id) === String(id); })[0];
    if (!base) return null;
    var d = {};
    Object.keys(base).forEach(function (k) { d[k] = base[k]; });
    d.orders = [];
    return d;
  }
  function carrierList() {
    if (M.carriers && M.carriers.length > 1) return M.carriers;
    var map = {}, out = [];
    (M.remotePostcodes || []).forEach(function (p) {
      var c = p.carrier || p.carrier_code;
      if (c && !map[c]) { map[c] = 1; out.push({ id: out.length + 1, code: c, name: c, carrier: c }); }
    });
    return out;
  }

  window.fetch = function (url, opts) {
    var u = (typeof url === 'string') ? url : (url && url.url) ? url.url : String(url);
    var method = ((opts && opts.method) || 'GET').toUpperCase();

    if (u.indexOf('/api/') !== 0) {
      return origFetch ? origFetch(url, opts) : Promise.reject(new Error('no fetch'));
    }

    var p = u.split('?')[0];
    var q = qs(u);

    if (method === 'GET') {
      if (p === '/api/me') return Promise.resolve(res(M.me || { username: 'admin', role: 'admin' }));
      if (p === '/api/status-flow') return Promise.resolve(res(M.statusFlow || []));
      if (p === '/api/settings') return Promise.resolve(res(M.settings || {}));
      if (p === '/api/tracking/routes') return Promise.resolve(res(M.trackingRoutes || []));

      if (p === '/api/containers') return Promise.resolve(res(M.containers || []));
      var mC = p.match(/^\/api\/containers\/(\d+)$/);
      if (mC) {
        var d = (M.containerDetails || {})[mC[1]] || buildDetail(mC[1]);
        return Promise.resolve(d ? res(d) : notFound('柜子不存在'));
      }
      if (/^\/api\/containers\/\d+\/truck-location$/.test(p)) return Promise.resolve(res({ bound: false }));

      if (p === '/api/tracking/templates') return Promise.resolve(res(M.trackingTemplates || []));
      var mTB = p.match(/^\/api\/tracking\/templates\/(\d+)\/bindings$/);
      if (mTB) {
        var tid = mTB[1];
        return Promise.resolve(res((M.trackingBindings || []).filter(function (b) { return String(b.template_id) === tid; })));
      }
      if (p === '/api/tracking/all-bindings') return Promise.resolve(res(M.trackingBindings || []));

      if (p === '/api/remote-postcodes') return Promise.resolve(res(M.remotePostcodes || []));
      if (p === '/api/carriers') return Promise.resolve(res(carrierList()));
      if (p === '/api/unreachable-postcodes') return Promise.resolve(res([]));

      if (p === '/api/ship123/orders') {
        var so = M.ship123Orders || { items: [] };
        var its = so.items || [];
        var pg = paginate(its, q, so.page_size || 20);
        var out = {};
        Object.keys(so).forEach(function (k) { out[k] = so[k]; });
        out.items = pg.items; out.page = pg.page; out.page_size = pg.page_size;
        out.total = its.length; out.total_pages = pg.total_pages;
        return Promise.resolve(res(out));
      }
      if (p === '/api/ship123/products') return Promise.resolve(res(M.ship123Products || { items: [] }));
      if (p === '/api/ship123/stats') return Promise.resolve(res(M.ship123Stats || {}));
      if (p === '/api/ship123/vendors') return Promise.resolve(res([{ code: 'shipos', name: 'ShipOS' }]));
      if (p === '/api/ship123/carrier-options') return Promise.resolve(res([]));
      if (p === '/api/ship123/sender-addresses') return Promise.resolve(res([]));
      if (p === '/api/ship123/vendor-switches') return Promise.resolve(res([]));
      var mS = p.match(/^\/api\/ship123\/orders\/([^\/]+)$/);
      if (mS && !/export|label|submit|calculate/.test(p)) {
        var found = ((M.ship123Orders || {}).items || []).filter(function (o) {
          return String(o.id) === mS[1] || String(o.order_no) === mS[1];
        })[0];
        return Promise.resolve(found ? res(found) : notFound('订单不存在'));
      }

      if (p === '/api/inventory/stats') return Promise.resolve(res(M.inventoryStats || {}));
      if (p === '/api/inventory/items') return Promise.resolve(res(M.inventoryItems || []));
      if (p === '/api/inventory/containers') return Promise.resolve(res(M.inventoryContainers || []));
      if (p === '/api/inventory/haiyou-sync/status') return Promise.resolve(res({ running: false }));

      // OMS 客户端会话与基础数据
      if (p === '/api/peer/session') return Promise.resolve(res(SESSION));
      if (p === '/api/peer/me') return Promise.resolve(res(SESSION.user));
      if (p === '/api/peer/catalog') return Promise.resolve(res({ routes: [], warehouses: [] }));
      if (p === '/api/peer/orders') return Promise.resolve(res({ orders: [], total: 0, page: 1, pageSize: 50 }));
      if (p === '/api/peer/haiou/lines') return Promise.resolve(res({ lines: [] }));
      if (p === '/api/peer/haiou/countries') return Promise.resolve(res({ countries: [] }));

      if (p === '/api/agents') return Promise.resolve(res([]));
      if (p === '/api/admins') return Promise.resolve(res([]));
      if (p.indexOf('/api/peer/') === 0) return Promise.resolve(res([]));

      console.warn('[Mock] 未匹配 GET ' + p + ' → []');
      return Promise.resolve(res([]));
    }

    if (p === '/api/peer/login') return Promise.resolve(res(SESSION));

    var ok = { ok: true, success: true, id: Date.now() };
    if (/\/import/.test(p)) ok = { ok: true, imported: 0, updated: 0, skipped: 0, errors: [] };
    if (/\/preview/.test(p)) ok = { ok: true, items: [], warnings: [], errors: [] };
    if (/\/calculate/.test(p)) ok = { ok: true, freight_cost: 0, currency: 'CNY', candidates: [] };
    console.warn('[Mock] ' + method + ' ' + p + ' → 模拟成功');
    return Promise.resolve(res(ok));
  };

  var origOpen = window.open;
  window.open = function (u) {
    if (u && String(u).indexOf('/api/') >= 0) {
      console.log('[Mock] 导出已拦截: ' + u);
      if (typeof window.toast === 'function') window.toast('原型模式：导出已模拟');
      return null;
    }
    return origOpen ? origOpen.apply(window, arguments) : null;
  };

  console.log('[Mock] 已加载：柜子 ' + ((M.containers || []).length) +
    ' / 模板 ' + ((M.trackingTemplates || []).length) +
    ' / 邮编 ' + ((M.remotePostcodes || []).length));
})();
