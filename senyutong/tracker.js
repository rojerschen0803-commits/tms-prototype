"use strict";

const $ = (sel) => document.querySelector(sel);

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])
  );
}

const ROUTE_LABELS = { sea: "🚢 海运", rail: "🚂 铁路", air: "✈️ 特快空运", air_economy: "✈️ 经济空运", truck: "🚛 卡航" };

/* ---------- 城市坐标映射 ---------- */
const CITY_COORDS = {
  "青田": [28.1351, 120.2884],
  "西安": [34.3416, 108.9398],
  "盐田": [22.586, 114.275],
  "兰州": [36.0611, 103.8343],
  "嘉峪关": [39.7731, 98.2892],
  "乌鲁木齐": [43.8256, 87.6168],
  "阿拉山口": [45.1723, 82.5643],
  "阿拉木图": [43.2220, 76.8512],
  "阿斯塔纳": [51.1605, 71.4704],
  "叶卡捷琳堡": [56.8389, 60.6057],
  "莫斯科": [55.7558, 37.6173],
  "明斯克": [53.9045, 27.5615],
  "布列斯特": [52.0976, 23.7341],
  "华沙": [52.2297, 21.0122],
  "马拉舍维奇": [52.0270, 23.5286],
  "柏林": [52.5200, 13.4050],
  "杜塞尔多夫": [51.4344, 6.7623],
  "阿姆斯特丹": [52.3676, 4.9041],
  "义乌": [29.3060, 120.0751], "深圳": [22.5431, 114.0579],
  "上海": [31.2304, 121.4737], "宁波": [29.8683, 121.5440],
  "广州": [23.1291, 113.2644], "青岛": [36.0671, 120.3826],
  "天津": [39.0842, 117.2009], "厦门": [24.4798, 118.0894],
  "香港": [22.3193, 114.1694], "喀什": [39.4704, 75.9896],
  "郑州": [34.7466, 113.6253], "重庆": [29.5630, 106.5516],
  "成都": [30.5728, 104.0668], "武汉": [30.5928, 114.3055],
  "长沙": [28.2282, 112.9388], "苏州": [31.2989, 120.5853],
  "北京": [39.9042, 116.4074], "杭州": [30.2741, 120.1551],
  "霍尔果斯": [44.2015, 80.4150], "满洲里": [49.5966, 117.4327],
  "二连浩特": [43.6525, 111.9779], "凭祥": [22.0965, 106.7506],
  "磨憨": [21.4618, 101.6872], "瑞丽": [24.0107, 97.8521],
  "绥芬河": [44.4125, 131.1514], "珲春": [42.8623, 130.3659],
  "丹东": [40.1243, 124.3870], "图们": [42.9680, 129.8438],
  "友谊关": [21.9700, 106.7300], "河口": [22.5070, 103.9390],
  "台北": [25.0330, 121.5654], "高雄": [22.6273, 120.3014],
  "塔什干": [41.2995, 69.2401],
  "杜尚别": [38.5598, 68.7870], "比什凯克": [42.8746, 74.5698],
  "阿什哈巴德": [37.9601, 58.3261], "撒马尔罕": [39.6270, 66.9750],
  "巴库": [40.4093, 49.8671], "圣彼得堡": [59.9343, 30.3351],
  "喀山": [55.7963, 49.1088], "新西伯利亚": [55.0084, 82.9357],
  "克拉科夫": [50.0647, 19.9450],
  "杜伊斯堡": [51.4344, 6.7623], "汉堡": [53.5511, 9.9937],
  "慕尼黑": [48.1351, 11.5820], "法兰克福": [50.1109, 8.6821],
  "科隆": [50.9375, 6.9603],
  "列日": [50.6326, 5.5797], "布鲁塞尔": [50.8503, 4.3517],
  "安特卫普": [51.2194, 4.4025], "鹿特丹": [51.9244, 4.4777],
  "巴黎": [48.8566, 2.3522],
  "里加": [56.9496, 24.1052], "维尔纽斯": [54.6872, 25.2797], "明斯克": [53.9045, 27.5615],
  "伦敦": [51.5074, -0.1278], "马德里": [40.4168, -3.7038],
  "巴塞罗那": [41.3851, 2.1734], "米兰": [45.4642, 9.1900],
  "罗马": [41.9028, 12.4964], "维也纳": [48.2082, 16.3738],
  "布达佩斯": [47.4979, 19.0402], "布拉格": [50.0755, 14.4378],
  "洛杉矶": [34.0522, -118.2437], "纽约": [40.7128, -74.0060],
  "芝加哥": [41.8781, -87.6298], "旧金山": [37.7749, -122.4194],
  "东京": [35.6762, 139.6503], "大阪": [34.6937, 135.5023],
  "首尔": [37.5665, 126.9780], "釜山": [35.1796, 129.0756],
  "新加坡": [1.3521, 103.8198], "吉隆坡": [3.1390, 101.6869],
  "曼谷": [13.7563, 100.5018], "悉尼": [-33.8688, 151.2093],
  "墨尔本": [-37.8136, 144.9631],
};

/** 从节点文本中提取城市（铁路/卡航优先按规则映射） */
function extractNodeCity(text, routeType) {
  if (!text) return null;
  // 铁路 / 卡航 节点→城市精确映射
  if (routeType === "rail" || routeType === "truck") {
    if (routeType === "truck" && text.includes("已出青田仓")) return "青田";
    if (text.includes("出库")) return "青田";
    if (text.includes("发车")) return "西安";
    if (text.includes("马拉")) return "马拉舍维奇";
    if (text.includes("清关") || text.includes("放行")) return "马拉舍维奇";
    if (text.includes("口岸") || text.includes("出境") || text.includes("出口")) return "阿拉山口";
    if (text.includes("哈萨克")) return "阿拉木图";
    if (text.includes("白俄罗斯")) return "明斯克";
    if (text.includes("俄罗斯")) return "莫斯科";
    if (text.includes("布列斯特")) return "布列斯特";
    if (text.includes("拉脱维亚")) return "里加";
    if (text.includes("立陶宛")) return "维尔纽斯";
    if (text.includes("波兰")) return "华沙";
    if (text.includes("交仓")) return routeType === "rail" ? "杜塞尔多夫" : "阿姆斯特丹";
  }
  // 海运 节点→城市精确映射
  if (routeType === "sea") {
    if (text.includes("出库")) return "青田";
    if (text.includes("船已开") || text.includes("大船已开")) return "盐田";
    // 清关/提柜/入港/交仓都在鹿特丹
    if (text.includes("清关") || text.includes("放行") || text.includes("提柜") || text.includes("入港") || text.includes("交仓")) return "鹿特丹";
  }
  // 空运 节点→城市精确映射
  if (routeType === "air" || routeType === "air_economy") {
    if (text.includes("仓库收货") || text.includes("出库")) return "青田";
    // 报关/起飞 在上海浦东
    if (text.includes("报关") || text.includes("起飞")) return "上海";
    // 抵达/清关在列日
    if (text.includes("抵达") || text.includes("清关") || text.includes("放行")) return "列日";
  }
  // 通用：从文本中匹配城市名
  for (const city of Object.keys(CITY_COORDS)) {
    if (text.includes(city)) return city;
  }
  return null;
}

/* ---------- 弯曲路径中间点（让路线沿真实铁路/公路走向） ---------- */
const PATH_MIDPOINTS = {
  "rail": {
    "西安-阿拉山口": [[36.0611,103.8343],[39.7731,98.2892],[43.8256,87.6168]],
    "阿拉山口-阿拉木图": [[44.5,80.0]],
    "阿拉木图-莫斯科": [[51.1605,71.4704],[56.8389,60.6057]],
    "莫斯科-明斯克": [[55.7558,37.6173]],
    "明斯克-里加": [[56.9496,24.1052]],
    "里加-维尔纽斯": [[54.6872,25.2797]],
    "维尔纽斯-华沙": [[52.2297,21.0122]],
    "华沙-马拉舍维奇": [],
    "马拉舍维奇-杜塞尔多夫": [[52.5200,13.4050]],
  },
  "truck": {
    "西安-阿拉山口": [[36.0611,103.8343],[39.7731,98.2892],[43.8256,87.6168]],
    "阿拉山口-阿拉木图": [[44.5,80.0]],
    "阿拉木图-莫斯科": [[51.1605,71.4704],[56.8389,60.6057]],
    "莫斯科-明斯克": [[55.7558,37.6173]],
    "明斯克-里加": [[56.9496,24.1052]],
    "里加-维尔纽斯": [[54.6872,25.2797]],
    "维尔纽斯-华沙": [[52.2297,21.0122]],
    "华沙-马拉舍维奇": [],
    "马拉舍维奇-阿姆斯特丹": [[52.5200,13.4050]],
  },
  "sea": {
    "青田-盐田": [[30.0,120.5],[25.0,118.0],[22.586,114.275]],
    "盐田-鹿特丹": [
      [18.0,115.5],[10.0,108.0],[1.35,105.0],[2.0,80.0],
      [10.0,55.0],[15.0,42.0],[25.0,35.0],[30.0,32.0],
      [33.0,28.0],[36.0,18.0],[38.0,5.0],[40.0,-2.0],
      [45.0,-5.0],[48.0,2.0],[51.0,4.0],[51.9244,4.4777]
    ],
    "鹿特丹-杜塞尔多夫": [[51.85,5.5],[51.4344,6.7623]],
  },
  "air": {
    "青田-上海": [[30.0,120.5],[31.2304,121.4737]],
    "上海-列日": [
      [34.0,116.0],[38.0,106.0],[43.0,88.0],[46.0,78.0],
      [50.0,65.0],[53.0,45.0],[54.0,30.0],[53.0,18.0],
      [51.5,10.0],[50.6326,5.5797]
    ],
    "列日-杜塞尔多夫": [[51.0,6.0],[51.4344,6.7623]],
  }
};

function parseDate(dateStr) {
  if (!dateStr) return null;
  try {
    // 统一为 ISO 格式：YYYY-MM-DD HH:MM:SS → YYYY-MM-DDTHH:MM:SS
    const iso = String(dateStr).replace(/\//g, '-').replace(' ', 'T');
    const d = new Date(iso);
    d.setHours(0,0,0,0);
    if (isNaN(d.getTime())) return null;
    return d;
  } catch (e) { return null; }
}

/** 计算累计运输天数（铁路/卡航从"发车"，海运从"大船已开"，空运从"出库"，到"清关放行"）
 * 未放行时：计算从发车到今天的天数；已放行时：计算从发车到放行的天数 */
function hasDomesticStage(nodes) {
  return (nodes || []).some(n => n.domestic_rule_version === "qingtian-actual-v1"
    || n.exclude_from_transit === true
    || (String(n.text || "").includes("国内") && /不(?:算|计|计算).*(?:时效|计时)/.test(String(n.text || ""))));
}

function calcTransitDays(nodes, routeType) {
  let startDate = null, endDate = null;
  const domesticStage = hasDomesticStage(nodes);
  for (const n of nodes || []) {
    const text = String(n.text || "").trim();
    if (domesticStage && (n.exclude_from_transit === true
        || (text.includes("国内") && /不(?:算|计|计算).*(?:时效|计时)/.test(text))
        || /预计[^，。；;]*(?:发车|发运)/.test(text))) continue;
    const date = parseDate(n.date);
    const startsTransit = domesticStage && routeType === "air_economy" ? text === "包裹已出库"
      : domesticStage && routeType === "truck" ? text === "已发车"
      : text.includes("发车") || text.includes("船已开") || text.includes("大船已开") || text.includes("出库");
    if (startsTransit && date) startDate = date;
    if ((text.includes("清关放行") || text.includes("海关已放行") || text.includes("清关完成") || text.includes("放行")) && date) endDate = date;
  }
  if (!startDate) return null;
  if (endDate) {
    return Math.max(0, Math.round((endDate - startDate) / (86400000)));
  }
  // 未放行：算到今天
  const today = new Date();
  today.setHours(0,0,0,0);
  return Math.max(0, Math.round((today - startDate) / (86400000)));
}

/** 构建完整弯曲路径 */
function buildFullPath(coordNodes, routeType) {
  if (!coordNodes || coordNodes.length === 0) return [];
  const path = [];
  for (let i = 0; i < coordNodes.length; i++) {
    path.push([coordNodes[i].lat, coordNodes[i].lng]);
    if (i < coordNodes.length - 1) {
      const key = `${coordNodes[i].city}-${coordNodes[i+1].city}`;
      const mids = (PATH_MIDPOINTS[routeType === "air_economy" ? "air" : routeType] || {})[key] || [];
      path.push(...mids);
    }
  }
  return path;
}

/** 根据当前时间计算包裹在路径上的位置 */
function calcPackagePos(coordNodes, fullPath, routeType) {
  if (!coordNodes || coordNodes.length === 0 || !fullPath || fullPath.length === 0) {
    return [51.4344, 6.7623]; // 默认：杜塞尔多夫
  }
  const now = new Date();
  now.setHours(0,0,0,0);

  // 为每个节点计算在 fullPath 中的索引
  const nodePathIndices = [];
  let pathIdx = 0;
  for (let i = 0; i < coordNodes.length; i++) {
    nodePathIndices.push(pathIdx);
    pathIdx++;
    if (i < coordNodes.length - 1) {
      const key = `${coordNodes[i].city}-${coordNodes[i+1].city}`;
      const mids = (PATH_MIDPOINTS[routeType === "air_economy" ? "air" : routeType] || {})[key] || [];
      pathIdx += mids.length;
    }
  }

  // 找到当前时间所在的节点区间
  for (let i = 0; i < coordNodes.length - 1; i++) {
    const d1 = parseDate(coordNodes[i].date);
    const d2 = parseDate(coordNodes[i+1].date);
    if (!d1 || !d2) continue;
    if (now >= d1 && now < d2) {
      const ratio = (now - d1) / (d2 - d1);
      const startIdx = nodePathIndices[i];
      const endIdx = nodePathIndices[i+1];
      const subIdx = startIdx + ratio * (endIdx - startIdx);
      const idx = Math.floor(subIdx);
      const frac = subIdx - idx;
      if (idx >= fullPath.length - 1) return fullPath[fullPath.length - 1];
      const a = fullPath[idx];
      const b = fullPath[idx + 1];
      return [a[0] + (b[0]-a[0])*frac, a[1] + (b[1]-a[1])*frac];
    }
  }

  // 超出所有模板节点：停留在最后一个已知节点位置（不要跳到终点）
  if (coordNodes.length > 0) {
    const lastDate = parseDate(coordNodes[coordNodes.length-1].date);
    if (lastDate && now >= lastDate) {
      const lastNode = coordNodes[coordNodes.length - 1];
      return [lastNode.lat, lastNode.lng];
    }
  }
  return fullPath[0];
}

let currentMap = null;

// ISO 国家代码 -> 中文国家名（用于 carrier 展示）
const COUNTRY_CODE_TO_CN = {
  "IT": "意大利", "DE": "德国", "FR": "法国", "ES": "西班牙",
  "AT": "奥地利", "GB": "英国", "NL": "荷兰", "PL": "波兰",
  "PT": "葡萄牙", "CZ": "捷克", "HU": "匈牙利", "BE": "比利时",
  "US": "美国", "CN": "中国", "RU": "俄罗斯", "KZ": "哈萨克斯坦",
  "BY": "白俄罗斯", "GR": "希腊", "RO": "罗马尼亚", "BG": "保加利亚",
  "DK": "丹麦", "SE": "瑞典", "FI": "芬兰", "NO": "挪威",
  "CH": "瑞士", "SK": "斯洛伐克", "SI": "斯洛文尼亚",
  "HR": "克罗地亚", "RS": "塞尔维亚", "IE": "爱尔兰", "LU": "卢森堡",
};

const IS_LOCAL_VIEW = ["localhost", "127.0.0.1", "::1"].includes(window.location.hostname.toLowerCase());
let currentShowAll = IS_LOCAL_VIEW;

// v15.0.23：本页是森煜通的查询入口，只查 SYT 开头的单号（每个品牌各有自己的页面和脚本，不共用）。
const ORDER_NO_PREFIX = "SYT";

// 规整输入：去首尾空白、转大写（库里的单号都是大写，原来输小写一律查不到）。
// 不是本页前缀开头的返回 null —— 不发查询。
function normalizeOrderNo(raw) {
  const no = String(raw ?? "").trim().toUpperCase();
  return no.startsWith(ORDER_NO_PREFIX) ? no : null;
}

async function queryTracking() {
  const input = $("#xyInput");
  const btn = $("#btnSearch");
  const resultArea = $("#resultArea");
  if (!input.value.trim()) return;
  const xy = normalizeOrderNo(input.value);
  if (!xy) {
    resultArea.innerHTML = `<div class="error-msg">请输入以 ${ORDER_NO_PREFIX} 开头的订单号</div>`;
    return;
  }
  input.value = xy;

  const showAll = currentShowAll;

  btn.disabled = true;
  btn.textContent = "查询中...";
  resultArea.innerHTML = '<div class="loading"><div class="spinner"></div><p>正在查询物流轨迹...</p></div>';

  try {
    const url = `/api/client/tracking?xy_no=${encodeURIComponent(xy)}&tracking=1`;
    const resp = await fetch(url);
    const data = await resp.json();

    // 把查询状态写入 URL，刷新后可恢复
    const newUrl = new URL(window.location.href);
    newUrl.searchParams.set('xy_no', xy);
    // 显示范围由当前访问域名决定，不通过 URL 参数切换。
    newUrl.searchParams.delete('all');
    history.replaceState(null, '', newUrl.toString());

    if (!resp.ok) {
      if (data.need_bind) {
        resultArea.innerHTML = renderNeedBind(data);
      } else {
        resultArea.innerHTML = `<div class="error-msg">${esc(data.error || "查询失败")}</div>`;
      }
      return;
    }

    resultArea.innerHTML = renderResult(data, showAll);
    // 初始化轨迹地图
    if (data.nodes && data.nodes.length > 0) {
      setTimeout(() => initTrackingMap(data.nodes, data.route_type), 0);
    }
  } catch (e) {
    resultArea.innerHTML = `<div class="error-msg">网络错误: ${esc(e.message)}</div>`;
  } finally {
    btn.disabled = false;
    btn.textContent = "查询";
  }
}

function renderNeedBind(data) {
  return `
    <div class="result-card">
      <div class="result-header">
        <span class="xy-no">${esc(data.xy_no)}</span>
      </div>
      <div class="empty-state">
        <div class="icon">⏳</div>
        <h3>该订单暂未绑定轨迹模板</h3>
        <p>轨迹数据正在准备中，请联系客服获取最新物流状态</p>
      </div>
    </div>
  `;
}

// 渲染一组 17TRACK 事件（绿点时间轴）
function renderTrackingEvents(events) {
  if (!events || events.length === 0) return "";
  let h = "";
  for (const e of events) {
    const statusText = {
      Delivered: "✅ 已签收",
      OutForDelivery: "🚚 派送中",
      InTransit: "📦 运输中",
      AvailableForPickup: "🏢 待取件",
      InfoReceived: "📋 信息已接收",
      NotFound: "❓ 未查到",
      DeliveryFailure: "⚠ 派送失败",
      Exception: "⚠ 异常",
      Expired: "⏰ 已过期",
    }[e.status] || e.status || "";

    h += '<div class="timeline-item">';
    h += '<div class="timeline-dot dot-17track"></div>';
    h += `<div class="timeline-date">${esc(e.date || "")}</div>`;
    h += `<div class="timeline-text">${esc(e.text || "")}</div>`;
    if (statusText) {
      h += `<div class="timeline-meta">${statusText}</div>`;
    }
    h += '</div>';
  }
  return h;
}

function renderResult(data, showAll = false) {
  const nodes = data.nodes || [];
  const tracking = data.tracking;
  const trackingEvents = tracking?.events || [];
  const hasTracking = tracking && trackingEvents.length > 0;
  const routeType = data.route_type || "";
  const transferNos = tracking?.transfer_nos || [];
  const carriers = tracking?.carriers || {};

  // ---------- 左侧时间轴 HTML ----------
  let leftHtml = '<div class="result-card">';

  const routeLabel = ROUTE_LABELS[routeType] || routeType;
  leftHtml += '<div class="result-header">';
  leftHtml += `<span class="xy-no">${esc(data.xy_no)}</span>`;
  if (routeType) leftHtml += `<span class="badge badge-${esc(routeType)}">${esc(routeLabel)}</span>`;
  const boxCount = data.box_count || 1;
  leftHtml += `<span class="badge-box">${boxCount}箱</span>`;
  if (transferNos.length > 0) leftHtml += `<span class="transfer-list">转单号: <span class="transfer-values">${esc(transferNos.join("、"))}</span></span>`;

  const carrierSet = new Map();
  for (const tn of transferNos) {
    const c = carriers[tn];
    if (c && c.name) { const key = `${c.name}-${c.country}`; if (!carrierSet.has(key)) carrierSet.set(key, c); }
  }
  if (carrierSet.size > 0) {
    leftHtml += '<div class="carrier-list">';
    for (const c of carrierSet.values()) {
      const cleanName = String(c.name || "").replace(/\s*\([^)]+\)\s*$/, "").trim();
      const countryName = COUNTRY_CODE_TO_CN[c.country] || c.country;
      const label = countryName ? `${esc(cleanName)} (${esc(countryName)})` : esc(cleanName);
      leftHtml += '<div class="carrier-item">';
      if (c.homepage) leftHtml += `<a href="${esc(c.homepage)}" target="_blank" class="carrier-link">🚚 ${label}</a>`;
      else leftHtml += `<span class="carrier-name">🚚 ${label}</span>`;
      if (c.tel) leftHtml += `<span class="carrier-tel">📞 ${esc(c.tel)}</span>`;
      leftHtml += '</div>';
    }
    leftHtml += '</div>';
  }
  leftHtml += '</div>';

  if (nodes.length === 0 && !hasTracking) {
    leftHtml += `<div class="empty-state"><div class="icon">📭</div><h3>暂无轨迹数据</h3><p>该订单尚未产生物流轨迹，请稍后再试</p></div>`;
  } else {
    leftHtml += '<div class="timeline">';
    const today = new Date().toISOString().split("T")[0];
    let reachedToday = false;
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      const nodeDate = (n.date || "").split(" ")[0];
      const isDone = nodeDate <= today;
      const isDelay = n.is_delay;
      const isCleared = n.is_cleared;
      // showAll=true 时显示全部节点（含未来），不做截断
      if (!showAll && !reachedToday && nodeDate > today) {
        leftHtml += '<div class="timeline-item current"><div class="timeline-dot dot-current"></div><div class="timeline-date">预计</div><div class="timeline-text" style="color:var(--text3);font-style:italic">' + esc(n.text || "") + '</div></div>';
        reachedToday = true;
      } else {
        let dotClass = isDone ? "dot-done" : "dot-pending";
        leftHtml += `<div class="timeline-item"><div class="timeline-dot ${dotClass}"></div><div class="timeline-date">${esc(n.date || "")}</div><div class="timeline-text">${esc(n.text || "")}</div>`;
        if (isDelay) leftHtml += '<div class="timeline-meta delay">⚠ 海关查验延迟</div>';
        if (isCleared) leftHtml += '<div class="timeline-meta cleared">✅ 海关已放行</div>';
        leftHtml += '</div>';
      }
    }
    if (hasTracking) {
      const groups = {}; const groupOrder = [];
      for (const e of trackingEvents) { const tn = e.transfer_no || "未知包裹"; if (!groups[tn]) { groups[tn] = []; groupOrder.push(tn); } groups[tn].push(e); }
      for (const tn of transferNos) { if (!groups[tn]) { groups[tn] = []; groupOrder.push(tn); } }
      if (groupOrder.length === 1) { leftHtml += `<div class="divider"><span>📦 尾程物流信息（${esc(groupOrder[0])}）</span></div>` + renderTrackingEvents(groups[groupOrder[0]]); }
      else {
        leftHtml += `<div class="divider"><span>📦 尾程物流信息（${transferNos.length} 个包裹）</span></div>`;
        for (let i = 0; i < groupOrder.length; i++) { const tn = groupOrder[i], evts = groups[tn]; leftHtml += `<div class="divider sub"><span>包裹${i+1} · ${esc(tn)}</span></div>`; if (evts.length > 0) leftHtml += renderTrackingEvents(evts); else leftHtml += `<div style="padding:4px 0 12px 28px;font-size:12px;color:var(--text3)">暂无物流轨迹</div>`; }
      }
    }
    if (tracking?.error) { leftHtml += '<div class="divider"><span>📦 尾程物流信息</span></div><div style="padding:8px 0 8px 28px;font-size:12px;color:var(--text3)">⚠ 暂时无法获取尾程物流数据: ' + esc(tracking.error) + '</div>'; }
    leftHtml += '</div>';
  }
  leftHtml += '</div>';

  // ---------- 右侧地图 HTML ----------
  let rightHtml = '';
  if (nodes.length > 0) {
    rightHtml = `
      <div class="map-wrap" id="trackingMapWrap">
        <div class="map-header">
          <span class="map-title">🌍 轨迹地图</span>
          <span style="font-size:11px;color:var(--text3);" id="mapNodeStatus"></span>
        </div>
        <div class="map-container" id="trackingMap"></div>
      </div>
    `;
  }

  // 两栏包裹
  if (rightHtml) {
    return `<div class="result-wrap"><div>${leftHtml}</div><div>${rightHtml}</div></div>`;
  }
  return leftHtml;
}

// 绑定事件
$("#btnSearch")?.addEventListener("click", queryTracking);
$("#xyInput")?.addEventListener("keydown", (e) => {
  if (e.key === "Enter") queryTracking();
});

// ---------- 页面加载时从 URL 恢复查询状态 ----------
(function initFromUrl() {
  const params = new URLSearchParams(window.location.search);
  const xyFromUrl = params.get('xy_no');
  if (xyFromUrl) {
    const input = $("#xyInput");
    if (input) input.value = xyFromUrl;
    currentShowAll = IS_LOCAL_VIEW;
    queryTracking();
  }
})();

// ---------------- 轨迹地图可视化 ----------------
function initTrackingMap(nodes, routeType) {
  const container = document.getElementById("trackingMap");
  if (!container) return;

  if (currentMap) { currentMap.remove(); currentMap = null; }

  // 解析节点坐标
  const mapNodes = [];
  let lastKnown = null;
  for (const node of nodes) {
    const city = extractNodeCity(node.text, routeType);
    if (city) {
      const [lat, lng] = CITY_COORDS[city];
      lastKnown = { lat, lng, city };
      mapNodes.push({ ...node, lat, lng, city, hasCoord: true });
    } else if (lastKnown) {
      mapNodes.push({ ...node, lat: lastKnown.lat, lng: lastKnown.lng, city: lastKnown.city, hasCoord: false });
    } else {
      mapNodes.push({ ...node, hasCoord: false });
    }
  }

  const coordNodes = mapNodes.filter(n => n.hasCoord);
  if (coordNodes.length === 0) {
    container.innerHTML = '<p style="color:var(--text3);text-align:center;padding:100px 20px;font-size:13px;">暂无地图轨迹数据</p>';
    return;
  }

  // 追加终点城市（仅用于画路线延伸，不参与包裹时间定位）
  let endPoint = null;
  if (routeType === "rail" && coordNodes.length > 0) {
    endPoint = { city: "杜塞尔多夫", lat: CITY_COORDS["杜塞尔多夫"][0], lng: CITY_COORDS["杜塞尔多夫"][1] };
  } else if (routeType === "truck" && coordNodes.length > 0) {
    endPoint = { city: "阿姆斯特丹", lat: CITY_COORDS["阿姆斯特丹"][0], lng: CITY_COORDS["阿姆斯特丹"][1] };
  } else if (routeType === "sea" && coordNodes.length > 0) {
    endPoint = { city: "杜塞尔多夫", lat: CITY_COORDS["杜塞尔多夫"][0], lng: CITY_COORDS["杜塞尔多夫"][1] };
  } else if ((routeType === "air" || routeType === "air_economy") && coordNodes.length > 0) {
    endPoint = { city: "杜塞尔多夫", lat: CITY_COORDS["杜塞尔多夫"][0], lng: CITY_COORDS["杜塞尔多夫"][1] };
  }

  // 画路线用 extendedNodes（含终点延伸），包裹定位用 coordNodes（不含终点）
  const extendedNodes = endPoint ? [...coordNodes, endPoint] : coordNodes;

  const map = L.map(container, { zoomControl: false, attributionControl: false });
  currentMap = map;
  L.control.zoom({ position: 'topright' }).addTo(map);

  const isDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  const tileUrl = isDark
    ? 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png'
    : 'https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png';
  L.tileLayer(tileUrl, {
    attribution: '&copy; OSM &copy; CARTO',
    subdomains: 'abcd', maxZoom: 18, minZoom: 2
  }).addTo(map);

  const today = new Date(); today.setHours(0,0,0,0);

  // 构建弯曲路径（含终点延伸）
  const fullPath = buildFullPath(extendedNodes, routeType);

  // 画弯曲路线
  if (fullPath.length > 1) {
    L.polyline(fullPath, { color: isDark ? '#60a5fa' : '#3b82f6', weight: 3, opacity: 0.7, lineCap: 'round', lineJoin: 'round' }).addTo(map);
  }

  // 节点标记（只在模板节点位置显示，不含终点延伸）
  coordNodes.forEach((node, idx) => {
    let nodeDate = null;
    try { nodeDate = new Date(node.date.replace(/\//g, '-')); nodeDate.setHours(0,0,0,0); } catch(e) {}
    let status = 'future';
    if (nodeDate) { if (nodeDate < today) status = 'completed'; else if (nodeDate.getTime() === today.getTime()) status = 'current'; }

    const colors = { completed: '#10b981', current: '#3b82f6', future: '#9ca3af' };
    const marker = L.circleMarker([node.lat, node.lng], {
      radius: status === 'current' ? 10 : 6,
      fillColor: colors[status], color: '#fff', weight: 2, opacity: 1, fillOpacity: status === 'future' ? 0.4 : 0.9
    }).addTo(map);
    marker.bindPopup(`<b>${esc(node.date)}</b><br>${esc(node.text)}${node.city ? '<br><small style="color:#666">📍 ' + esc(node.city) + '</small>' : ''}`);
  });

  // 起点标记 🚩
  const startIcon = L.divIcon({ className: '', html: '<div style="font-size:22px;">🚩</div>', iconSize: [24,24], iconAnchor: [4,22] });
  L.marker([coordNodes[0].lat, coordNodes[0].lng], { icon: startIcon, zIndexOffset: 900 }).addTo(map)
    .bindPopup(`<b>起点</b><br>${esc(coordNodes[0].city)}`);

  // 终点标记 🏁（如果路线延伸到终点城市）
  const routeEnd = endPoint || coordNodes[coordNodes.length - 1];
  const endIcon = L.divIcon({ className: '', html: '<div style="font-size:22px;">🏁</div>', iconSize: [24,24], iconAnchor: [20,22] });
  L.marker([routeEnd.lat, routeEnd.lng], { icon: endIcon, zIndexOffset: 900 }).addTo(map)
    .bindPopup(`<b>终点</b><br>${esc(routeEnd.city)}`);

  // 包裹图标（铁路🚂 卡航🚛 海运🚢 空运✈️）
  const routeIconMap = { rail: '🚂', truck: '🚛', sea: '🚢', air: '✈️', air_economy: '✈️' };
  const pkgIcon = routeIconMap[routeType] || '📦';
  const packageIcon = L.divIcon({
    className: 'package-marker',
    html: `<div style="font-size:26px;text-align:center;line-height:30px;filter:drop-shadow(0 2px 4px rgba(0,0,0,0.3));">${pkgIcon}</div>`,
    iconSize: [30,30], iconAnchor: [15,20]
  });
  const initPos = calcPackagePos(coordNodes, fullPath, routeType);
  const packageMarker = L.marker(initPos, { icon: packageIcon, zIndexOffset: 1000 }).addTo(map);

  // 状态栏：累计运输时间
  const transitNodes = hasDomesticStage(nodes) ? nodes : coordNodes;
  const transitDays = calcTransitDays(transitNodes, routeType);
  const hasCleared = transitNodes.some(n => (n.text || "").includes("放行"));
  const statusEl = document.getElementById("mapNodeStatus");
  if (statusEl) {
    if (transitDays !== null && transitDays > 0) {
      statusEl.textContent = hasCleared ? `全程约 ${transitDays} 天` : `已运输 ${transitDays} 天`;
    } else {
      statusEl.textContent = `已识别 ${coordNodes.length} 个节点`;
    }
  }

  // 视野适配
  if (fullPath.length > 0) map.fitBounds(fullPath, { padding: [50,50], maxZoom: 10 });

  // 定时更新包裹位置（每 30 秒）
  const updateTimer = setInterval(() => {
    if (!currentMap || !packageMarker) { clearInterval(updateTimer); return; }
    const pos = calcPackagePos(coordNodes, fullPath, routeType);
    packageMarker.setLatLng(pos);
  }, 30000);
}
