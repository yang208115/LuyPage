# LuyPage 个人工作台代码审查

**结论为暂缓上线。** 在修复权限隔离、吊销状态和部署问题前，VPS 不应接收 LuyCA 管理员或个人私钥。即使暂时只用公开信任数据，也需先修复启动和首次鉴权问题。

审查范围为 `7215cfb..e22487b`，共 4 个提交、65 个文件，基线为 [WORKSPACE_PRD.md](WORKSPACE_PRD.md)。按 Git 双点语义，`7215cfb` 本身作为对照基线。为确认兼容性，另查了现有调用方和相邻目录中的 LuyCA（`19c9983`）、NekOps、Metapi 源码。下文行号均对应审查时的文件。

## P0 · 上线阻断

### 01　CA 和运维写操作使用 VPS 保存的身份

- **代码**　[客户端配置](../apps/web/src/ServiceConnectionSettings.tsx#L431)、[身份中间件](../apps/api/src/node/mtls-auth.ts#L175)、[动作路由](../apps/api/src/integrations.ts#L101)、[上游请求](../packages/persistence/src/integrations.ts#L2056)、[出站证书](../apps/api/src/node/mtls-transport.ts#L60)。
- **证据**　浏览器提交的是同源动作请求。后端以统一的 owner 加载连接器私钥，未用入站 role 或 SPIFFE ID 授权这些动作。配置接口允许上传任意客户端 PEM，未限定指定的 workload。即使配置的是加密密文，VPS 进程仍能解密并使用。
- **影响**　相邻 LuyCA 的 `internal/server/server.go:213–242,264–276` 对管理读写都要求 admin，`ssh_handlers.go:119–134` 对 SSH 要求 admin 或 personal。NekOps 的 `apps/server/src/modules/auth/mtls.middleware.ts:78–90` 对管理接口要求 admin。按 PRD 配只读 workload，现有上游无法提供完整数据和写操作。若为功能补齐而上传 admin 凭据，personal 会话也可借用该身份发起管理操作，上游只看到共享证书。这里没有证据表明生产环境已上传私钥。
- **修复与验收**　先关闭上述高权限代理和高权限证书录入，保留原站深链。上游仅给指定 workload ID 放行只读摘要。写操作走浏览器直连，配置明确的 Origin、预检、凭据和防 CSRF 策略。用两种人类角色和一张 workload 证书检查权限矩阵及真实审计主体。切勿仅放宽第 04 项校验后直接发布。

### 02　没有任何已验签的吊销快照时仍允许登录

- **代码**　[启动和轮询](../apps/api/src/node/server.ts#L119) 第 119–127、216–251、354–382 行，[守卫](../apps/api/src/node/luyca-guard.ts#L235) 第 235–247、275–316 行。
- **证据**　缓存缺失返回 null，吊销集合为空。服务先监听，随后才可选地异步轮询。现有 [mTLS 测试](../tests/unit/node-mtls-host.test.ts#L247) 在首次推送前已断言管理员会话返回 200。公钥只在有信封时才会验证。
- **影响**　首次部署、缓存卷丢失或首次轮询失败期间，无法识别已吊销但链仍有效的证书。未配置拉取且未收到推送时，该状态可持续。
- **修复与验收**　启动校验固定公钥，受保护路由在首次可信快照可用前返回 503，保留推送和健康检查。区分无快照与离线使用已验证缓存，后者按 PRD 继续服务并暴露同步滞后状态。

### 03　发布镜像缺少运行依赖

- **代码**　[Dockerfile](../Dockerfile#L20) 第 20–31 行，[Vite SSR 配置](../vite.node.config.ts#L16)。
- **实测**　构建成功，但产物仍导入 `@hono/node-server`、`hono`、`drizzle-orm`、`zod` 等。按 runner 的依赖布局在无 node_modules 的隔离目录执行入口，加载阶段报 `ERR_MODULE_NOT_FOUND: @hono/node-server`，尚未进入配置或数据库初始化。
- **修复与验收**　将运行依赖打入 SSR 包，或将完整生产依赖树部署到 runner。CI 应实际启动最终镜像并检查健康路由和鉴权路由。补充 .dockerignore 排除本地数据库、证书、环境文件、.wrangler 和 node_modules，当前第 17 行复制整个构建上下文。另将 Node 22 下限从 22.12 提到至少 22.16，适配器使用的 [statement.columns()](https://nodejs.org/api/sqlite.html#statementcolumns) 从该版本才提供。

## P1 · 高优先级

### 04　前端的 7 个动作全部被本地校验拒绝

[useCommand](../apps/web/src/api.ts#L62) 总是附加 operationId。[CA 页](../apps/web/src/LuycaHubPage.tsx#L134) 和 [运维页](../apps/web/src/NekopsHubPage.tsx#L70) 复用该方法，[动作契约](../packages/contracts/src/integrations.ts#L572) 第 572–623 行的严格对象均不接受该字段。用相同请求体调用真实 Hono 路由，SSH、证书签发、新建身份、注册令牌、注销、巡检、续期均在出站前返回 **422，Unrecognized key "operationId"**。原集成测试手写请求体，未覆盖前端包装层。

按第 01 项调整通道后，单独定义动作请求体。需要幂等的动作应在真正执行写入的服务实现持久去重，并覆盖超时重试。添加从页面提交到受控上游的契约测试。

### 05　签名快照更新失败后，重试可能报告成功而磁盘仍是旧版

[ingestEnvelope](../apps/api/src/node/luyca-guard.ts#L249) 第 249–268 行先更新内存，再异步写文件，同版本跳过写入。阻断首次写入、恢复目录并重送同一有效 v3 后，调用成功、内存为 v3、磁盘文件仍缺失。原有旧文件会导致重启加载旧状态。Webhook 与轮询还共用同一进程级临时文件名，缺少写入串行化。

建议串行验签和提交，分开维护内存已生效版本与落盘版本，失败时保留更严格的内存状态并允许同版补写。每次写入使用唯一临时文件，完成原子替换后再确认持久化。补测推送和轮询乱序、磁盘故障、重试及重启后拒绝旧版。

### 06　连接配置变更没有约束凭据的使用目标

[保存逻辑](../packages/persistence/src/integrations.ts#L354) 第 354–458 行根据 ID 查找自定义连接，未核对原 provider，已有记录也允许缺省 version。地址变更会继承原密文中的凭据，[设置页](../apps/web/src/ServiceConnectionSettings.tsx#L160) 保存后自动同步。实测同一 ID 的跨类型保存返回 custom_http，但数据库仍为 github，名称及版本已变。另见 [连接加载](../packages/persistence/src/integrations.ts#L543) 以 id 或 provider 混查，未检查 enabled。定时器会跳过停用记录，手动路径仍能使用。

将创建和更新分开，服务端分配不与 provider 冲突的 ID，按 owner、provider、ID、版本校验更新，已有项强制携带版本。切换来源、认证方式或降低传输安全性时清空旧凭据并要求重新授权。限制带凭据的 HTTP 仅用于明确许可的本地场景。停用后拒绝动作并明确手动测试权限。

### 07　连接器地址只检查字符串，缺少连接时的目标校验

[地址契约](../packages/contracts/src/integrations.ts#L475) 第 475–503 行基于 URL 解析后的 hostname 作精确或前缀匹配。现有测试覆盖指定元数据地址及 IPv4 映射 IPv6 字面量，直接映射样例能拦截。IPv6 链路本地判断只覆盖一个文本前缀，没有按完整网段判断。[Node 传输](../apps/api/src/node/mtls-transport.ts#L74) 和 [Fetch 传输](../packages/persistence/src/integrations.ts#L122) 均没有在应用层校验实际解析地址。该结论来自静态审查，未探测真实内网或云元数据。

按连接器区分允许的公网与指定内网目标。统一规范 IPv4、IPv6、映射地址，校验全部 A/AAAA 并确保实际连接使用获准结果，保留主机名与 TLS 校验。无法保证该约束的运行环境应收紧目标清单或使用受控出口。参考 [OWASP SSRF 防护指南](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html)。

### 08　Node 响应中断会卡住整个自动同步循环

[Node 传输](../apps/api/src/node/mtls-transport.ts#L82) 第 82–107 行只监听响应 data/end 和请求 error/timeout。[轮询器](../apps/api/src/node/server.ts#L263) 串行等待每个连接，结束才释放 syncing。回环夹具在发出响应头和部分数据后断开，设置 100 ms 超时，500 ms 后 Node Promise 仍未完成，Fetch 路径已拒绝。吊销拉取第 69–92 行有相同的响应事件处理缺口。

按 [Node HTTP 事件顺序](https://nodejs.org/api/http.html#httprequestoptions-callback) 处理响应错误、提前关闭及完整性，增加覆盖整个请求的截止时间。验收时让第一个服务中途断流，第二个服务和下一轮仍须成功。

### 09　Fetch 和公开 Webhook 缺少读取阶段的体积限制

[Fetch 传输](../packages/persistence/src/integrations.ts#L129) 先 arrayBuffer 再比较长度。两条传输对 2 MiB + 1 字节都报错，但 Fetch 在报错前已完整分配内存。[公开路由注册](../apps/api/src/app.ts#L30) 在通用 bodyLimit 之前，[Webhook](../apps/api/src/node/mtls-auth.ts#L99) 直接 text()，共享令牌可选，签名校验发生在读完之后。

为 Webhook 单独设置上限，检查声明长度并按实际读取字节限流，超限立即取消。Fetch 可复用 [图标读取逻辑](../apps/api/src/icons.ts#L61) 的分块计数方式。补测无长度头、分块、边界大小和提前取消。

### 10　部分上游失败会制造“已恢复”消息

[NekOps 拉取](../packages/persistence/src/integrations.ts#L1256) 将失败的节点、监控、资产查询替换为空列表。[对账](../packages/persistence/src/integrations.ts#L659) 将本轮缺失的信号统一恢复，并重建资源索引。实测节点先离线，随后 overview 成功、nodes 返回 503，连接变为 ok，critical 变为 resolved。LuyCA 列表降级及 GitHub 查询失败也有同类语义。

应按数据子集记录成功、失败和完整性。失败或截断时保留最后可信快照、对应告警和索引并标注过期。只有完整且成功的结果能证明恢复。GitHub 还应按默认分支取 CI，避免将进行中或其他分支的构建当成恢复依据。

### 11　旧同步结果可以覆盖新配置及更新的状态

[读取](../packages/persistence/src/integrations.ts#L872) 和 [提交](../packages/persistence/src/integrations.ts#L820) 之间有网络等待。成功批次内部原子，但没有核对读取时的配置版本或同步顺序，失败更新第 1039 行也只匹配 owner 和 ID。实测在 v1 同步期间保存 v2，随后数据库配置已是新版，快照仍写入旧连接名称，状态为 ok。手动刷新与后台轮询也可以重叠。

应为连接分配不可复用的实例标识及递增同步序号，在同一事务内用配置版本和序号保护快照、状态、索引、告警的整批提交。改址后使旧缓存失效，验证迟到的成功和失败结果均不覆盖新状态。

### 12　合法 V1 大布局会在迁移后阻塞首页

[V1 契约](../packages/contracts/src/homepage-layout.ts#L22) 允许 5007 项，[V2](../packages/contracts/src/workspaces.ts#L303) 仅 200 项。[初始化](../packages/persistence/src/workspaces.ts#L80) 写入后才由 workspaceDto 校验。临时库中 201 个有效分组磁贴通过 V1 校验，首次 bootstrap 在 V2 解析时报错，已写入的默认空间又会使重试跳过初始化。没有已保存布局时，[日常模板](../packages/domain/src/workspace-layout.ts#L305) 也会将全部分组加入布局。

写入前验证转换结果，为存量大布局提供兼容读取与无损编辑，修复已落库的不兼容记录。覆盖 200、201、旧上限以及桌面和移动端不同规模的情况，避免直接截断。

### 13　D1 已有表不能直接由 Node 迁移器接管

[SQLite 迁移器](../apps/api/src/node/sqlite-d1.ts#L118) 只读取自己的 _luypage_migrations。临时库保留实际业务表、去掉 Node 私有迁移记录后，启动会从 0001 重放并报 `table users already exists`。这是已有库接管路径的问题。全新库与已有 Node 迁移记录的库在本次测试中均能正常升级。

为 VPS 切换提供受支持的导入流程。可在全新目标库先应用迁移，再按列导入数据并校验 owner、行数、外键、布局和密钥可用性。若接管已有库，须先验证结构和迁移历史再建立基线。保留原库备份并演练恢复。当前 [backupTo](../apps/api/src/node/sqlite-d1.ts#L210) 只有实现，未找到每日调用点。

## P2 · 一致性、兼容性和产品缺口

| 编号 | 现象和位置 | 修复及验收 |
| --- | --- | --- |
| 14 | [待办对账](../packages/persistence/src/integrations.ts#L716) 先读后写，overview 与 inbox 两个 GET 都触发。对同一新到期待办并发对账，一次成功、另一次唯一约束失败。已完成后重新打开的任务恢复 warning 却仍有 archived_at。LIMIT 100 还会令未读取的任务被当作消失。 | 用原子 UPSERT 和完整条件对账，区分自动归档与人工归档。测试并发读取、重新打开及 101 条待办。 |
| 15 | [布局缓存](../apps/web/src/use-workspace-layout.ts#L184) 第 184–206、304–318 行只更新 activeWorkspace.version，未同步 workspaces 列表。[管理弹窗](../apps/web/src/WorkspaceManagerModal.tsx#L222) 使用列表版本。实测布局保存后用原摘要版本重命名会返回 409。 | 同步更新摘要或刷新所有关联 bootstrap 数据，测试连续保存布局、改名和设默认。 |
| 16 | [排序](../packages/persistence/src/workspaces.ts#L399) 只校验 ID 集合，未传 baseRevision，未增加行版本。第 282、363、562 行切换默认空间时，关联空间的版本也未同步变化。 | 排序带客户端基线版本，修改默认和位置时同步维护受影响行的版本与时间。验证两台设备提交过期顺序得到 409。 |
| 17 | [首页常用收藏](../apps/web/src/HomePage.tsx#L478) 每次取 20 条，[服务端排序](../packages/persistence/src/queries.ts#L110) 仍读 V1 homepage_layout。V2 只在已加载的记录中重排，原第 21 条移到第一位后重新加载可能仍在下一页。 | 查询、游标和缓存键纳入空间 ID 与设备，按当前 V2 布局先排序再分页。 |
| 18 | [天气服务](../apps/api/src/weather.ts#L24) 直接调用 Workers 的 caches.open。Node 22.22.3 本地实测在 cache 阶段报 ReferenceError，返回 503，未发出气象请求。 | 提供 Node 缓存或按能力跳过缓存，覆盖手动搜索城市和天气查询。 |
| 19 | [Node SPA 响应](../apps/api/src/node/server.ts#L182) 实测无 Content-Security-Policy。现有 [静态头配置](../apps/web/public/_headers#L4) 不会被 Node 自动应用。 | 对 HTML 下发 PRD §7 的 CSP，脚本限本站，connect-src 只加入通过部署配置批准的直连源。验收响应头及浏览器预检。 |
| 20 | [保险箱](../packages/persistence/src/crypto-vault.ts#L23) 允许任意 16 字符以上字符串作为主密钥源，示例占位符也满足。连接 URL 和错误文本会原样回传。原有 [AI 整理](../packages/persistence/src/ai.ts#L92) 仍明文保存 api_key，属于基线遗留。 | 生产强制校验 32 字节随机密钥的编码与占位符，规划密钥轮换及旧密文迁移。限制 URL 中的敏感参数，对异常做脱敏，迁移既有 AI 密钥。 |
| 21 | [Cloudflare](../packages/persistence/src/integrations.ts#L1884) 用昨日 UTC 日期起的日桶求和，包含昨日和今日已过部分，且只统计前 15 个活跃区。[Metapi](../packages/persistence/src/integrations.ts#L1568) 只保留最后 24 桶。相邻 Metapi 的 operationsMetrics.ts 第 36、340–341 行将 24 小时分为 60 桶，图中仅约 9 小时 36 分钟。 | 用明确起止时间和全量分页，处理 GraphQL 的 errors。Metapi 保留全部桶或按时间重采样。用固定时钟核对图表与汇总。 |
| 22 | [导航](../apps/web/src/NavigationState.ts#L85) 只读查询参数，直接打开 /hub/ca 等 PRD 路径将回首页。[概览和收件箱](../apps/web/src/data.ts#L187) 未配置周期刷新，后台新快照未必出现在持续打开的页面。 | 对路径和旧查询参数做双向映射，增加可见时刷新及过期标志。验证直达链接、刷新、后退和前台驻留。 |

## 已确认的保护与边界

- **mTLS**　[宿主](../apps/api/src/node/server.ts#L195) 设置 TLS 1.3 下限并请求客户端证书。握手允许公开端点通过，受保护 API 随后强制检查 socket.authorized、原始证书和角色。[守卫](../apps/api/src/node/luyca-guard.ts#L144) 用配置的公钥验证带域前缀的 payload，解析验签后的内容，已加载时会拒绝更低版本并检查父身份。签名格式与相邻 LuyCA 实现一致。项目维护了一份本地实现，需持续做 SDK 兼容回归。
- **密钥**　[保险箱](../packages/persistence/src/crypto-vault.ts#L56) 每次生成 12 字节随机 IV，使用 AES-GCM，连接 DTO 只给出凭据状态。[浏览器密钥生成](../apps/web/src/lib/webcrypto-pki.ts#L55) 对应的 SSH 和 CSR 请求只携带公钥或 CSR，未发现把新生成的私钥放入请求或本地持久化存储。用户主动下载会生成未加密私钥文件。该结论不覆盖第 01 项另行上传的连接器私钥。前端只做 DNS 围栏预检，尚缺 IP 范围预检和 PRD 中的 P12 导出。
- **外链与传输**　[外链校验](../apps/web/src/ui.tsx#L30) 限定 HTTP(S) 并拒绝内嵌账号密码。检查的 Hub、收件箱、命令面板和卡片外链均经过该类校验，未确认可执行脚本链接。回环测试中两种传输都返回 302 且没有请求跳转目标。此处未做真实浏览器 XSS 验证。
- **数据库**　[通用写入](../packages/persistence/src/database.ts#L54) 在同一批次校验 revision、写业务数据和幂等回执。布局保存传入 baseRevision。临时 SQLite 从 0008 升级到 0009 后连接密文字段、快照、消息和索引仍在，foreign_key_check 为空，删除连接能级联删除快照，故意失败的批次整体回滚。第 10、11、14 项发生在事务边界之外或对账判定阶段。

## 验证范围与发布顺序

在 `git archive e22487b` 的临时副本执行，使用 Node 22.22.3、pnpm 11.5.2。全程未使用真实生产凭据、操作远程数据库或调用真实签发、注销和续费服务。

| 检查 | 结果 |
| --- | --- |
| TypeScript、git diff --check | 通过 |
| 单元、D1 集成、后台测试 | 187、57、18 项通过，共 262 项 |
| Web、Worker dry-run、Node 构建 | 均通过。Web 主 JS 约 920 kB，Vite 发出分块警告 |
| 隔离入口启动 | 加载依赖失败，见第 03 项。未运行真实 Docker 镜像 |
| 12 组临时专项检查 | 覆盖动作请求、缓存写失败、已有数据迁移、事务回滚、布局上限、部分失败、待办并发及重开、迟到写入、CSP 与天气、传输中断、连接类型、旧库接管和版本冲突。部分断言用于确认缺陷存在，未纳入原测试套件 |
| 未验证 | 生产环境权限、浏览器端到端、真实上游和远程 D1 迁移、首屏延迟目标 |

**发布顺序建议**　先隔离特权通道并修复首次验签和持久化，再验证镜像启动及存量库迁移。随后补齐动作端到端、连接目标和超时控制、同步并发与告警回归，最后用测试身份联调上游并核对审计主体。当前构建和单元测试通过不足以作为上线依据。
