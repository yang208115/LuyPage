# LuyPage 个人工作台（Personal Workspace）产品需求文档（PRD）

* **版本**：v1.0（正式立项版）
* **更新日期**：2026-12-27
* **产品名称**：LuyPage（个人数字工作台 / Personal Workspace）
* **适用对象**：主人个人专属（严格单用户，多终端跨设备同步）
* **关联项目基线**：
  * `LuyPage`（当前仓库：视觉起始页、收藏夹、备忘录、天气、本地壁纸图库）
  * `LuyCA`（`~/project/luyca` v0.3：私有双根 PKI、SPIFFE 身份 mTLS、ACME+EAB、SSH CA）
  * `NekOps`（`~/project/nekops`：服务器监控、站点探测、资产续费台账、Agent 巡检与企微推送中枢）
  * `Metapi`（`~/project/metapi`：自托管 AI API 聚合网关与成本遥测）

---

## 1. 产品愿景与定位升级

### 1.1 核心定位
将 **LuyPage** 从单一的「视觉网站收藏夹」升级为 **个人数字桌面与自建服务工作台（Personal Workspace）**——作为主人所有自托管基础设施、开发工具链与日常效率组件的**统一入口、状态聚合中心、全局命令面板与轻量高频操作台**。

设计哲学参考 **Homepage + Homarr + Raycast** 的结合体，但拒绝“满屏后台折线图”和“粗糙 iframe 套壳”，保留现有毛玻璃壁纸桌面美学，深度原生对接主人自建的 `LuyCA`、`NekOps`、`Metapi` 等核心系统。

### 1.2 每日核心价值闭环
每天打开浏览器第一屏，3 秒内掌握全局状态并一键直达操作：
1. **基础设施健康度**：服务器有没有离线或高负载？（来自 `NekOps`）
2. **证书与身份安全**：哪些内网 TLS 证书、CA 或身份即将到期？随时一键签发 12h 临时 SSH 登录证书。（来自 `LuyCA`）
3. **资产与账单续费**：哪台 VPS、域名或 AI 订阅快到期了？本月固定支出多少？（复用 `NekOps` 资产台账）
4. **AI 与研发动态**：今日 API 消耗了多少美元？哪个上游渠道进冷却了？GitHub 有无待处理 PR / CI 失败？（来自 `Metapi`、`GitHub`）
5. **个人日常效率**：常用网站一键打开、今日待办勾选、随手记录 Markdown 备忘录。（`LuyPage` 内置能力）

### 1.3 已拍板关键决策基线

| 编号 | 决策项 | 确认结论 | 架构与产品约束 |
| :--- | :--- | :--- | :--- |
| 1 | 产品名称 | 保留 **LuyPage** | 重新定义为个人数字工作台 |
| 2 | 现有导航页体验 | **完整保留** | 现有收藏夹、拖拽网格、壁纸图库、天气、备忘录等直接转化为默认「🏠 日常」工作空间 |
| 3 | 多工作空间 | **支持** | 支持自由创建、重命名、排序、设默认空间；每个空间独立维护桌面（12 列）与移动（4 列）布局 |
| 4 | CA 管理接入 | 对接 **`LuyCA` (v0.3)** | 首页聚合证书/身份/ACME/SSH 状态，支持高频原生操作（遵循浏览器 WebCrypto 私钥零落盘与最小权限原则） |
| 5 | 运维平台接入 | 对接 **`NekOps`** | 原生展示节点/探测/资产续费数据 + 高频操作（节点巡检、告警确认），复杂配置保留原平台 |
| 6 | 部署与认证方式 | **迁移至自有 VPS + 原生 mTLS** | Node.js + Hono + SQLite (WAL) 单进程/容器部署，全面接入 `LuyCA` SPIFFE mTLS 与签名黑名单校验 |
| 7 | 自定义服务接入 | **允许** | 提供标准连接器框架，支持 L1 快捷入口与 L2 通用 HTTP/JSON 状态卡片 |
| 8 | 统一命令面板 | **增加 (`Ctrl/Cmd + K`)** | 全局检索工作空间、收藏、备忘录、待办、跨服务资源（节点/证书/仓库）与可执行动作 |
| 9 | 统一消息中心 | **增加** | 聚合各平台告警、临期提醒与研发动态；实时紧急推送继续走 `NekOps` 企业微信，不重复造推送轮子 |
| 10 | 多用户支持 | **不做** | 100% 面向主人单人定制，砍掉一切多租户/注册/RBAC 复杂度 |

---

## 2. 部署形态与安全信任架构（核心设计）

### 2.1 从 Cloudflare Workers 迁移至自有 VPS
现有 `LuyPage` 采用 `React 19 + Hono + Drizzle ORM (SQLite)`，与 `NekOps` 技术栈高度同构，无需推倒重写：
* **运行宿主**：部署于自有主力环境（如 `main-vps` 或经 `headscale-gz` 组网互通节点），采用 **Node.js 22 + `@hono/node-server` + 本地 SQLite (`WAL` 模式)**，单进程同时提供 `/api/*` 与前端静态产物托管。
* **网络与域名**：支持绑定内网绿锁域名（如 `page.int.lyuy.top`，通过 `LuyCA` 内置 ACME+EAB 自动续签 TLS 证书）或自有受控入口，天然打通 Headscale 私网（`100.64.0.0/10`）与家庭 PVE（`192.168.123.0/24`）内的 `LuyCA`（CT 102 `ca.int.lyuy.top`）。
* **本地调度与备份**：使用进程内 `croner` 执行外部数据源轮询、消息聚合与过期缓存清理；数据库每日通过 `VACUUM INTO` 生成一致性快照备份。

### 2.2 密码学与权限隔离红线（双通道架构）

> **安全铁律**：`LuyCA` 掌控整个内网与云端节点的根信任。**绝不允许在云端 VPS 的 `LuyPage` 服务端落盘存放 `LuyCA admin` 角色的私钥！** 一旦 VPS 失陷，不能导致家庭内网 PKI 被横向接管。

为此，工作台采用 **「浏览器 `admin/personal` mTLS 直登 + 服务端 `workload` 只读聚合 + 特权写操作浏览器直连」** 的双通道架构：

```mermaid
flowchart TB
    subgraph Browser["主人终端浏览器（Arch PC / 笔记本 / 手机）"]
        CERT["系统/浏览器客户端证书<br/>spiffe://luyca.internal/admin/id_xxx"]
        WC["浏览器 WebCrypto 引擎<br/>（签发证书时本地生成密钥对，私钥零上云）"]
    end

    subgraph LuyPageVPS["LuyPage Server（自有 VPS · Node.js + Hono + SQLite）"]
        GUARD["@luyca/sdk-ts RevocationGuard<br/>校验客户端 mTLS + 本地签名黑名单缓存"]
        BFF["聚合缓存与统一索引引擎<br/>持专属只读凭据：spiffe://luyca.internal/workload/id_luypage"]
        VAULT["AES-256-GCM 凭据库<br/>加密存储 Metapi / GitHub / CF Token"]
    end

    subgraph PrivateMesh["Headscale / 家庭 PVE 私网服务"]
        LUYCA["LuyCA v0.3 (ca.int.lyuy.top)<br/>TLS CA · Identity CA · ACME · SSH CA"]
        NEKOPS["NekOps Server (:5896)<br/>节点监控 · 站点探测 · 资产续费 · 企微管线"]
    end

    subgraph ExternalServices["其他自建与外部 API"]
        METAPI["Metapi (:4000)"]
        GH["GitHub / Cloudflare"]
    end

    CERT == "① 原生 mTLS 访问工作台" ==> GUARD
    BFF -. "② L2 只读聚合轮询 (workload 最小权限)" .-> LUYCA
    BFF -. "② L2 只读聚合轮询 (workload 最小权限)" .-> NEKOPS
    VAULT -. "② 服务端代理拉取 (隐藏 API Token)" .-> METAPI
    VAULT -. "② 服务端代理拉取" .-> GH
    CERT == "③ L3 特权写操作直连 (CORS 白名单 + WebCrypto)" ==> LUYCA
    CERT == "③ L3 节点巡检 / 终端直连" ==> NEKOPS
    LUYCA -. "Webhook + 60s 轮询同步 revocations.json" .-> GUARD
```

1. **工作台自身鉴权**：直接复用 `@luyca/sdk-ts` 的 `RevocationGuard`，仅放行未吊销的 `admin` / `personal` SPIFFE 身份证书；支持接收 `LuyCA` 黑名单推送 Webhook（`POST /api/luyca/revocations`）及 60 秒轮询落盘兜底，家庭 PVE 断电断网时云端工作台照常验签可用。
2. **L2 数据聚合通道（服务端 BFF）**：在 `LuyCA` 中为 `LuyPage` 签发独立 `workload` 身份，`LuyCA` 与 `NekOps` 针对该 `workload` ID 仅放行只读摘要查询接口（不可签发证书、不可吊销身份、不可开终端）；`Metapi`、`GitHub`、`Cloudflare` 的 API Token 由 `LUYPAGE_MASTER_KEY` 经 `AES-256-GCM` 加密落库，仅在服务端内存解密请求。
3. **L3 特权操作通道（浏览器直连 / 零私钥中转）**：当主人在工作台内执行「签发 `.p12` 证书」「自助签发 12h SSH 登录证书」「吊销设备身份」「触发 NekOps 节点巡检」时，前端直接携带浏览器自身的 `admin` mTLS 证书请求对应服务端点（配合严格 `Origin` 白名单与防 CSRF 头），确保审计日志记录真实操作人且核心权限不驻留 BFF。

---

## 3. 信息架构与导航体系

### 3.1 全局布局结构
保留沉浸式壁纸桌面风格，左侧为可折叠毛玻璃导航栏（移动端为抽屉导航 + 顶部状态栏），右侧为主视图画布：

```text
┌──────────────┬─────────────────────────────────────────────────────────┐
│ LuyPage      │ 晚上好，运阳                     [🔔 3] [⌘K 搜索] [编辑] │
│              │                                                         │
│ ▣ 工作空间   │  [🏠 日常]  [🖥️ 运维]  [💻 开发]  [🤖 AI]  [＋]         │
│   🏠 日常    │                                                         │
│   🖥️ 运维    │  ┌───────────────────────────────────────────────────┐  │
│   💻 开发    │  │ ⌕ 搜索网站、节点、证书、笔记，或输入 > 执行命令…  │  │
│   🤖 AI      │  └───────────────────────────────────────────────────┘  │
│              │                                                         │
│ ──────────── │  ┌──────────────┐  ┌─────────────────┐  ┌────────────┐  │
│ ▤ 内置应用   │  │ 22:50        │  │ 服务器集群      │  │ LuyCA 证书 │  │
│   收藏夹     │  │ 12月27日 周日│  │ 8/9 在线 · 1告警│  │ 14 有效    │  │
│   备忘录     │  │ 晴 18°C      │  │ main / tw / pve │  │ 1 即将到期 │  │
│   待办事项   │  └──────────────┘  └─────────────────┘  └────────────┘  │
│   消息中心(3)│                                                         │
│              │  ┌─────────────────────────┐  ┌──────────────────────┐  │
│ ──────────── │  │ 常用应用                │  │ 今日待办             │  │
│ ◈ 服务操作台 │  │ [GitHub] [CF] [PVE]     │  │ □ 续签 tw-vps 证书   │  │
│   CA 与身份  │  │ [LuyCA]  [NekOps] [l2y] │  │ □ 检查 Metapi 渠道   │  │
│   运维与资产 │  └─────────────────────────┘  └──────────────────────┘  │
│   AI 网关    │                                                         │
│   研发动态   │  ┌───────────────────┐  ┌────────────────────────────┐  │
│              │  │ Metapi 今日消耗   │  │ 置顶备忘录                 │  │
│ ──────────── │  │ $2.36 · 99.4% 成功│  │ # Headscale 路由排障记录…  │  │
│ ⚙ 连接与设置 │  └───────────────────┘  └────────────────────────────┘  │
└──────────────┴─────────────────────────────────────────────────────────┘
```

### 3.2 路由规划
在保留现有查询参数向后兼容（`/?view=library`、`/?view=trash`、`/?view=memos` 自动平滑重定向或映射）的基础上，引入清晰的前端路由结构：

| 路由路径 | 视图说明 |
| :--- | :--- |
| `/` 或 `/w/:workspaceSlug` | 工作空间网格桌面（默认打开设定的主工作空间，初始为 `daily` 日常空间） |
| `/bookmarks`（兼容 `/?view=library`） | 完整收藏夹管理（分组、标签、搜索筛选、批量操作、AI 整理、回收站 `/bookmarks/trash`） |
| `/memos`（兼容 `/?view=memos`） | Markdown 备忘录管理 |
| `/todos` | 待办事项管理（今日、近 7 天、收件箱、已完成） |
| `/inbox` | 统一消息中心（未读告警、临期提醒、已归档事件） |
| `/hub/ca` | **LuyCA 快捷操作台**（证书/身份列表、12h SSH 证书自助签发、WebCrypto 签发、Enroll Token、Trust Center） |
| `/hub/ops` | **NekOps 运维与资产台**（节点状态与 Inspect 抽屉、站点监控、VPS/域名/订阅续费台账） |
| `/hub/ai` | **Metapi 网关看板**（今日/近 7 日消耗、模型路由健康度、冷却渠道一键恢复/刷新余额） |
| `/hub/dev` | **GitHub 收件箱**（未读筛选、单条已读写回、可选的仓库 CI 监控） |
| `/hub/cloudflare` | **Cloudflare 云服务台**（域名、Workers 和 D1 用量、免费额度预警） |
| `/settings` | 全局设置（壁纸与磁贴外观、工作空间管理、服务连接器配置、导入导出与数据备份） |

---

## 4. 核心平台能力规格

### 4.1 多工作空间与组件中心（Multi-Workspace & Widget Center）

#### 4.1.1 工作空间机制
* **预置与自定义**：默认初始化 `🏠 日常`（完整继承当前首页布局），提供一键按模板新建 `🖥️ 运维`、`💻 开发`、`🤖 AI` 或空白工作空间。
* **独立双端排版**：每个工作空间独立保存 `desktop`（12 列）与 `mobile`（4 列）两套网格坐标，延续现有行高 `56px`、间距 `16px`、防重叠碰撞下移、20 步撤销、`operationId + baseRevision` 乐观并发保护。
* **空间切换体验**：顶部胶囊栏或快捷键 `Alt + 1..9` 毫秒级切换；不同工作空间可共用全局壁纸，也可单独指定专属壁纸。

#### 4.1.2 动态组件注册与多实例模型
打破当前硬编码正则（`search|clock|...`），升级为 **`widgetType` + `instanceId` + `configJson`** 三元组模型：
* **单实例或自由复用的组件**：允许同一组件在同一工作空间添加多次并绑定不同参数——例如在「🖥️ 运维」空间同时摆放 3 张 `nekops.node-card` 分别绑定 `main-vps`、`tw-vps` 和 `home-vm101`，或摆放多个不同分组的 `bookmarks.folder`。
* **组件分类目录（添加组件抽屉）**：

| 分类 | 组件标识 (`widgetType`) | 支持多实例 | 最小尺寸 (桌面/移动) | 核心展示与交互 |
| :--- | :--- | :---: | :---: | :--- |
| **基础生活** | `core.search` | 否 | `6×1` / `4×1` | 多搜索引擎切换 + 站内快捷跳转 |
| | `core.clock` | 否 | `4×3` / `4×3` | 本地时间、日期、星期、问候语 |
| | `core.weather` | 是 | `3×3` / `2×3` | Open-Meteo 实时天气、体感、高低温 |
| | `core.calendar` | 否 | `4×3` / `2×3` | 月历视图，联动标记当日待办与资产到期日 |
| **个人效率** | `bookmarks.favorites` | 否 | `4×4` / `4×4` | 现有常用网站网格（保留独立图标缩放与空位保留） |
| | `bookmarks.folder` | 是 | `3×3` / `2×3` | 指定收藏分组预览卡（点击弹窗展开） |
| | `efficiency.memo` | 是 | `4×3` / `4×3` | 置顶备忘录列表或锁定展示单篇 Markdown 笔记 |
| | `efficiency.todos` | 是 | `4×3` / `4×3` | 今日待办与逾期任务，支持卡片内直接勾选完成与回车速记 |
| **基础设施** | `luyca.overview` | 否 | `4×3` / `4×3` | 中间 CA 寿命、有效证书/身份数、临期预警、一键签发 12h SSH 证书按钮 |
| | `nekops.overview` | 否 | `4×3` / `4×3` | 在线/离线节点数、站点探测异常数、活跃告警摘要 |
| | `nekops.node` | **是** | `4×3` / `4×3` | 指定单节点 CPU/内存/磁盘进度条、实时上下行速率、Uptime |
| | `nekops.renewals` | 否 | `4×3` / `4×3` | 本月固定支出汇总 + 30 天内即将续费的 VPS/域名/订阅倒计时 |
| | `cloudflare.overview` | 是 | `4×3` / `4×3` | 指定域名或全局 24h 请求量、带宽、缓存命中率、Workers 异常率 |
| **研发与 AI** | `metapi.usage` | 否 | `4×3` / `4×3` | 今日消费金额、请求数、成功率、近 7 日消费柱状微图、异常冷却渠道数 |
| | `github.activity` | 是 | `4×4` / `4×4` | 待我 Review 的 PR、分配的 Issue、最近仓库 Actions CI 红绿状态 |
| **自定义扩展** | `custom.shortcut-group` | **是** | `3×3` / `2×3` | 自定义自建服务快捷入口组（支持内网/公网 URL 自动或手动切换 + 状态灯） |
| | `custom.http-metric` | **是** | `3×3` / `2×3` | 通用 JSON API 数据卡片（自定义 URL、JSON 路径映射数值/状态徽章/列表） |

---

### 4.2 统一搜索与命令面板（`Ctrl/Cmd + K`）

全局任意位置按下 `Ctrl + K`（macOS 为 `Cmd + K`）或点击顶部搜索栏右侧命令按钮唤起模态命令面板：

1. **检索数据源（毫秒级混合检索）**：
   * **本地实时索引**：工作空间、功能页面、全部收藏夹（标题、URL、备注、分组、标签，复用现有 `unicode-case-folding`）、备忘录标题与正文摘要、未完成待办事项。
   * **服务端跨平台资源缓存索引**（由后台定时同步至 SQLite `resource_index` 表）：
     * `LuyCA`：证书名称 / Common Name / SAN 域名 / SPIFFE 身份名称及剩余天数。
     * `NekOps`：服务器节点名（`main-vps`、`tw-vps` 等）、站点监控名、续费资产名。
     * `Metapi`：已配置模型名、上游渠道名。
     * `GitHub`：常用自建仓库与活跃 PR 标题。
   * **可执行命令（Actions）**：
     * `签发 12 小时 SSH 临时登录证书`
     * `签发内网 TLS / 客户端证书`
     * `新建待办事项` / `新建 Markdown 备忘录` / `添加网站收藏`
     * `切换工作空间 -> 日常 / 运维 / 开发 / AI`
     * `切换深色 / 浅色主题`
     * `立即刷新全部集成服务状态`
2. **前缀快捷过滤**：
   * `>`：仅显示可执行动作（Action）
   * `@`：仅搜索已接入基础设施资源（节点、证书、资产、渠道）
   * `#`：按标签筛选收藏夹
   * `m:`：仅搜索备忘录
   * `t:`：仅搜索或快速创建待办（输入 `t: 周五续费域名` 回车直接入库）
3. **键盘体验**：`↑/↓` 选择，`Enter` 执行默认动作，`Ctrl/Cmd + Enter` 新标签页打开原平台深链，`Esc` 关闭。

---

### 4.3 统一消息中心（Unified Inbox）

将分散在各平台的待关注异常与临期事件汇总到工作台右上角铃铛与 `/inbox` 视图：

1. **事件采集源与分级规则**：

| 来源 | 事件类型 | 默认级别 | 自动恢复归档 |
| :--- | :--- | :---: | :---: |
| **NekOps** | 服务器节点心跳超时离线 | 🔴 `critical` | 节点恢复在线后自动转为 🟢 `resolved` |
| **NekOps** | 节点 CPU / 内存 / 磁盘持续超阈值、站点探测 HTTP 失败 | 🟠 `warning` | 指标回落/探测恢复后自动 `resolved` |
| **NekOps** | 域名 / VPS / 订阅到期倒计时（≤3 天 `critical`，≤15 天 `warning`） | 🟠/🔴 | 续费更新到期日后自动消除 |
| **LuyCA** | 叶证书或节点身份剩余有效期 <7 天、中间 CA <90 天 | 🟠 `warning` | 完成续签或吊销后自动消除 |
| **LuyCA** | 身份被执行级联注销、黑名单版本更新 | 🔵 `info` | 手动已读/归档 |
| **Metapi** | 上游渠道连续报错进入冷却、账户余额低于阈值 | 🟠 `warning` | 渠道恢复健康后自动消除 |
| **GitHub** | 默认分支 Actions CI 失败、收到新的 PR Review 请求 | 🔵/🟠 | CI 变绿或 PR 合并后更新 |
| **待办事项** | 待办任务今日到期或已逾期 | 🔵/🟠 | 勾选完成后自动归档 |

2. **去重与联动原则**：
   * 每条外部事件携带唯一 `dedup_key`（如 `nekops:node_offline:tw-vps`、`luyca:cert_expiring:0x1a2b`），同一持续故障只更新状态与最新发生时间，绝不刷屏生成几十条重复通知。
   * **与企业微信边界清晰**：夜间或离屏时的实时紧急推送仍由 `NekOps` 既有企微推送管线（含免打扰与冷却机制）唯一承担；`LuyPage` 消息中心不重复调用企微发推送，专注提供桌面端全局状态总览、批量已读、归档与一键跳入处置页面。

---

### 4.4 内置效率闭环补齐：轻量待办事项（Todos）

现有代码库已具备 **收藏夹** 与 **Markdown 备忘录（`memos`）**，本次补齐轻量 **待办事项（`todos`）**，形成个人效率铁三角：
* **极简模型**：标题、备注（可选）、优先级（`normal` / `high`）、截止日期（`dueDate`，可选）、完成状态（`completedAt`）、置顶标记与手动排序位置。
* **不做重型项目管理**：不引入看板泳道、甘特图、子任务无限嵌套或工时统计；专注“今天要做什么、哪天前必须处理完”。
* **日历与消息联动**：带截止日期的待办自动在首页 `日历` 组件对应日期打点，逾期未完成自动在统一消息中心生成提醒。

---

## 5. 各服务分级接入详细设计

遵循 **L1 快捷入口 / L2 数据聚合 / L3 原生高频操作** 三级分层，拒绝把子项目合并成巨石系统：

### 5.1 LuyCA（L2 + L3 深度接入）
* **已有接口对接清单**：
  * 公开与免登：`GET /api/v1/public/trust`、`GET /api/v1/public/revocations`、`GET /api/v1/public/ssh/known-hosts`
  * 自助签发：`POST /api/v1/ssh/sign-user`（`admin` / `personal` mTLS 直连，签发 12h 临时 SSH 证书）
  * 管理与统计：`GET /api/v1/admin/overview`、`GET /api/v1/admin/cas`、`GET /api/v1/admin/identities`、`GET /api/v1/admin/certificates`、`GET /api/v1/admin/acme/overview`（建议在 `LuyCA` 侧新增一个约 30 行代码的 `requireAdminOrReadonlyWorkload` 守卫供 `LuyPage` `workload` 证书只读拉取摘要；写接口 `issue` / `revoke` / `enroll-token` 保持严格 `requireAdmin` 由浏览器直连）
* **工作台 `/hub/ca` 核心操作体验**：
  1. **一键签发 12h SSH 登录凭据**：浏览器生成临时 Ed25519 密钥对并调用 `sign-user`，直接提供下载或一键复制写入 `~/.ssh/` 的单行终端命令。
  2. **绿锁 TLS / SPIFFE 身份签发**：前端复用 WebCrypto 生成密钥对与 CSR，前端实时预检 `LuyCA` `Name Constraints`（`int.lyuy.top`、`gz.internal`、`192.168.123.0/24`、`100.64.0.0/10`），内存打包 `.p12` / `.pem` 下载。
  3. **节点接入与应急吊销**：创建身份并生成 `luyca enroll --server ... --token ...` 一键复制命令；发现异常设备时一键触发级联注销。

### 5.2 NekOps（L2 + L3 深度接入，兼财务续费数据源）
* **已有模块对接清单**：
  * `overview` & `nodes`：节点在线状态、CPU/内存/磁盘/网速快照与离线阈值。
  * `monitors`：HTTP/HTTPS 站点可用性、响应延迟、端点 TLS 证书剩余天数。
  * `assets`（及规划中的 `ai_subscriptions`）：**作为全工作台唯一的「财务与续费台账」事实来源**（记录 VPS、域名、对象存储、包月 AI 订阅的费用、币种、周期与到期日），避免在 `LuyPage` 与 `NekOps` 维护两份账单。
  * `ops`：支持从工作台节点详情抽屉一键调用 `POST /api/v1/ops/nodes/:id/inspect` 拉取实时诊断快照，并提供“打开 Web 终端”直达 `NekOps` 终端视图。

### 5.3 Metapi（L2 + 轻量 L3 接入）
* **接入方式**：服务端通过加密保存的 `AUTH_TOKEN` 访问 `Metapi` 管理 API（内网或本机 `http://127.0.0.1:4000`）。
* **首页与 `/hub/ai` 能力**：
  * 展示今日/本月累计消耗（USD）、总请求量、平均 TTFT、成功率及按模型（Claude / Gemini / OpenAI）消耗分布。
  * 展示上游账号/渠道状态列表（正常 / 冷却中 / 余额告警），支持在工作台**一键触发余额与模型刷新**或**手动解除异常渠道冷却**；复杂的路由规则编排与凭证编辑一键跳转 `Metapi` 原生后台。

### 5.4 GitHub 与 Cloudflare（标准 L2 聚合接入）
* **GitHub**（Fine-grained PAT 只读权限）：聚合待处理 PR、提及我的 Issue、选定核心仓库（`LuyPage`、`luyca`、`nekops`、`metapi`、`l2y` 等）最新 Actions 构建状态，点击直达对应页面。
* **Cloudflare**（最小权限只读 API Token：Analytics Read + Workers Read + Zone Read）：聚合名下核心域名的 24h 流量、请求数、拦截威胁数与 Workers 错误率，附带 DNS / Zero Trust / Workers 控制台直达深链。

### 5.5 自定义服务与自建生态（L1 / L2 通用连接器）
面向 `l2y`、纸鸢、`NekroNXT`、`PVE (pve.int.lyuy.top:8006)`、`iStoreOS`、`AdGuardHome`、`Headplane` 等自建服务：
* **L1 智能快捷入口**：支持配置「内网直连地址（Headscale / LAN）」与「公网备用地址」，可选开启服务端/浏览器连通性探活圆点（绿/红/灰）。
* **L2 通用 HTTP JSON 组件**：通过可视化配置定义 `GET` 接口 URL、请求头、刷新周期（30s ~ 1h）以及最多 4 项指标字段提取路径（如 `$.onlineCount`、`$.version`、`$.status`），零代码接入未来新写的任何小服务。

---

## 6. 数据模型与现有代码改造清单

### 6.1 SQLite (Drizzle) 新增与演进表设计
保留现有 `users`、`auth_identities`、`workspace_state`、`groups`、`tags`、`bookmarks`、`bookmark_tags`、`mutation_receipts`、`ai_settings`、`memos` 全部表结构向后兼容，新增以下核心表：

1. **`workspaces`（多工作空间表）**：
   * `id` (PK), `owner_id`, `slug`, `name`, `icon`, `position`, `is_default` (boolean), `wallpaper_override` (nullable), `desktop_layout_json`, `mobile_layout_json`, `created_at`, `updated_at`, `version`
   * *迁移策略*：升级迁移脚本自动读取原 `workspace_state.homepage_layout`，无损转化为首个默认工作空间 `🏠 日常`（`is_default = 1`）。
2. **`todos`（待办事项表）**：
   * `id` (PK), `owner_id`, `title`, `note`, `priority` (`normal` | `high`), `due_date` (nullable `YYYY-MM-DD`), `pinned` (boolean), `position`, `completed_at` (nullable), `created_at`, `updated_at`, `version`
3. **`service_connections`（外部服务连接配置表）**：
   * `id` (PK), `owner_id`, `provider` (`luyca` | `nekops` | `metapi` | `github` | `cloudflare` | `custom_http`), `name`, `base_url`, `browser_url` (前端跳转/直连地址), `auth_mode` (`mtls_workload` | `bearer` | `header` | `none`), `encrypted_credentials` (`AES-256-GCM` 密文), `config_json`, `enabled` (boolean), `poll_interval_sec`, `last_sync_at`, `last_status`, `last_error`
4. **`service_snapshots`（组件聚合缓存表）**：
   * `connection_id` (PK/FK), `metric_key` (PK), `payload_json`, `fetched_at`, `expires_at`
   * *作用*：首页打开时直接从本地 SQLite 毫秒级返回上次快照，绝不因为上游某个 API 慢而阻塞工作台首屏渲染；过期时后台异步刷新。
5. **`inbox_items`（统一消息中心表）**：
   * `id` (PK), `owner_id`, `source` (`luyca` | `nekops` | `metapi` | `github` | `todos` | `system`), `dedup_key` (Unique), `severity` (`critical` | `warning` | `info` | `resolved`), `title`, `summary`, `target_url`, `read_at` (nullable), `archived_at` (nullable), `first_seen_at`, `last_seen_at`
6. **`resource_index`（命令面板跨服务检索索引表）**：
   * `id` (PK), `source`, `resource_type` (`node` | `cert` | `identity` | `asset` | `model` | `repo` | `pr`), `title`, `subtitle`, `search_key` (case-folded), `target_url`, `metadata_json`, `updated_at`

### 6.2 现有代码关键改造位置映射

| 优先级 | 现有文件 | 现状瓶颈 | 目标改造方案 |
| :---: | :--- | :--- | :--- |
| **P0** | 工作区未提交改动（`memos.ts`、`ai.ts` 等） | 当前 Git 工作树存在大量未提交变更 | **Phase 0 先行收尾**：跑通现有单测与类型检查，规范提交备忘录与 AI 整理版本，建立干净基线 |
| **P0** | `packages/contracts/src/homepage-layout.ts` | 组件 ID 写死在固定正则，不支持同类型多实例与 `config` | 升级为 V2 布局契约：`{ instanceId, widgetType, x, y, w, h, config? }`，提供 V1 → V2 自动转换器 |
| **P0** | `apps/web/src/HomePage.tsx` | 组件在 `Map` 中逐一手动 `if` 挂载 | 抽离 `WidgetRegistry` 注册中心，按 `widgetType` 动态声明标题、图标、默认/最小尺寸、配置表单与渲染组件 |
| **P0** | `apps/api/src/auth.ts` & Node 宿主入口 | 强绑定 Cloudflare Access JWT 与 D1 Binding | 抽象 `AuthProvider`（支持 `@luyca/sdk-ts` SPIFFE mTLS 校验 + 本地开发模拟身份）与 SQLite 数据库适配层 |
| **P1** | `apps/web/src/NavigationState.ts` & `App.tsx` | 仅靠 `?view=` 枚举在单个大组件内切换 4 个页面 | 拆分为模块化路由视图（工作空间画布、内置应用、服务操作台、全局设置），兼容旧 `?view=` URL |
| **P1** | `apps/api/src/app.ts` | 仅挂载书签、天气、图标、备忘录路由 | 新增 `/api/workspaces`、`/api/todos`、`/api/connections`、`/api/inbox`、`/api/search` 及 `croner` 后台轮询器 |

---

## 7. 非功能性需求（性能、韧性与安全）

1. **首屏零阻塞（Stale-While-Revalidate）**：
   * 打开工作台首页时，`GET /api/workspaces/:slug/bootstrap` 仅读取本地 SQLite（空间布局 + 常用收藏 + `service_snapshots` 本地缓存 + 未读消息数），服务端响应目标 **< 30ms**。
   * 即使家庭 PVE 断网、`GitHub` 超时或 `Metapi` 重启，首页也绝不白屏或转圈卡死，仅在对应小组件角标温和提示“缓存于 X 分钟前 · 上游暂不可达”。
2. **绝不泄露敏感凭据**：
   * 所有第三方 Token 使用 `LUYPAGE_MASTER_KEY`（32 字节密钥，`AES-256-GCM` 随机 IV）加密落库；查询连接配置接口仅返回脱敏掩码（如 `ghp_****9a2f`），永不回传明文。
   * 前端 CSP 严格限制 `script-src 'self'`，仅向显式配置了连接器的 `LuyCA` / `NekOps` 源开放 `connect-src`。
3. **平滑迁移与数据可携带**：
   * 完整保留现有书签 HTML / LuyPage JSON 导入导出；新增「全量工作台配置导出」与服务端 SQLite 一致性单文件备份。
4. **键盘与无障碍友好**：
   * 命令面板（`Ctrl/Cmd + K`）、工作空间快速切换（`Alt + 1..9`）、网格键盘移动缩放、右键上下文菜单保持全键盘可操作。

---

## 8. 分阶段实施路线图（Roadmap）

建议分 4 个阶段推进，每个阶段均可独立交付上线、平滑可用：

### Phase 0：现有基线收尾（约 0.5 天）
* 验证并提交当前工作区已完成的 `memos`（备忘录）、`ai`（书签智能整理）与外观改动，确保 `pnpm check` 全绿，锁定升级前安全基线。

### Phase 1：工作台底座、VPS mTLS 宿主与效率闭环（MVP 底座）
* **后端宿主升级**：新增 Node.js 22 + 本地 SQLite (WAL) 生产运行入口，接入 `@luyca/sdk-ts` SPIFFE mTLS 鉴权与 `revocations.json` 签名黑名单守卫，编写 Dockerfile / systemd 部署脚本。
* **多工作空间与 Widget Registry**：完成 V2 布局契约、多工作空间增删改排、组件注册中心与“添加组件”抽屉；将现有首页无损迁移为默认「🏠 日常」空间。
* **内置能力补齐**：上线轻量 **待办事项（`todos`）** 组件与管理页，上线 **全局命令面板（`Ctrl/Cmd + K`）** 首版（覆盖空间、页面、收藏、备忘录、待办与快捷动作）。

### Phase 2：核心自建基础设施接入（`LuyCA` + `NekOps` + 统一消息中心）
* **服务连接器与轮询缓存引擎**：实现 `service_connections` 加密存储、`croner` 定时拉取与 `service_snapshots` 本地快照缓存。
* **`LuyCA` 深度接入**：在 `LuyCA` 补充 `workload` 只读摘要权限；在 `LuyPage` 上线 `CA 证书概览` 组件与 `/hub/ca` 操作台（12h SSH 证书一键签发、WebCrypto 零落盘签发、Enroll Token 生成、Trust Center）。
* **`NekOps` 深度接入**：上线 `服务器集群概览`、`单节点监控卡（多实例）`、`资产与续费提醒` 组件（复用 `NekOps` `assets` 台账）与 `/hub/ops` 视图（含一键 `Agent Inspect`）。
* **统一消息中心**：上线右上角未读角标与 `/inbox` 告警/临期聚合流。

### Phase 3：AI 网关、研发工具链与通用自定义扩展
* **`Metapi` 接入**：上线 `API 今日消耗` 组件与 `/hub/ai` 看板（模型/渠道状态、一键刷新余额与解除冷却）。
* **研发与云平台接入**：上线 `GitHub 动态`、`Cloudflare 概览` 组件与 `/hub/dev` 视图。
* **自定义扩展开放**：上线 `L1 内外网智能快捷入口组` 与 `L2 通用 HTTP/JSON 状态卡片`，方便主人随时把 `l2y`、`NekroNXT`、`PVE`、`iStoreOS` 等服务自由摆上桌面；将跨平台资源全量汇入 `Ctrl/Cmd + K` 搜索索引。
