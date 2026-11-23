# 虾远 TMS / OMS 系统原型

基于 **2026-11-10 完整部署源码包** 拆分生成，保留原系统界面样式与交互逻辑。数据取自线上接口后做了**脱敏处理**（地址 / 电话 / 邮箱 / 柜号 / 提单号 / 订单号 / 箱号均为程序生成的模拟值），可直接公开演示。

> **在线预览**：https://rojerschen0803-commits.github.io/tms-prototype/nav.html  
> **仓库管理**：https://rojerschen0803-commits.github.io/tms-prototype/warehouse/index.html  
> **代码仓库**：https://github.com/rojerschen0803-commits/tms-prototype


---

## 一、怎么打开

**方式一：直接双击（推荐）**
```
双击 nav.html  →  原型导航页，点卡片进入任意模块
```
已验证 file:// 协议下可正常运行（含侧边导航、统计、列表数据）。

**方式二：本地服务（可选）**
```
双击 start-server.bat
浏览器访问 http://127.0.0.1:8888/nav.html
```

---

## 二、页面清单（21 个）

### 业务模块（7）
| 页面 | 路径 | 说明 |
|---|---|---|
| 货柜与订单 | `index.html` | 柜子总览、柜子详情、订单明细、状态统计、卡航车辆定位 |
| 库存管理 | `inventory/index.html` | 库存明细、分类统计、组柜出库、批量打单、编辑分箱 |
| 仓库管理 | `warehouse/index.html` | 只读查询：仓库包裹、移仓管理、移仓班次、仓库列表｜左侧二级菜单切换，列表列与筛选对齐智体原型，支持导出 CSV |
| 末端打单 | `ship123/index.html` | 订单列表、试算选品、非超大件筛选、渠道切换、面单 |
| 同行预报与集包 | `peer/staff.html` | 员工端批量预报、集包、地址回填 |
| 代理商管理 | `agents/index.html` | 代理商档案、前缀映射、图片与账户 |
| 管理员管理 | `admins/index.html` | TMS 员工账号与密码 |

### 工具（3）
| 页面 | 路径 | 说明 |
|---|---|---|
| 轨迹编辑 | `tracking-editor/index.html` | 模板库、订单绑定、轨迹预览、生成下月模板 |
| 偏远邮编 | `remote_postcodes/index.html` | 物流商邮编规则、前缀/精确/范围匹配 |
| 不可达邮编 | `unreachable_postcodes/index.html` | 物流商不派送区域 |

### 客户端与查询（4）
| 页面 | 路径 | 说明 |
|---|---|---|
| OMS 客户端 | `peer/index.html` | 客户下单、批量预报、订单查询、定位查看 |
| 客户轨迹查询 | `tracking/customer.html` | 按单号查轨迹与地图 |
| 森宇通轨迹 | `senyutong/tracker.html` | 森宇通渠道轨迹地图 |
| 轨迹查询列表 | `tracking/index.html` | 内部轨迹查询结果 |

### 销售门户（6）
| 页面 | 路径 | 说明 |
|---|---|---|
| 销售门户 | `search/portal.html` | 订单进度批量查询、库存、邮编查询 |
| 出库计划 | `search/plan.html` | 批次出库计划 |
| 待处理 | `search/pending.html` | 待确认 / 待补资料 |
| 回单补录 | `search/receipts_backfill.html` | 签收回单上传 |
| 门户登录 | `search/login.html` | 登录页 |
| 修改密码 | `search/change-password.html` | 密码修改 |

### 入口（1）
| 页面 | 路径 |
|---|---|
| TMS 登录页 | `login.html` |

---

## 三、演示数据覆盖情况

| 数据 | 数量 | 说明 |
|---|---|---|
| 柜子 | 40 | 取自 `/api/containers`，柜号已脱敏 |
| 柜子详情 | 5（含 32 条订单明细的完整柜） | 取自 `/api/containers/:id`，单号已脱敏 |
| 轨迹模板 | 68 | `/api/tracking/templates` 全量 |
| 轨迹绑定 | 80（原 2291 取前 80） | `/api/tracking/all-bindings` |
| 偏远邮编 | 2000 | `/api/remote-postcodes` 全量（邮编为公开信息） |
| 末端打单订单 | 20 | `/api/ship123/orders`，收件信息已脱敏 |
| 库存明细 | 160（原 1018 取前 160） | `/api/inventory/items`，单号已脱敏 |
| 统计口径 | 完整 | `/api/inventory/stats`、`/api/status-flow`、`/api/settings` |

---

## 四、实现方式

```
tms-prototype/
├── nav.html              ← 原型导航页（入口）
├── login.html            ← TMS 登录页
├── index.html            ← 货柜与订单
├── inventory/            ← 库存管理
├── ship123/              ← 末端打单
├── peer/                 ← 同行预报（staff.html）+ OMS 客户端（index.html）
├── agents/ admins/       ← 代理商 / 管理员
├── tracking-editor/      ← 轨迹编辑
├── remote_postcodes/ unreachable_postcodes/
├── tracking/ senyutong/  ← 客户轨迹 / 森宇通
├── search/               ← 销售门户 6 页
├── mock-data.js          ← 演示数据（已脱敏，0.85 MB）
├── mock-api.js           ← 接口拦截层
├── style.css / tms-shell.css / tms-shell.js / app.js  ← 原系统资源
└── start-server.bat      ← 可选：本地服务
```

**关键处理**
1. **路径改写**：原系统用绝对路径 `/static/xxx`、`/peer/xxx`，按页面目录深度改为相对路径，使 file:// 可直接打开。
2. **接口拦截**：`mock-api.js` 覆盖 `window.fetch`，所有 `/api/*` 请求返回本地快照，不发网络请求。
3. **侧边导航**：`tms-shell.js` 注入路径映射表，把 `/inventory` 这类路由改成 `inventory/index.html`，并按脚本自身位置推导根路径，适配任意目录深度。
4. **登录态**：`/api/me` 固定返回管理员，OMS 客户端 `/api/peer/session` 返回模拟客户会话，因此无需登录即可进入各页面。

---

## 五、已知限制

- **写操作不落库**：新增 / 编辑 / 删除 / 提交 / 打单等按钮返回模拟成功，界面有反馈但不改数据。
- **导出类按钮**：导出 Excel、面单下载、B 表导出为原型模拟，不生成文件。
- **OMS 客户端订单数据为空**：客户订单涉及隐私，未抓取；界面与筛选完整，列表为空。
- **销售门户库存数值为 0**：库存统计接口未纳入快照。
- **代理商 / 管理员列表为空**：账号数据涉及敏感信息，未抓取。
- **地图页需外网**：`tracking/customer.html`、`senyutong/tracker.html` 使用 Leaflet CDN，离线时地图底图不显示。
- **原系统显示瑕疵如实保留**：轨迹模板节点文本显示字面 `<br>`（原代码 `join("<br>")` 后被转义），属源码本身行为。

---

## 六、安全说明

- 本原型不连接任何线上服务，不携带任何凭据（无 token、无密钥）。
- 源码包中的 `seed/config.json` 为空白模板，未包含在原型中。
- **数据已脱敏**：收件人地址 / 电话 / 邮箱 / 柜号 / 提单号 / 订单号 / 箱号全部为程序生成的模拟值（同一原始值的映射结果固定），页面布局与交互不受影响。
- 仓库名称、线路名称、偏远邮编等仍为真实业务口径，属内部术语而非个人数据。
- 可安全用于公开演示与评审；如用于对外宣传，建议再确认一次页面内容。
