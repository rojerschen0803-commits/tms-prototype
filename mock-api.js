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
      company_name: '示例物流有限公司',
      display_name: '陈先生',
      username: 'admin',
      username_display: 'admin'
    },
    csrf_token: 'proto-csrf-token'
  };

  /* ---------- 同行预报与集包（/peer/staff）演示数据：10 票 ---------- */
  var STAFF_ROUTES = [
    { id: 'eu-rail-parcel', name: '中欧铁路集运散' },
    { id: 'eu-rail-full', name: '中欧铁路集运整' },
    { id: 'eu-truck', name: '卡航专线' }
  ];
  var STAFF_COMPANIES = [
    { id: 11, name: '速航物流', enabled: true, haiou_customer_id: '2773049', inventory_agent_id: 11 },
    { id: 12, name: '德胜国际', enabled: true, haiou_customer_id: '2773055', inventory_agent_id: 12 },
    { id: 13, name: '联航集运', enabled: true, haiou_customer_id: '2773061', inventory_agent_id: 13 }
  ];
  var STAFF_DEMO = [
    { ref: 'SD26112800064', cid: 11, route: 'eu-rail-parcel', pieces: 1, xy: 'XY12853010503', hid: '2773049', kg: 12.44, badge: '未集包', stage: 'forecasted', stageName: '已绑定', tm: '2026-11-30 17:02:57' },
    { ref: 'SD26112800077', cid: 11, route: 'eu-rail-parcel', pieces: 1, xy: 'XY12853010504', hid: '2773049', kg: 24.47, badge: '未集包', stage: 'forecasted', stageName: '已绑定', tm: '2026-11-30 16:48:12' },
    { ref: 'SD26112700025', cid: 11, route: 'eu-rail-parcel', pieces: 2, xy: 'XY12853010505', hid: '2773049', kg: 18.02, badge: '未集包', stage: 'forecasted', stageName: '待实测', tm: '2026-11-29 15:21:40' },
    { ref: 'SD26112700031', cid: 12, route: 'eu-rail-full', pieces: 3, xy: 'XY12853010506', hid: '2773055', kg: 31.60, badge: '已入库', stage: 'in_storage', stageName: '已入库', tm: '2026-11-29 11:05:26' },
    { ref: 'SD26112600018', cid: 12, route: 'eu-truck', pieces: 1, xy: 'XY12853010507', hid: '2773055', kg: 9.80, badge: '已集包', stage: 'packed', stageName: '已集包', tm: '2026-11-28 18:32:09' },
    { ref: 'SD26112600022', cid: 13, route: 'eu-rail-parcel', pieces: 2, xy: 'XY12853010508', hid: '2773061', kg: 15.25, badge: '未集包', stage: 'forecasted', stageName: '已绑定', tm: '2026-11-28 10:17:53' },
    { ref: 'SD26112500009', cid: 13, route: 'eu-rail-parcel', pieces: 1, xy: 'XY12853010509', hid: '2773061', kg: 7.35, badge: '已集包', stage: 'packed', stageName: '已集包', tm: '2026-11-27 09:44:31' },
    { ref: 'SD26112500014', cid: 11, route: 'eu-rail-full', pieces: 4, xy: '', hid: '2773049', kg: 0, badge: '未集包', stage: 'not_forecast', stageName: '待预报', tm: '2026-11-27 09:12:05' },
    { ref: 'SD26112400007', cid: 12, route: 'eu-truck', pieces: 1, xy: 'XY12853010510', hid: '2773055', kg: 11.02, badge: '已入库', stage: 'in_storage', stageName: '已入库', tm: '2026-11-26 14:20:18' },
    { ref: 'SD26112400003', cid: 13, route: 'eu-rail-parcel', pieces: 1, xy: '', hid: '2773061', kg: 0, badge: '未集包', stage: 'not_forecast', stageName: '待预报', tm: '2026-11-26 08:05:47' }
  ];
  var STAFF_ORDERS = null;
  function staffCompany(id) {
    return STAFF_COMPANIES.filter(function (c) { return c.id === id; })[0] || { name: '—', haiou_customer_id: '' };
  }
  var CITIES = [
    ['Villemourie-sur-Tarn', 'Occitanie', 'Avenue DU FRONT DE SEINE', '44', '9430'],
    ['Barcelona', 'Cataluña', 'Calle Mora', '15', '08001'],
    ['Madrid', 'Comunidad de Madrid', 'Calle de Juan Antón', '23', '28001'],
    ['Milano', 'Lombardia', 'Via Torino', '18', '20123'],
    ['Lyon', 'Auvergne-Rhône-Alpes', 'Rue de la République', '77', '69002']
  ];
  var RECIPIENTS = [['陈客', '0033 6756849759'], ['李梅', '0034 612334455'], ['王强', '+39 333 445 6677'], ['赵敏', '+33 6 12 34 56 78'], ['周琳', '+49 151 2345 6789']];

  function staffOrders() {
    if (STAFF_ORDERS) return STAFF_ORDERS;
    STAFF_ORDERS = STAFF_DEMO.map(function (r, i) {
      var co = staffCompany(r.cid);
      var packed = r.stage === 'packed';
      var inbound = r.stage === 'in_storage' || packed;
      var city = CITIES[i % CITIES.length];
      var who = RECIPIENTS[i % RECIPIENTS.length];
      var boxL = [107, 62, 88, 120, 75][i % 5], boxW = [37, 45, 52, 40, 33][i % 5], boxH = [41, 30, 64, 55, 48][i % 5];
      var volW = Math.round(boxL * boxW * boxH / 6000 * 100) / 100;
      var actualPieces = r.xy && r.kg > 0 ? [{
        sequence: 1,
        sourceBoxNo: r.xy || r.ref,
        boxNo: r.xy || r.ref,
        weight: r.kg || 0,
        length: boxL, width: boxW, height: boxH,
        volume: Math.round(boxL * boxW * boxH / 1000000 * 1000) / 1000
      }] : [];
      return {
        id: 9001 + i,
        reference: r.ref,
        companyId: r.cid,
        companyName: co.name,
        formVersion: 2,
        source: 'batch',
        sourceMode: r.xy ? 'haiou' : 'manual',
        status: packed || (r.xy && r.kg > 0) ? 'received' : 'pending',
        routeId: r.route,
        expressLineName: (STAFF_ROUTES.filter(function (x) { return x.id === r.route; })[0] || {}).name || '',
        expressNum: r.ref,
        product: '服装 / 日用百货',
        warehouse: i % 2 ? '深圳仓' : '青田仓',
        packageValue: 28 + i,
        destination: city[1] ? '法国' : '法国',
        destinationCode: 'FR',
        city: city[0],
        province: city[1],
        address: city[2],
        houseNumber: city[3],
        recipientPostalCode: city[4],
        recipient: who[0],
        phone: who[1],
        recipientEmail: 'demo' + (100 + i) + '@example.com',
        declarant: who[0],
        declarantId: '330175664575' + (0 + i),
        declarantPhone: '1380013800' + i,
        notes: i % 3 === 0 ? '客户要求加固包装' : '',
        totalPieces: r.pieces,
        receivedPieces: r.xy && r.kg > 0 ? r.pieces : 0,
        weight: r.kg || null,
        location: r.xy && r.kg > 0 ? 'WD' : '',
        haiouCustomerId: r.hid,
        createdAt: r.tm,
        updatedAt: r.tm,
        version: 1,
        boxes: [{ weight: r.kg || 0, length: boxL, width: boxW, height: boxH, count: r.pieces }],
        pieces: [],
        publications: [],
        reviewStartedAt: r.xy ? r.tm : null,
        logistics: { label: r.badge },
        haiouBinding: r.xy ? { sourceOrderNo: r.xy, orderNo: 'TMS' + r.xy.slice(2), statusName: r.stageName } : null,
        haiouParcel: {
          stage: r.stage,
          stageName: r.stageName,
          orderNo: r.xy,
          waybillNo: r.xy,
          packageId: r.xy ? String(33557742 + i) : '',
          packageStatusName: r.stageName,
          orderStatusName: packed ? '已集包' : (r.xy && r.kg > 0 ? '待检查' : '待预报'),
          inStorageWeight: r.kg || null,
          inStorageLocation: r.xy && r.kg > 0 ? 'WD' : '',
          forecastAt: r.stage === 'not_forecast' ? null : r.tm,
          inStorageAt: r.xy && r.kg > 0 ? r.tm : null,
          packedAt: packed ? r.tm : null,
          canForecast: r.stage === 'not_forecast',
          canInStorage: r.stage === 'forecasted' && !(r.kg > 0),
          packages: r.xy ? [{
            id: 33557742 + i,
            boxNo: r.xy,
            statusName: r.stageName,
            inStorageWeight: r.kg || null,
            length: boxL, width: boxW, height: boxH,
            location: r.xy && r.kg > 0 ? 'WD' : ''
          }] : []
        },
        actual: actualPieces.length ? {
          totalPieces: r.pieces,
          receivedPieces: r.pieces,
          pieces: actualPieces
        } : null
      };
    });
    return STAFF_ORDERS;
  }

  /* ---------- OMS 同行客户端（/peer）演示数据：线路 / 国家 / 收件地址 ---------- */
  var OMS_LINES = [
    { id: 'eu-rail-parcel', name: '中欧铁路集运散' },
    { id: 'eu-rail-full', name: '中欧铁路集运整' },
    { id: 'eu-truck', name: '卡航专线' }
  ];
  var OMS_COUNTRIES = [
    { code: 'FR', name: '法国' }, { code: 'ES', name: '西班牙' },
    { code: 'DE', name: '德国' }, { code: 'IT', name: '意大利' }
  ];
  var OMS_ADDRESSES = [
    { id: 1, isDefault: true, countryName: '法国', province: 'Occitanie', city: 'Villemourie-sur-Tarn', district: '',
      street: 'Avenue du Front', doorNo: '44', postcode: '9430', extra: '',
      receiverName: '陈客', phone: '0033 6756849759', email: 'demo100@example.com', timezone: '' },
    { id: 2, isDefault: false, countryName: '西班牙', province: 'Cataluña', city: 'Barcelona', district: '',
      street: 'Calle Muestra', doorNo: '15', postcode: '08001', extra: '',
      receiverName: '李梅', phone: '0034 612334455', email: 'demo112@example.com', timezone: '' },
    { id: 3, isDefault: false, countryName: '意大利', province: 'Lombardia', city: 'Milano', district: '',
      street: 'Via Torino', doorNo: '18', postcode: '20123', extra: '门铃按 3B',
      receiverName: '王强', phone: '+39 333 445 6677', email: 'demo126@example.com', timezone: '' }
  ];
  /* 客户端的页签口径：待审核 / 打单中 / 已完成 */
  function omsTabOf(o) {
    var st = (o.haiouParcel || {}).stage;
    if (st === 'packed') return 'printed';
    if (st === 'in_storage') return 'packed';
    return 'pending';
  }
  function omsOrders() {
    return staffOrders().map(function (o) {
      var wt = Number(o.weight) || 0;
      return Object.assign({}, o, {
        tab: omsTabOf(o),
        chargeableWeight: wt ? Math.round(Math.max(wt, wt * 1.2) * 100) / 100 : null,
        published: o.actual ? { warehouse: '已入仓' } : null
      });
    });
  }
  var OMS_CARRIER_CONTACTS = {
    UPS: [
      { country_cn: '法国', country_code: 'FR', phone: '+33 1 58 34 88 00', note: '偏远地区请转 2' },
      { country_cn: '西班牙', country_code: 'ES', phone: '+34 900 10 34 10', note: '' }
    ],
    DPD: [
      { country_cn: '德国', country_code: 'DE', phone: '+49 40 334 55 0', note: '工作日 8:00-18:00' },
      { country_cn: '法国', country_code: 'FR', phone: '+33 1 40 05 55 55', note: '' }
    ],
    DHL: [
      { country_cn: '意大利', country_code: 'IT', phone: '+39 02 27 61 81', note: '' }
    ],
    '菜鸟国际': [
      { country_cn: '西班牙', country_code: 'ES', phone: '+34 910 00 12 34', note: '中文服务' }
    ]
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
      /* 批量换单：为订单重新生成运单号与面单（原型 mock） */
      /* 批量换单：每次调用都重新申请，运单号与承运商均会更换（原型 mock） */
      if (p === '/api/ship123/orders/reprint') {
        var rq = {};
        try { rq = JSON.parse((q && q.body) || '{}') || {}; } catch (e1) {}
        var nos = rq.order_nos || [];
        var items = (M.ship123Orders && M.ship123Orders.items) || [];
        var CARRIER_POOL = ['DPD', 'UPS', 'FEDEX', 'DHL', 'GLS'];
        var seq = 0;
        var seed = Date.now();
        var out = nos.map(function (no, i) {
          var o = items.filter(function (x) { return x.order_no === no; })[0] || { order_no: no };
          seq += 1;
          var tail = String(seed).slice(-6) + String(i + 1).padStart(2, '0');
          var carrier = CARRIER_POOL[(seed + i * 3) % CARRIER_POOL.length];
          var pre = { DPD: '01455', UPS: '1Z88', FEDEX: '77', DHL: '0034', GLS: '99' }[carrier] || '01455';
          var tracking = pre + tail;
          return {
            order_no: no,
            carrier: carrier,
            tracking_no: tracking,
            label_url: '/mock-label/' + no + '-' + tail + '.pdf',
            label_name: 'label-' + no + '.pdf',
            reprint_at: new Date().toISOString()
          };
        });
        return Promise.resolve(res({ code: 200, message: 'ok', items: out }));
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
      if (p === '/api/peer/catalog') return Promise.resolve(res({ routes: STAFF_ROUTES, warehouses: [{ id: 1, name: '青田仓' }, { id: 2, name: '深圳仓' }] }));

      if (p === '/api/agents') return Promise.resolve(res([]));
      if (p === '/api/admins') return Promise.resolve(res([]));
      /* ---------- OMS 同行客户端（/peer） ---------- */
      if (p === '/api/peer/haiou/lines') return Promise.resolve(res({ lines: OMS_LINES }));
      if (p === '/api/peer/haiou/countries') return Promise.resolve(res({ countries: OMS_COUNTRIES }));
      if (p === '/api/peer/haiou/addresses') {
        var addrUser = q.userId ? OMS_ADDRESSES : OMS_ADDRESSES;
        return Promise.resolve(res({ addresses: addrUser }));
      }
      if (p === '/api/peer/orders') {
        var omsAll = omsOrders();
        var tab = q.status || '';
        var kw = (q.search || '').toLowerCase();
        var omsList = omsAll.filter(function (o) {
          if (tab && o.tab !== tab) return false;
          if (kw) {
            var hay = (o.reference + ' ' + (o.recipient || '') + ' ' + ((o.haiouParcel || {}).waybillNo || '') + ' ' + (o.city || '')).toLowerCase();
            if (hay.indexOf(kw) < 0) return false;
          }
          return true;
        });
        var pgOms = paginate(omsList, q, 50);
        var countTab = function (k) { return omsAll.filter(function (o) { return o.tab === k; }).length; };
        return Promise.resolve(res({
          orders: pgOms.items,
          pagination: {
            total: pgOms.total, page: pgOms.page, pages: pgOms.total_pages, pageSize: pgOms.page_size,
            hasPrevious: pgOms.page > 1, hasNext: pgOms.page < pgOms.total_pages
          },
          stats: {
            all: omsAll.length,
            waiting: countTab('pending'), packed: countTab('packed'), completed: countTab('printed'),
            pending: countTab('pending'), received: countTab('printed')
          }
        }));
      }
      var mOmsOrder = p.match(/^\/api\/peer\/orders\/([^\/]+)$/);
      if (mOmsOrder) {
        var omsOne = omsOrders().filter(function (o) { return String(o.id) === mOmsOrder[1]; })[0];
        return Promise.resolve(omsOne ? res({ order: omsOne }) : notFound('预报不存在'));
      }
      if (p === '/api/peer/tools/carrier-contacts') return Promise.resolve(res({ contacts: OMS_CARRIER_CONTACTS }));
      if (p === '/api/peer/tools/remote-check') {
        var pc = (q.postcode || '').replace(/\s/g, '');
        var remote = /^(20|35|48|52|98)/.test(pc) || pc.slice(-2) === '99';
        return Promise.resolve(res({
          country: q.country || '', postcode: q.postcode || '',
          available: true, has_data: true, is_remote: remote,
          remote_carriers: remote ? ['UPS', 'DPD'] : [],
          message: remote ? '' : '查询结果以当前承运商偏远邮编资料为依据。'
        }));
      }
      if (p === '/api/peer/tools/outbound-plan') {
        var pm = q.month || '2026-11';
        var days = ['02', '05', '09', '13', '17', '21', '25', '28'];
        var items = [];
        days.forEach(function (d, i) {
          items.push({ date: pm + '-' + d, route: i % 3 === 0 ? 'rail' : (i % 3 === 1 ? 'sea' : 'air') });
          if (i % 2 === 0) items.push({ date: pm + '-' + d, route: 'truck' });
          if (i % 4 === 0) items.push({ date: pm + '-' + d, route: 'air_economy' });
        });
        return Promise.resolve(res({ available: true, month: pm, items: items, route_date_labels: { truck: '卡航发车' } }));
      }

      /* 同行预报与集包（员工工作台 /peer/staff） */
      if (p === '/api/peer/staff/session') {
        return Promise.resolve(res({ user: { id: 1, display_name: '陈先生', role: 'admin', username: 'staff' }, csrf_token: 'proto-csrf-token' }));
      }
      if (p === '/api/peer/staff/companies') {
        return Promise.resolve(res({ companies: STAFF_COMPANIES.map(function (c) { return { id: c.id, name: c.name, enabled: c.enabled }; }) }));
      }
      if (p === '/api/peer/staff/haiou-bind/companies') {
        return Promise.resolve(res({ companies: STAFF_COMPANIES }));
      }
      if (p === '/api/peer/staff/orders') {
        var all = staffOrders();
        var stage = q.stage || 'all';
        var kw = (q.search || '').toLowerCase();
        var list = all.filter(function (o) {
          var packed = o.haiouParcel.stage === 'packed';
          var bound = !!o.haiouBinding && !packed;
          if (stage === 'packed' && !packed) return false;
          if (stage === 'unpacked' && packed) return false;
          if (stage === 'bound' && !bound) return false;
          if (q.company_id && String(o.companyId) !== String(q.company_id)) return false;
          if (kw) {
            var hay = (o.reference + ' ' + o.companyName + ' ' + (o.haiouBinding ? o.haiouBinding.sourceOrderNo : '') + ' ' + (o.haiouParcel.orderNo || '')).toLowerCase();
            if (hay.indexOf(kw) < 0) return false;
          }
          return true;
        });
        var pg = paginate(list, q, 50);
        return Promise.resolve(res({
          orders: pg.items,
          pagination: { page: pg.page, pages: pg.total_pages, page_size: pg.page_size, total: pg.total },
          stats: {
            all: all.length,
            bound: all.filter(function (o) { return !!o.haiouBinding && o.haiouParcel.stage !== 'packed'; }).length,
            unpacked: all.filter(function (o) { return o.haiouParcel.stage !== 'packed'; }).length,
            packed: all.filter(function (o) { return o.haiouParcel.stage === 'packed'; }).length
          },
          companies: STAFF_COMPANIES.map(function (c) { return { id: c.id, name: c.name, enabled: c.enabled }; })
        }));
      }
      var mStaffOrder = p.match(/^\/api\/peer\/staff\/orders\/([^\/]+)$/);
      if (mStaffOrder) {
        var one = staffOrders().filter(function (o) { return String(o.id) === mStaffOrder[1]; })[0];
        return Promise.resolve(one ? res({ order: one }) : notFound('预报不存在'));
      }

      if (p.indexOf('/api/peer/') === 0) return Promise.resolve(res([]));

      console.warn('[Mock] 未匹配 GET ' + p + ' → []');
      return Promise.resolve(res([]));
    }

    /* OMS 客户端：按单号批量查询 */
    if (p === '/api/peer/orders/query') {
      var qp = {};
      try { qp = JSON.parse((opts && opts.body) || '{}'); } catch (e) { qp = {}; }
      var refs = (qp.references || []).map(function (x) { return String(x).trim(); });
      var hit = omsOrders().filter(function (o) { return refs.indexOf(o.reference) >= 0; });
      return Promise.resolve(res({
        orders: hit,
        pagination: { total: hit.length, page: 1, pages: 1, pageSize: 50, hasPrevious: false, hasNext: false },
        stats: { all: hit.length, waiting: hit.filter(function (o) { return o.tab === 'pending'; }).length, packed: hit.filter(function (o) { return o.tab === 'packed'; }).length, completed: hit.filter(function (o) { return o.tab === 'printed'; }).length }
      }));
    }

    /* 编辑包裹预报：只改预报字段，不动海鸥 / 实测资料 */
    var mFc = p.match(/^\/api\/peer\/staff\/orders\/([^\/]+)\/forecast$/);
    if (mFc) {
      var fcOrder = staffOrders().filter(function (o) { return String(o.id) === mFc[1]; })[0];
      if (!fcOrder) return Promise.resolve(notFound('预报不存在'));
      var payload = {};
      try { payload = JSON.parse((opts && opts.body) || '{}'); } catch (e) { payload = {}; }
      ['routeId', 'destination', 'destinationCode', 'warehouse', 'recipient', 'recipientCompany', 'phone',
       'recipientEmail', 'recipientPostalCode', 'city', 'province', 'address', 'houseNumber', 'notes'
      ].forEach(function (k) { if (payload[k] !== undefined) fcOrder[k] = payload[k]; });
      var rt = STAFF_ROUTES.filter(function (x) { return x.id === fcOrder.routeId; })[0];
      if (rt) fcOrder.expressLineName = rt.name;
      fcOrder.updatedAt = new Date().toISOString().slice(0, 19).replace('T', ' ');
      fcOrder.version = (fcOrder.version || 1) + 1;
      return Promise.resolve(res({ order: fcOrder }));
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
