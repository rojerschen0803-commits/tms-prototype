/* Shared portal primitives. All business values are inserted as text. */
(() => {
  'use strict';
  const P = window.Portal = { csrf: '', routes: [] };
  P.el = (tag, attrs = {}, ...children) => {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
      if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
      else if (key === 'class') node.className = value;
      else if (key === 'text') node.textContent = value ?? '';
      else if (key === 'value') node.value = value ?? '';
      else if (key === 'checked' || key === 'disabled' || key === 'required' || key === 'readOnly') node[key] = Boolean(value);
      else if (value !== false && value !== null && value !== undefined) node.setAttribute(key, value === true ? '' : String(value));
    }
    for (const child of children.flat(Infinity)) if (child !== null && child !== undefined && child !== false) node.append(child instanceof Node ? child : document.createTextNode(String(child)));
    return node;
  };
  P.$ = id => document.getElementById(id);
  P.clear = node => node.replaceChildren();
  P.api = async (path, { method = 'GET', body, ...options } = {}) => {
    const headers = new Headers(options.headers || {});
    if (method !== 'GET') headers.set('X-CSRF-Token', P.csrf);
    if (body && !(body instanceof FormData)) { headers.set('Content-Type', 'application/json'); body = JSON.stringify(body); }
    let response;
    try { response = await fetch(path, { credentials: 'same-origin', cache: 'no-store', ...options, method, headers, body }); }
    catch (_) { throw new Error('连接中断，请检查网络后重试。'); }
    let data;
    try { data = await response.json(); } catch (_) { throw new Error('服务暂时不可用，请稍后重试。'); }
    if (!response.ok) { const error = new Error(data.error || '操作未完成，请刷新后重试。'); error.status = response.status; error.code = data.code; throw error; }
    return data;
  };
  P.busy = async (button, task, label = '处理中…') => {
    if (button.disabled) return;
    const original = button.textContent; button.disabled = true; button.textContent = label;
    try { return await task(); } finally { button.disabled = false; button.textContent = original; }
  };
  P.message = (node, message = '', error = false) => { node.textContent = message; node.className = 'message' + (error ? ' error' : ''); node.hidden = !message; };
  P.date = value => { if (!value) return '—'; const d = new Date(value); return Number.isNaN(d.valueOf()) ? String(value) : d.toLocaleString('zh-CN', { hour12: false }); };
  P.progressDate = value => { if (!value) return '—'; const d = new Date(value); return Number.isNaN(d.valueOf()) ? String(value) : d.toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' }); };
  P.number = (value, options) => Number.isFinite(Number(value)) ? Number(value).toLocaleString('zh-CN', { maximumFractionDigits: options?.maximumFractionDigits ?? 3 }) : '—';
  P.status = value => ({ pending: '待到货', checking: '集包中', partial: '部分入库', received: '已入库', cancelled: '已取消', checking_waiting_publish: '集包中 · 待入仓结果', collecting: '集包中', bound_waiting_measurement: '待实测同步' })[value] || '待处理';
  P.badge = status => P.el('span', { class: 'badge status-' + (['pending', 'checking', 'partial', 'received', 'cancelled'].includes(status) ? status : 'checking') }, P.status(status));
  P.orderBadge = order => order.status !== 'cancelled' && order.logistics?.label
    ? P.el('span', { class: 'badge status-received' }, order.logistics.label)
    : P.badge(order.status);
  P.routeName = id => P.routes.find(route => route.id === id)?.name || id || '—';
  P.customerBoxReference = (reference, sequence, totalPieces) => Number(totalPieces) === 1 ? String(reference) : `${reference}-${sequence}`;
  P.routeOptions = select => { select.replaceChildren(P.el('option', { value: '' }, '请选择运输线路'), ...P.routes.map(route => P.el('option', { value: route.id }, route.name))); };
  P.field = (label, name, value = '', options = {}) => {
    const { tag = 'input', className = '', ...attrs } = options;
    const input = P.el(tag, { name, value, ...attrs });
    return P.el('label', { class: 'field ' + className }, P.el('span', {}, label, attrs.required ? P.el('b', { class: 'required' }, ' *') : null), input);
  };
  P.table = (headings, rows, emptyText = '暂无记录') => P.el('div', { class: 'table-scroll' }, P.el('table', {}, P.el('thead', {}, P.el('tr', {}, headings.map(h => P.el('th', {}, h)))), P.el('tbody', {}, rows.length ? rows : P.el('tr', {}, P.el('td', { colspan: headings.length, class: 'empty' }, emptyText)))));
  P.kv = entries => P.el('dl', { class: 'facts' }, entries.map(([key, value]) => P.el('div', {}, P.el('dt', {}, key), P.el('dd', {}, value === null || value === undefined || value === '' ? '—' : value))));
  P.forecast = order => P.isParcel(order) ? P.parcelForecast(order) : P.legacyForecast(order);
  P.legacyForecast = order => {
    const weights = P.parcelForecastWeights(order), wText = v => v === null || v === undefined || v === '' ? '—' : P.number(v, { maximumFractionDigits: 2 });
    return P.el('section', { class: 'detail-section' }, P.el('h3', {}, '原始预报'), P.kv([
      ['运输线路', P.routeName(order.routeId)], ['货物品名', order.product], ['目的地 / 编码', [order.destination, order.destinationCode].filter(Boolean).join(' / ')], ['邮编', order.postalCode],
      ['收件人', order.recipient], ['收件人公司', order.recipientCompany], ['收件人电话', order.phone], ['收件人邮编', order.recipientPostalCode],
      ['城市', order.city], ['省州', order.province], ['收件地址', order.address], ['预报总件数', order.totalPieces],
      ['总收货实重 kg', wText(weights.actual)], ['总收货体积重 kg', wText(weights.volumetric)], ['总计费重 kg', wText(weights.chargeable)],
      ['备注', order.notes]
    ]), P.forecastPieces(order));
  };
  // v15.2.3：箱型明细选填 —— 客户没填（piecesDeclared=false，或预览里 pieces 为空）就只显示总件数；填了的照旧逐箱列出，与海鸥实测分开保存、分开显示
  P.forecastPieces = order => {
    const pieces = Array.isArray(order.pieces) ? order.pieces : [];
    if (order.piecesDeclared === false || !pieces.length) return P.el('p', { class: 'small muted forecast-no-pieces' }, '未填写箱型明细，仅按总件数 ' + (order.totalPieces ?? '—') + ' 箱预报。');
    return P.table(['客户分箱号', '预报重量 kg', '预报尺寸 cm'], pieces.map((p, index) => P.el('tr', {}, P.el('td', {}, Number(order.totalPieces) === 1 && pieces.length === 1 ? order.reference : p.customerBoxNo || `${order.reference}-${p.sequence || index + 1}`), P.el('td', {}, P.number(p.weight)), P.el('td', {}, [p.length, p.width, p.height].map(P.number).join(' × ')))));
  };
  // v15.2.5：包裹预报（formVersion 2：客户订单号 / 海鸥线路 / 海鸥ID + 收件地址 / 快递单号 / 重量 / 货位 / 打包箱明细，或新模板批量导入）
  P.isParcel = order => Number(order?.formVersion) === 2;
  P.parcelAddress = o => [o.recipient, [o.phoneCode ? '+' + String(o.phoneCode).replace(/^00/, '') : '', o.phone].filter(Boolean).join(' '),
  [o.destination, o.province, o.city, o.district].filter(Boolean).join(' '), [o.address, o.houseNumber].filter(Boolean).join(' '),
  o.recipientPostalCode, o.extraAddress, o.recipientEmail].filter(Boolean).join('\n');
  P.parcelForecastWeights = order => {
    const boxes = Array.isArray(order?.boxes) ? order.boxes : [];
    const pieces = Array.isArray(order?.pieces) ? order.pieces : [];
    let actual = Number.isFinite(Number(order?.weight)) && Number(order?.weight) > 0 ? Number(order.weight) : null;
    let volumetric = Number.isFinite(Number(order?.volumetricWeight)) && Number(order?.volumetricWeight) > 0 ? Number(order.volumetricWeight) : null;
    let chargeable = Number.isFinite(Number(order?.chargeableWeight)) && Number(order?.chargeableWeight) > 0 ? Number(order.chargeableWeight) : null;
    if ((actual === null || volumetric === null) && boxes.length) {
      let aSum = 0, vSum = 0, ok = true;
      for (const b of boxes) {
        const c = Number(b.count) || 0, w = Number(b.weight) || 0, l = Number(b.length) || 0, wi = Number(b.width) || 0, h = Number(b.height) || 0;
        if (c <= 0 || w <= 0 || l <= 0 || wi <= 0 || h <= 0) { ok = false; break; }
        aSum += w * c;
        vSum += (l * wi * h / 6000) * c;
      }
      if (ok) {
        if (actual === null) actual = aSum;
        if (volumetric === null) volumetric = vSum;
      }
    } else if ((actual === null || volumetric === null) && pieces.length && order?.piecesDeclared !== false) {
      let aSum = 0, vSum = 0, ok = true;
      for (const p of pieces) {
        const w = Number(p.weight) || 0, l = Number(p.length) || 0, wi = Number(p.width) || 0, h = Number(p.height) || 0;
        if (w <= 0 || l <= 0 || wi <= 0 || h <= 0) { ok = false; break; }
        aSum += w;
        vSum += (l * wi * h / 6000);
      }
      if (ok) {
        if (actual === null) actual = aSum;
        if (volumetric === null) volumetric = vSum;
      }
    }
    if (chargeable === null && (actual !== null || volumetric !== null)) {
      chargeable = Math.ceil(Math.max(actual || 0, volumetric || 0) - 1e-9);
    }
    return { actual, volumetric, chargeable };
  };
  P.parcelForecast = order => {
    const batch = order.source === 'batch', boxes = Array.isArray(order.boxes) ? order.boxes : [];
    const weights = P.parcelForecastWeights(order), wText = v => v === null || v === undefined || v === '' ? '—' : P.number(v, { maximumFractionDigits: 2 });
    const entries = [['客户订单号', order.reference], ['运输线路', order.expressLineName || P.routeName(order.routeId)], ['客户ID', order.haiouCustomerId]];
    if (!batch) entries.push(['快递单号', order.expressNum]);
    entries.push(
      ['总件数', order.totalPieces ?? (boxes.reduce((s, r) => s + (Number(r.count) || 0), 0) || 1)],
      ['总收货实重 kg', wText(weights.actual)],
      ['总收货体积重 kg', wText(weights.volumetric)],
      ['总计费重 kg', wText(weights.chargeable)]
    );
    if (batch) {
      entries.push(
        ['目的地 / 编码', [order.destination, order.destinationCode].filter(Boolean).join(' / ')],
        ['入库仓', order.warehouse],
        ['品名合计', order.product],
        ['申报价值', order.packageValue ?? ''],
        ['报关人', order.declarant],
        ['报关人证件号', order.declarantId],
        ['报关人电话', order.declarantPhone],
        ['收件人名称', order.recipient],
        ['收件人公司', order.recipientCompany],
        ['收件人电话', order.phone],
        ['收件人邮箱', order.recipientEmail],
        ['收件人邮编', order.recipientPostalCode],
        ['收件人城市 / 省州', [order.city, order.province].filter(Boolean).join(' / ')],
        ['收件人地址 / 门牌号', [order.address, order.houseNumber].filter(Boolean).join(' ')]
      );
    } else {
      entries.push(['货位', order.location], ['收件地址', P.parcelAddress(order)]);
    }
    entries.push(['预报来源', batch ? 'Excel 批量预报' : '手动预报'], ['备注', order.notes]);
    return P.el('section', { class: 'detail-section parcel-forecast' }, P.el('h3', {}, '包裹预报'), P.kv(entries),
      boxes.length ? P.table(['打包箱实重 kg', '长 × 宽 × 高 cm', '单件体积重 kg', '包件数'], boxes.map(r => P.el('tr', {}, P.el('td', {}, P.number(r.weight)),
        P.el('td', {}, [r.length, r.width, r.height].map(P.number).join(' × ')),
        P.el('td', {}, wText((Number(r.length) * Number(r.width) * Number(r.height)) / 6000)),
        P.el('td', {}, r.count))))
        : batch ? null : P.el('p', { class: 'small muted' }, '未填写打包箱明细。'));
  };
  P.parcelStageClass = stage => ({ not_forecast: 'status-pending', forecasted: 'status-checking', in_storage: 'status-partial', packed: 'status-received' })[stage] || 'status-cancelled';
  P.parcelBadge = parcel => P.el('span', { class: 'badge ' + P.parcelStageClass(parcel?.stage || 'not_forecast') }, parcel?.stageName || '待审核');
  // 紧急需求 F40（v15.3.2）：员工看海鸥包裹与货位；客户端将原「海鸥包裹」位置替换为带代理商前缀的「运单号」。
  P.PARCEL_STAFF_ONLY = new Set(['海鸥包裹', '货位']);
  P.haiouParcel = (order, staff = false) => {
    const p = order.haiouParcel;
    if (!p) return null;
    const section = P.el('section', { class: 'detail-section haiou-parcel' }, P.el('div', { class: 'section-title' }, P.el('h3', {}, '进度'), P.parcelBadge(p)));
    const waybillDisplay = p.waybillNo || p.orderNo || order.waybill?.number || '';
    if (p.stage === 'not_forecast' && !waybillDisplay) {
      if (!staff) {
        section.append(P.kv([['运单号', '—']]));
      }
      return section;
    }
    const rows = staff ? [
      ['海鸥包裹', p.packageId ? p.packageId + (p.packageStatusName ? '（' + p.packageStatusName + '）' : '') : ''],
      ['运单号（代理商前缀）', waybillDisplay],
      ['预报到时间', P.date(p.forecastAt)], ['入库重量 kg', p.inStorageWeight ?? ''], ['货位', p.inStorageLocation],
      ['入库时间', P.date(p.inStorageAt)], ['海鸥订单号', p.orderNo ? p.orderNo + (p.orderStatusName ? '（' + p.orderStatusName + '）' : '') : ''],
      ['集包时间', P.date(p.packedAt)]
    ] : [
      ['运单号', waybillDisplay ? waybillDisplay + (p.orderStatusName ? '（' + p.orderStatusName + '）' : '') : '—'],
      ['预报到时间', P.date(p.forecastAt)], ['入库重量 kg', p.inStorageWeight ?? ''],
      ['入库时间', P.date(p.inStorageAt)], ['集包时间', P.date(p.packedAt)]
    ];
    section.append(P.kv(rows));
    if (staff && Array.isArray(p.packages) && p.packages.length) {
      section.append(P.table(['海鸥包裹', '海鸥ID', '状态', '入库重量 kg', '长 × 宽 × 高 cm', '货位'],
        p.packages.map(k => P.el('tr', {},
          P.el('td', {}, k.boxNo || '—'),
          P.el('td', {}, k.id || '—'),
          P.el('td', {}, k.statusName || '—'),
          P.el('td', {}, k.inStorageWeight === null || k.inStorageWeight === undefined ? '—' : P.number(k.inStorageWeight)),
          P.el('td', {}, [k.length, k.width, k.height].map(P.number).join(' × ')),
          P.el('td', {}, k.location || '—')
        ))));
    }
    if (staff && p.reason) section.append(P.el('p', { class: 'message error' }, p.reason));
    return section;
  };
  P.waybill = order => {
    if (!order.waybill?.number || order.haiouParcel) return null;
    return P.el('section', { class: 'detail-section' }, P.el('h3', {}, '运单号'), P.el('p', {}, order.waybill.number));
  };
  P.terminalLabelUrl = (orderId, value, download = false) => {
    if (!orderId || typeof value !== 'string') return null;
    const prefix = '/api/peer/orders/' + encodeURIComponent(String(orderId)) + '/terminal-labels/';
    if (!value.startsWith(prefix)) return null;
    const suffix = download ? '?download=1' : '';
    if (download && !value.endsWith(suffix)) return null;
    const revision = value.slice(prefix.length, download ? -suffix.length : undefined);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(revision)) return null;
    return value === prefix + revision + suffix ? value : null;
  };
  P.terminalCells = (order, piece) => {
    const terminal = piece.terminal || {}, tracking = typeof terminal.trackingNo === 'string' ? terminal.trackingNo.trim() : '';
    const carrier = typeof terminal.carrier === 'string' ? terminal.carrier.trim() : '';
    const displayTracking = tracking ? (carrier ? `${tracking}（${carrier}）` : tracking) : '';
    const voided = terminal.state === 'voided';
    const trackingCell = P.el('td', { class: 'terminal-tracking' }, displayTracking
      ? P.el('span', { class: 'terminal-number' }, displayTracking)
      : P.el('span', { class: 'terminal-state' }, voided ? '已作废，待重新生成' : '待生成'));
    const labelCell = P.el('td', { class: 'terminal-label' }), actions = P.el('div', { class: 'terminal-label-actions' });
    const reference = piece.customerReference || piece.waybillNo || '本箱';
    const view = P.terminalLabelUrl(order.id, terminal.label?.viewUrl);
    const download = P.terminalLabelUrl(order.id, terminal.label?.downloadUrl, true);
    if (view) actions.append(P.el('a', { class: 'terminal-label-link', href: view, target: '_blank', rel: 'noopener noreferrer', 'aria-label': '查看 ' + reference + ' 的面单' }, '查看'));
    if (download) actions.append(P.el('a', { class: 'terminal-label-link', href: download, download: '', 'aria-label': '下载 ' + reference + ' 的面单' }, '下载'));
    if (actions.childElementCount) labelCell.append(actions);
    else labelCell.append(P.el('span', { class: 'terminal-state' }, voided ? '已作废，待重新生成' : terminal.state === 'label_pending' || tracking ? '生成中' : '待生成'));
    return [trackingCell, labelCell];
  };
  P.actualBoxWeights = piece => {
    // Derived display values only. Keep actual measurements, forecasts, provider
    // quotations, and the source volume field untouched.
    const positive = value => (typeof value === 'number' || (typeof value === 'string' && value.trim() !== ''))
      && Number.isFinite(Number(value)) && Number(value) > 0;
    const dimensions = [piece.length, piece.width, piece.height];
    const calculated = dimensions.every(positive) ? dimensions.reduce((total, value) => total * Number(value), 1) / 6000 : null;
    const volumetric = Number.isFinite(calculated) && calculated > 0 ? calculated : null;
    return { volumetric };
  };
  P.actualOrderWeights = actual => {
    const pieces = Array.isArray(actual?.pieces) ? actual.pieces : [], count = Number(actual?.totalPieces);
    const complete = pieces.length > 0 && Number.isSafeInteger(count) && count === pieces.length;
    const positive = value => (typeof value === 'number' || (typeof value === 'string' && value.trim() !== ''))
      && Number.isFinite(Number(value)) && Number(value) > 0;
    const boxWeights = pieces.map(P.actualBoxWeights);
    const actualSum = complete && pieces.every(piece => positive(piece.weight)) ? pieces.reduce((sum, piece) => sum + Number(piece.weight), 0) : null;
    const volumeSum = complete && boxWeights.every(box => box.volumetric !== null) ? boxWeights.reduce((sum, box) => sum + box.volumetric, 0) : null;
    const actualWeight = Number.isFinite(actualSum) && actualSum > 0 ? actualSum : null;
    const volumetric = Number.isFinite(volumeSum) && volumeSum > 0 ? volumeSum : null;
    // Sum the two raw weight types independently, then compare and round UP
    // once for this order. Summing per-box maxima would overcharge mixed loads.
    const chargeable = actualWeight !== null && volumetric !== null ? Math.ceil(Math.max(actualWeight, volumetric)) : null;
    return { actual: actualWeight, volumetric, chargeable };
  };
  P.actual = order => {
    const actual = order.actual;
    if (!actual) return null;
    const totals = P.actualOrderWeights(actual), weightText = value => value === null ? '—' : P.number(value, { maximumFractionDigits: 4 });
    return P.el('section', { class: 'detail-section actual-section terminal-actual-section' }, P.el('div', { class: 'section-title' }, P.el('h3', {}, '实际入仓明细'), P.el('span', { class: 'badge status-received' }, '仓库实测')), P.el('p', { class: 'small muted' }, '以下为仓库实际收货资料，与原始预报分别保存。客户参考号后缀按实际入库顺序编号。'), P.kv([
      ['实际总箱数', actual.totalPieces], ['已入库箱数', actual.receivedPieces], ['实际总重量 kg', weightText(totals.actual)], ['总体积重 kg', weightText(totals.volumetric)], ['总计费重 kg', weightText(totals.chargeable)]
    ]), P.table(['客户参考号', '运单号', '末端运单号', '面单', '实重 kg', '体积重 kg', '实测尺寸 cm', '体积 m³'], (actual.pieces || []).map(p => {
      const weights = P.actualBoxWeights(p);
      const displayPiece = Number(actual.totalPieces) === 1 && actual.pieces.length === 1 ? { ...p, customerReference: order.reference } : p;
      return P.el('tr', {}, P.el('td', {}, displayPiece.customerReference), P.el('td', {}, p.waybillNo), ...P.terminalCells(order, displayPiece), P.el('td', {}, P.number(p.weight)), P.el('td', { class: 'actual-volumetric-weight' }, weightText(weights.volumetric)), P.el('td', {}, [p.length, p.width, p.height].map(P.number).join(' × ')), P.el('td', {}, P.number(p.volume)));
    })), P.el('p', { class: 'small muted' }, '体积重 = 长 × 宽 × 高 ÷ 6000（尺寸单位 cm）。总计费重：分别合计本票所有包裹的实重、体积重，取较大值后向上取整至整数 kg。单票单件同样适用。'), P.el('p', { class: 'small muted terminal-update-note' }, '各箱末端运单号及面单将在生成后自动更新。'));
  };
  P.progress = order => {
    const progress = order.logistics;
    if (!progress?.label || order.status === 'cancelled') return null;
    const entries = [['当前进度', progress.label], ['入库仓库', progress.warehouse], ['预计发运日期', progress.etd], ['预计抵达日期', progress.eta], ['清关结束日期', progress.clearanceDate], ['预计抵达海外仓日期', progress.warehouseEtaDate], ['进度更新时间', progress.updatedAt ? P.progressDate(progress.updatedAt) : null]].filter(([, value]) => value);
    const section = P.el('section', { class: 'detail-section logistics-section' }, P.el('h3', {}, '仓库与运输进度'), P.kv(entries));
    if (progress.history?.length) section.append(P.table(['时间', '进度'], progress.history.map(event => P.el('tr', {}, P.el('td', {}, P.progressDate(event.at)), P.el('td', {}, event.label)))));
    return section;
  };
  P.publication = (category, published) => {
    if (!['warehouse', 'tracking'].includes(category) || !published || !published.data) return null;
    const d = published.data;
    const title = { warehouse: '已发布入仓结果', tracking: '已发布物流进度' }[category];
    const section = P.el('section', { class: 'detail-section published' }, P.el('div', { class: 'section-title' }, P.el('h3', {}, title), P.el('span', { class: 'muted small' }, '版本 ' + published.version + ' · ' + P.date(published.publishedAt))));
    if (category === 'warehouse') {
      section.append(P.kv([['预报总件数', d.totalPieces], ['已入库', d.receivedPieces], ['待到货', d.pendingPieces]]), P.table(['箱序', '实测重量 kg', '实测尺寸 cm', '入库时间'], (d.pieces || []).map(p => P.el('tr', {}, P.el('td', {}, p.sequence), P.el('td', {}, P.number(p.weight)), P.el('td', {}, [p.length, p.width, p.height].map(P.number).join(' × ')), P.el('td', {}, P.date(p.receivedAt))))));
    } else if (category === 'tracking') {
      section.append(P.kv([['运单号', d.trackingNumber], ['承运方', d.carrier], ['物流状态', d.status]]), P.table(['时间', '节点', '地点'], (d.events || []).map(e => P.el('tr', {}, P.el('td', {}, e.time), P.el('td', {}, e.status), P.el('td', {}, e.location)))));
    }
    return section;
  };
  P.publications = order => {
    const section = P.el('div', { class: 'publications' });
    for (const category of ['warehouse', 'tracking']) { const card = P.publication(category, order.published?.[category]); if (card) section.append(card); }
    if (!section.childElementCount) section.append(P.el('p', { class: 'notice' }, order.logistics ? '当前仓库与运输进度已同步。' : order.actual ? '实际入仓资料已展示。物流进度将在审核发布后展示。' : '暂无可查看的入仓资料。物流进度将在审核发布后展示。'));
    return section;
  };
  P.openDialog = (dialog, title, body) => { dialog.querySelector('[data-dialog-title]').textContent = title; dialog.querySelector('[data-dialog-body]').replaceChildren(body); if (!dialog.open) dialog.showModal(); };
  document.querySelectorAll('[data-close-dialog]').forEach(button => button.addEventListener('click', () => button.closest('dialog').close()));
})();
