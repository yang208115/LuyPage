# LuyPage

个人私有的视觉网站收藏夹。需求与架构基线见 [PRD](docs/PRD.md) 和 [ARCHITECTURE](docs/ARCHITECTURE.md)。起始主页已于 2026-10-16 部署到 [LuyPage](https://luypage.lyuy.workers.dev)，尚未完成全部 P0 验收。

线上使用 Cloudflare Access 邮件验证码登录，仅允许已批准的本人邮箱，会话有效期 24 小时。部署详情、资源与验证边界见 [发布记录](docs/DEPLOYMENT.md)。

## 本地运行

需要 Node.js ≥ 22.12、pnpm 11。

```sh
pnpm install
pnpm cf:types
pnpm dev
```

打开 http://127.0.0.1:5173。启动命令会先应用本地 D1 迁移，随后启动 Vite 与 Wrangler。页面使用固定的本地开发身份，数据持久保存在 `.wrangler/state`，重启不会清空。不要把此目录提交到仓库。测试使用独立的内存/临时 D1，不会清理开发数据。

本地默认只监听回环地址。`wrangler.local.jsonc` 和 `local.ts` 仅用于本地开发；生产入口不导入本地模拟认证。开发时不要改为绑定公网。

## 用浏览器书签收藏当前网页

### 一键收藏

1. 在要使用书签的浏览器中打开 [LuyPage 设置](https://8.138.213.8:5890/settings)，用日常的 mTLS 客户端证书登录。当前 VPS 通过 IP 和端口直连，浏览器需信任服务器证书的签发机构 NekOps Private Root CA。进入「外观与收藏 → 浏览器快速收藏」，点击「配对并复制书签脚本」。
2. 在浏览器书签栏新建「收藏到 LuyPage」，将复制的整行 `javascript:` 代码粘贴到**网址**栏并保存。脚本采用当前登录域名，本地开发时可在 `http://127.0.0.1:5173/settings` 生成。
3. 在 HTTP 或 HTTPS 网页点击书签。新窗口自动保存当前网址和标题，成功或重复时提示 3 秒后关闭。若网址已在回收站，可前往恢复。请求失败时保留页面，点击「重试」会复用原操作编号。

如果已经拿到单独生成的私人脚本，可以直接建立书签。首次使用时核对配对码末 8 位与脚本中 `pair` 的末 8 位，点击「配对并收藏」。请勿在其它网页主动弹出的窗口中配对。配对只在当前浏览器、LuyPage 站点及登录身份下有效。在同一设置页可「解除配对」，再生成新脚本。

**隐私提醒**　保存的网址包含查询参数和锚点。不要收藏含口令、登录回调或临时授权信息的页面。书签在来源网页的脚本环境中运行，恶意网页可能截获配对码。请勿分享私人脚本，怀疑泄露时解除配对。配对码本身不能登录、读取收藏或直接调用 API。

### 手动确认版

如果想在保存前修改网址、分组或标签，也可以直接将下面这行用作书签。它不会启用自动写入。

```js
javascript:void(/^https?:$/.test(location.protocol)?window.open('https://8.138.213.8:5890/bookmarks/add#'+new URLSearchParams({url:location.href,title:document.title}),'_blank','noopener,noreferrer'):alert('仅支持 HTTP 或 HTTPS 网页'))
```

### 兼容性与接口

书签把草稿放在 `/bookmarks/add` 的 URL 片段中，LuyPage 启动时立即清除片段。仅当来源窗口和网页网址的源匹配、且通过定向 `postMessage` 收到本机已配对的随机码时，才自动提交。单独访问链接无法触发保存。配对码不进入网址或 API。窗口隔离或通信超时时需手动保存。浏览器内部页、禁止执行书签脚本的 CSP 或弹窗拦截可能阻止启动，此时请在收藏管理页手动添加。

VPS 仅对 `GET /bookmarks/add` 和对应的 HEAD 请求设置 `Cross-Origin-Opener-Policy: unsafe-none`，以便接收来源窗口消息，页面启动时会断开 `window.opener`。若反向代理覆盖该响应头或来源页要求严格窗口隔离，书签会退回手动确认。请保持其他页面的窗口隔离、CSP 和 API 来源限制。

LuyPage 同源调用 `POST /api/bookmarks/quick-add`，沿用 mTLS 或 Access 身份、Origin 校验和 JSON 写入限制。请求示例为 `{"url":"https://example.org/","title":"示例"}`。标题留空时使用域名，书签自动截取前 200 个 Unicode 码点。也可传入普通创建接口的其他字段。重试应复用同一 `operationId`（UUID），省略则每次生成新 ID。创建成功返回 201，重复或已在回收站返回 409，输入无效返回 422。无需数据库迁移。

本地验证可运行 `pnpm check`、`pnpm build:node` 和 `pnpm test:e2e tests/e2e/bookmarklet.spec.ts`。

## 工程边界

| 路径 | 职责 |
| --- | --- |
| `apps/web` | React + TanStack Query + dnd-kit；表单和布局草稿在内存中 |
| `apps/api` | Hono API、Access JWT 认证、同源校验 |
| `apps/jobs` | 后台任务与 outbox 框架 |
| `apps/icon-fetcher` | 隔离的图标 Worker；网络能力默认关闭 |
| `packages/contracts` | 公共类型、Zod 校验、Unicode 与 URL 规则 |
| `packages/domain` | 不依赖数据库的布局规则 |
| `packages/persistence` | D1 SQL 迁移、Drizzle 模型、原子写入 |
| `packages/storage` | R2 对象与任务基础规则 |

前端只能依赖公共契约，不读取数据库模型或 Worker bindings。数据由 D1 作为事实来源，未使用浏览器持久化收藏副本。

## 验证

```sh
pnpm typecheck
pnpm test
pnpm test:integration
pnpm test:background
pnpm build
pnpm build:worker
pnpm exec playwright install chromium
pnpm test:e2e
```

`build:worker` 仅构建打包检查，不会部署。后台 Worker 配置与能力边界见 [BACKGROUND](docs/BACKGROUND.md)。实施进度与验证证据见 [IMPLEMENTATION](docs/IMPLEMENTATION.md)。

## 生产部署

`wrangler.jsonc` 已绑定专用生产 D1 和 `luypage.lyuy.workers.dev`，并配置 Access issuer、audience 与同域 `APP_ORIGIN`。Access 允许名单记录于 `docs/access-deployment.json`；预览 URL 保持关闭。生产入口在认证配置缺失时拒绝请求，不会降级为本地账号。

后续发布需登录对应 Cloudflare 账号，审阅新增迁移并完成检查，再显式执行远程命令：

```sh
pnpm run db:migrate:remote
pnpm run deploy
```

日常 `pnpm dev` 和 `pnpm db:migrate` 仍只操作本地数据。发布命令不会创建或修改 Access 策略；新增域名须先配置相应保护。

设置中已支持 HTML / JSON 收藏迁移（单次 5000 条、10 MiB）与自动网站图标。迁移只新增有效收藏，同名分组/标签合并，重复网址（含回收站）跳过；JSON 保留分组、标签、备注、置顶、图标选择和时间，不包含回收站或页面布局。HTML 支持浏览器书签文件，嵌套目录按路径合并为分组（最多 40 字）。导入先预览，确认后原子提交；失败可重试。自动图标默认关闭，开启后服务端只向 Google 图标服务发送域名，失败回退到默认图标。详见 [功能说明](docs/TRANSFERS.md)。512 MiB 后台任务管线、真实跨设备、手机实机及备份恢复仍需完成对应验收；未实现的后台子资源继续返回明确 503。数据库独立备份必须覆盖回收站和任务，用户 JSON 导出不能替代数据库备份。

D1 关键写入依据 [官方 batch 事务语义](https://developers.cloudflare.com/d1/worker-api/d1-database/)实现；Workers 测试依据 [官方 Vitest 插件文档](https://developers.cloudflare.com/workers/testing/vitest-integration/write-your-first-test/)。

数据库迁移开发约定见 [实施记录](docs/IMPLEMENTATION.md#迁移开发)：`db:generate` 输出仅作差异审阅，正式应用目录是 `packages/persistence/migrations`。

## 云服务与通知

### 查看订阅剩余流量

项目提供 `pnpm subscription:traffic` 命令，从 `main-vps` 上的 `sub-store` 容器读取每个订阅的剩余流量：

```sh
pnpm subscription:traffic
```

需要本机 SSH 配置中存在 `main-vps` 主机别名，并且远端安装 `docker`、`curl`、`jq` 和 `awk`。需要使用其他主机或容器名时，可设置 `LUYPAGE_SUBSCRIPTION_SSH_TARGET` 和 `LUYPAGE_SUB_STORE_CONTAINER`。接口根地址可通过 `LUYPAGE_SUB_STORE_API` 覆盖。

从工作台的「基础设施与研发」进入以下页面。在「系统设置 → 服务连接器」配置令牌，并在服务台手动同步或等待 VPS 的定时同步。

- 在「AI 网关台」顶部切换 Metapi 和 Sub2API（`/hub/ai?gateway=sub2api`）。Sub2API 连接器填写站点根地址与管理员 API Key，建议仅授予 `dashboard.read`，需要账号明细时再授予对应账号的 `accounts.read`。今日用量按上游站点统计，账号明细最多读取 5 页，每页 100 条。全站统计不受列表上限影响。Workers 部署需将站点主机加入 `LUYPAGE_ALLOWED_CONNECTOR_HOSTS`。
- `/hub/cloudflare` 汇总全部域名近 24 小时的 HTTP 流量和威胁数。域名需要 Zone Read、Zone Analytics Read。账户默认从域名识别，最多同步 4 个，也可填一个账户 ID。Workers、D1 用量需要为目标账户授予 Account Analytics Read。可选的 D1 Read 用于读取库名，缺失时显示数据库 ID。
- Workers 请求、错误、CPU 和 D1 读写行数从 UTC 当日零点开始按小时统计。D1 存储取每个库最近 24 小时内最新的小时峰值。额度采用免费方案估算，达到 80% 和 95% 分别提醒和升级，付费账户可关闭提醒。分析数据可能有延迟或采样，实际结算请以 Cloudflare 为准。
- `/hub/dev` 同步 GitHub 未读通知，最多 500 条。使用具有 `notifications` 权限的经典 PAT。单条标为已读会写回 GitHub，在 mTLS 模式下仅 admin 能执行。统一消息中心的「全部已读」只作用于本地告警。默认关闭额外 CI 监控，开启后监控最多 8 个指定仓库的默认分支，未指定时读取最近推送的 6 个。旧版显式仓库配置可在设置中重新保存以切换到通知模式。

## 起始主页

- `/` 是默认浏览器主页，使用湖泊群山壁纸。左上角「工作台」打开日常工作台，底栏可查看分组、待办、备忘录、日历和添加收藏。
- `/dashboard` 是日常工作台。通过顶栏或导航菜单中的 LuyPage 图标返回浏览器主页。两页共享收藏、搜索方式和天气，常用收藏每页 10 项。
- 旧版自定义桌面已从主页和日常工作台的导航、快捷键和命令面板中隐藏。已保存的布局和历史直链 `/workspace`、`/w/<slug>` 仍保留。下方拖放、组件和独立尺寸设置仅适用于旧版桌面。
- `/bookmarks` 进入收藏管理，`/bookmarks/trash` 进入回收站，原有带搜索、分组、标签等筛选参数的链接仍会打开管理结果。

在要更换背景的页面打开「主页设置 → 壁纸与图库」，选择内置壁纸或点击「导入背景图片」，预览后点击「保存主页设置」。浏览器主页的全屏背景和工作台的横幅分别选图。同一浏览器内，同一账号的两页共用本地图库，已导入的图片可直接点选。删除另一页正在使用的图片前，请先到该页更换背景。

主页提供搜索引擎切换、常用收藏、分组文件夹、时钟和日历。主页设置可预览三张内置壁纸、选择默认搜索方式并显示／隐藏时钟和日历，保存后随账号同步；时间使用设备本地时区。编辑主页布局时，单个常用网站可拖到任意网格空位，原位置留空；拖到已有网站上会交换位置。支持方向键移动、Esc 取消、撤销和自动保存，刷新后保留空位；电脑和手机分别保存，窗口宽度变化时按网格顺序换行。收藏管理中的排序、分组和批量操作独立保留。

主页网站磁贴和管理页收藏卡片支持右键打开、编辑、设为／取消常用、复制链接及移入回收站；回收站卡片提供恢复和永久删除，并沿用操作确认。文件夹右键可打开、添加收藏到该分组、管理分组和编辑主页布局；主页空白处提供添加收藏、布局、收藏管理、设置及刷新。菜单支持方向键、Home／End、Esc 和 Shift+F10，自动避开屏幕边缘；按住 Shift 右击及输入框保留浏览器原生菜单。布局编辑和多选时保留对应操作模式。

编辑常用网站时直接拖动网站本身，拖动提示位于图标角上，不再单独占一行；编辑与浏览保持相同行距。主页设置的“网站图标”可将边长调为 40–128 px（默认 62 px），图标外框宽高严格相等，内部图片等比显示，网站名称保持原字号。大小影响常用网站和文件夹弹窗中的网站图标，支持预览、取消、恢复默认并随账号保存；缩放时网格列数自动调整，保留已保存的空位索引，旧客户端写入时保留大小设置。

每个常用网站还可独立设置尺寸：进入“编辑布局”，拖动该图标右下角即可等比缩放，方向键逐像素调整，Shift 加方向键每次调整 10 px。拖动期间实时预览，松手自动保存，Esc 取消本次缩放，支持撤销；电脑和手机分别保存。尺寸按网站 ID 保留，换位置后跟随网站，其他图标大小不变。设置中的默认大小仅影响未单独调整的图标；恢复默认主页布局会清除当前设备的独立尺寸。

天气磁贴显示当前温度、天气、体感、湿度、风速及当天高低温，可在主页设置中隐藏或选择城市，也可点击“使用当前位置”请求浏览器定位授权。只在点击时定位，坐标取整到小数点后两位后用于 Open-Meteo 查询，保存后随账号同步；拒绝授权或定位失败时可手动选城市，或点击“按网络估算城市”，读取本站请求的 Cloudflare 城市信息（明确标记网络估算，可能受代理／VPN 影响，不额外调用 IP 查询服务）。天气每十分钟刷新，失败可重试并保留已有数据显示更新时间；城市搜索与天气通过已认证的本站接口请求固定服务地址，不转发会话信息。数据来源：[Open-Meteo](https://open-meteo.com/)。天气位置存入现有偏好 JSON，旧客户端写入时保留新增字段，无需数据库迁移。

本地启动会应用 `0003_homepage.sql`，为已有账号增加独立的主页偏好，不改动收藏和原布局。生产环境已应用该增量迁移并发布主页，验证边界见 [发布记录](docs/DEPLOYMENT.md)。内置主页图片随前端静态资源提供。主页设置还支持多张本地背景图库：图片自动压缩为静态 WebP，仅保存在当前浏览器的 IndexedDB，按账号隔离，不上传、不跨设备同步。导入、选择和删除都先预览，点击“保存主页设置”后才生效；其他设备继续显示账号保存的内置壁纸。退出登录保留已保存图库，清除网站数据会删除图库。不需要 R2 或外部壁纸服务。
