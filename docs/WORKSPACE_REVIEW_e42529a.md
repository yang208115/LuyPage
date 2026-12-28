# LuyPage 工作台修复复审 · e42529a

**验收结论为暂缓上线。** 对照[首轮报告](WORKSPACE_REVIEW_e22487b.md)的 22 项，11 项通过，11 项部分通过。原 P0 中，首次鉴权和生产包已通过。特权写代理已关闭，但专用只读身份和浏览器跨域操作仍缺少端到端保障。

复审基线为 `e22487b..e42529a`（43 个文件），在 `git archive e42529a` 副本中验证。下文“通过”指原问题已得到针对性修复。“部分”指原场景已有改善，仍存在可复现的问题、未满足的 PRD 条件或未打通的上游依赖。

## 逐项验收

| 编号 | 结果 | 证据或剩余工作 |
| --- | --- | --- |
| 01 | 部分 | CA 和 NekOps 写代理返回 403，personal 无权修改连接器。证书只检查角色形态，未绑定指定的 LuyCA 工作负载。上游尚缺只读授权和跨域配合。 |
| 02 | 通过 | 实际容器在无可信快照时对已认证管理员返回 503，接收签名快照后返回 200。 |
| 03 | 通过 | 无 node_modules 的独立启动测试通过。另实测原始 Dockerfile 构建及容器默认入口启动，在 TLS 1.3 下完成健康、会话、工作空间和重启检查。 |
| 04 | 部分 | Chromium 对测试上游发出的 7 个动作均携带测试证书、均无 operationId。真实接口还受 CORS 和 TLS 模板 ID 不匹配影响。 |
| 05 | 通过 | [守卫](../apps/api/src/node/luyca-guard.ts#L289) 串行提交、独立记录持久化版本。同版重试补写成功，容器重启后旧版仍返回 409。 |
| 06 | 部分 | 已校验 provider、版本、停用状态及跨源清凭据。公开信任连接只改名称会丢失私有 CA，同步目标与浏览器目标变更后的缓存处理不完整。 |
| 07 | 部分 | Node 对解析结果逐个检查并锁定地址，覆盖映射 IPv6、链路本地等范围。Fetch 路径缺少同等的目标约束，内网例外仍较宽。 |
| 08 | 部分 | 响应中断已能结束 Promise，但域名解析先于总截止定时器，未覆盖整个请求。 |
| 09 | 通过 | Fetch 无长度头的分块响应超 2 MiB 时实测取消读取。Webhook 强制令牌，按 512 KiB 限制，超限回归返回 413。 |
| 10 | 部分 | 节点接口 503 能保留快照和告警。返回 200 但缺字段、GitHub 回退到其他分支及部分列表仍会误消警。 |
| 11 | 部分 | 已覆盖同一模块内网络等待期间改配置。最终批次的告警、索引未同受版本保护，多个实例无法共享同步顺序。 |
| 12 | 通过 | [V2 上限](../packages/contracts/src/workspaces.ts#L299) 已提高到 5200，原回归和额外构造的 V1 5007 项布局均能完成 bootstrap。未对 5007 项浏览器拖拽性能作结论。 |
| 13 | 部分 | 带快照的 0008 库在无迁移记录时成功升级到 0009。缺关键表和带外键错误的两个负例均被错误接管。 |
| 14 | 部分 | 105 条并发对账及自动归档重开通过。人工归档的信息在完成后重开也被清空，分批写入不保证全局原子性。 |
| 15 | 通过 | [两处布局保存](../apps/web/src/use-workspace-layout.ts#L184) 均已同步更新列表摘要与活动工作空间版本。此项基于代码审查。 |
| 16 | 通过 | [排序](../packages/persistence/src/workspaces.ts#L454) 传入 baseRevision，过期排序返回 409，位置变化、默认切换和删除后的默认提升均更新受影响行版本。 |
| 17 | 通过 | [查询](../packages/persistence/src/queries.ts#L110) 在分页前按空间和设备读取 V2 顺序，游标包含 workspaceId，21 条以上收藏回归通过。 |
| 18 | 通过 | [天气](../apps/api/src/weather.ts#L48) 增加 Node 内存 TTL 缓存。模拟上游测试通过。 |
| 19 | 通过 | [Node HTML](../apps/api/src/node/server.ts#L95) 下发 CSP，脚本限本站，connect-src 读取部署配置。该响应头不替代上游 CORS。 |
| 20 | 部分 | 已加密配置主密钥后的 AI 写入，并支持旧密钥回读。主密钥编码、无主密钥写入、跨源复用及轮换收尾未闭环。 |
| 21 | 部分 | Metapi 已保留 60 桶，Cloudflare 已改用小时查询和 GraphQL 错误检查。分页最多 5 页，截断后仍报告成功。 |
| 22 | 通过 | /hub/*、/w/:slug、旧查询参数映射和 60 秒前台刷新均已实现。浏览器直达 CA 和运维页面可用。降级子数据的时间提示仍需随 10 改进。 |

## 优先处理的剩余问题

### P0 · 01　只读身份没有绑定到指定的 LuyPage 实例

[证书检查](../packages/contracts/src/integrations.ts#L772) 提取首张 PEM 的 SAN 和 Basic Constraints，检查角色后返回 trustDomain 与 identityId。[保存](../packages/persistence/src/integrations.ts#L533) 和[出站](../apps/api/src/node/mtls-transport.ts#L61) 都没有把返回值与部署授权的信任域、唯一 workload ID 比较。保存时也未验证证书链、有效期、客户端用途和公私钥配对。私钥字段可以单独进入合并逻辑。旧库已保存的非合规证书没有清理流程。上述结论针对凭据接纳策略，未发现生产凭据已泄漏的证据。

[设置页](../apps/web/src/ServiceConnectionSettings.tsx#L142) 在提交前只做 trim，误选个人或管理员证书时私钥仍会发往 VPS，随后才可能被拒绝。优先将专用 workload 凭据改由服务端受控挂载。若保留上传，浏览器必须在发送前检查，服务端再独立验证整套身份，拒绝不完整的材料。升级时扫描既有配置并停用不合规项。

[读取端](../packages/persistence/src/integrations.ts#L1374) 仍请求 LuyCA 的 admin 接口和 NekOps 管理接口。相邻 LuyCA 的 `internal/server/server.go:213–242,264–276`、NekOps 的 `apps/server/src/modules/auth/mtls.middleware.ts:78–90` 仍要求 admin。按当前源码及 mTLS 守卫，合规 workload 只能拿到 CA 公开信息，不能获取完整身份和节点清单。NekOps 没有快照时[页面提前返回](../apps/web/src/NekopsHubPage.tsx#L98)，巡检也无入口。

**验收条件**　用专用 workload、另一个 workload、personal 和 admin 分别验证上游读写矩阵。只给指定 workload 开放必要的只读摘要，保持原写代理关闭，检查上游审计能记录浏览器真实身份。

### P1 · 04　浏览器直连仍需上游预检支持，证书模板回退值错误

在 Chromium 使用构建后的页面和本机 HTTPS 测试端点。未启用 CORS 时 SSH 点击只到达 OPTIONS，浏览器阻止实际提交。放行精确来源、请求头、方法及凭据后，五个 CA 动作与两个运维动作都到达模拟上游并被识别为测试客户端。仅验证请求和客户端证书，模拟端点未执行任何业务操作。相邻项目源码未查到配套跨域处理，部署层是否另有配置未知。预检需要独立处理，不能假定各浏览器都会在预检阶段携带客户端证书，详见 [MDN CORS 指南](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CORS#preflight_requests_and_credentials)。

公开模式拿不到模板列表时，[签发页面](../apps/web/src/LuycaHubPage.tsx#L190) 实测发送 `templateId=server_tls`。LuyCA 的 `internal/store/store.go:243–253` 将其定义为类别，内置模板 ID 为 `internal-web`，`internal/server/server.go:796–820` 按 ID 查询。应从可信摘要取得真实模板 ID，缺失时禁止猜测。另应固定使用批准的 HTTPS 直连源，避免 [serverExternalUrl 优先于 browserUrl](../apps/web/src/LuycaHubPage.tsx#L143) 造成配置和实际请求不一致。

### P1 · 11　同步的最后一批写入没有共同的事务条件

[同步提交](../packages/persistence/src/integrations.ts#L1041) 在进入 batch 前查询版本。批次内前两条 SQL 的条件失败只会影响零行，第 1095 行的 extraStmts 仍会执行。临时 SQLite 复现实验在预查结束与 batch 开始之间提交 v2，结果为 v2 状态 idle、无旧快照，却出现旧节点的 critical 告警和搜索索引。

第二个实验用两份模块实例共享同一数据库，模拟两个独立 Worker 执行环境。同一配置版本下，新请求先写入在线状态，旧请求随后将其覆盖为离线。[进程内 Map](../packages/persistence/src/integrations.ts#L211) 无法跨实例排序。此实验未访问远程 D1。

**修复建议**　给每次新建的连接分配不可复用的实例标识，在数据库分配递增同步序号。批次第一条使用类似 [mutation_guards](../packages/persistence/src/database.ts#L66) 的约束，条件失配时让快照、状态、告警、索引全部回滚。失败回写使用同一条件。增加两种交错执行的回归测试。

### P1 · 10　缺失数据仍能被解释为恢复

- **实测**　先同步离线节点，下一轮 nodes 返回 200 和空对象。[解析逻辑](../packages/persistence/src/integrations.ts#L1572) 将缺字段视为空清单，连接显示 ok，告警变成 resolved。
- **实测**　默认分支原有失败，下一轮按分支请求返回 404，回退查询只返回其他分支的成功记录。[过滤后没有记录](../packages/persistence/src/integrations.ts#L2200) 时仍标为可消警，出现 CI 为 unknown、告警为 resolved 的组合。
- **代码**　[证书列表](../packages/persistence/src/integrations.ts#L1412) 先截取 200 条，[待审 PR](../packages/persistence/src/integrations.ts#L2020) 仅取 10 条，其后却以完整范围对账。[前缀比较](../packages/persistence/src/integrations.ts#L851) 对完整仓库名也使用 startsWith，名称互为前缀时会混淆。保留旧子集时 [fetchedAt](../packages/persistence/src/integrations.ts#L1653) 仍更新为本轮时间。

**修复建议**　分开表示完整、部分、失败、未知。按子集校验响应结构和分页完整性，仓库使用精确键，CI 只凭明确的默认分支成功记录消警。展示上次成功采集该子集的时间。

### P1 · 13　存量库的迁移记录和实际结构可能不一致

[迁移识别](../apps/api/src/node/sqlite-d1.ts#L120) 遇到匹配的 d1_migrations 直接返回，未走第 209 行外键检查。构造带完整历史但存在 1 条外键错误的测试库，接管仍成功。无历史分支只检查部分表和列，删除 mutation_guards 后仍被登记为完整基线，后续通用写事务依赖的表实际缺失。

两条路径均应在登记前验证历史连续性、关键表列、唯一约束和外键一致性。发现不一致时停止接管并输出可修复的诊断。额外的正常对照组从带连接、快照且无历史记录的 0008 成功升级到 0009，数据保留且外键检查为空。

### P1 · 06、07、08、20　凭据和传输边界

- [公开模式配置](../packages/persistence/src/integrations.ts#L507) 在 authMode 为 none 时丢弃所有未重填字段。实测只改名称，hasCredentials.caCert 从 true 变 false，使用私有根的公开信任页可能失去连接。第 572–579 行未把 browserUrl 变更纳入缓存失效，也未同步清理旧来源索引。
- [Node 传输](../apps/api/src/node/mtls-transport.ts#L68) 在完成 DNS 后才开启总计时器。将解析纳入总截止时间，避免拖住串行调度。[Fetch 传输](../packages/persistence/src/integrations.ts#L127) 仅校验 URL，尚未提供同等的解析地址限制，建议在无法控制解析的宿主固定允许目标或使用受控出口。对允许内网的服务也应按部署明确可达范围。参见 [OWASP SSRF 防护指南](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html)。
- [主密钥校验](../packages/persistence/src/crypto-vault.ts#L34) 主要检查字符数和字符种类，实测接受 32 个十六进制字符，按十六进制解码只有 16 字节。应明确支持的编码并验证解码后长度，兼容已有密文。生产 Node 入口要求主密钥，但 [AI 设置](../packages/persistence/src/ai.ts#L117) 在缺少主密钥时仍可写明文，影响使用可选主密钥的路径。已验证旧密钥可回读，未重写的记录在撤掉旧密钥后仍无法读取。应提供重加密与完成校验。
- [AI 保存](../packages/persistence/src/ai.ts#L105) 及[连接测试](../apps/api/src/ai.ts#L237) 分别选取目标地址和已存密钥。应对目标变更执行相同的凭据隔离和管理员校验。此项为静态审查，没有对外发送任何密钥。

### P2 · 14、21　归档语义与统计完整性

[待办对账](../packages/persistence/src/integrations.ts#L971) 对所有 resolved 消息清空归档时间。实测人工归档后完成待办再重开，归档时间变为 null。原报告要求区分人工归档与自动归档，建议记录归档原因。另有每 80 条一个独立批次，跨批失败不能保证整体回滚。

[域名分页](../packages/persistence/src/integrations.ts#L2330) 在第 5 页停止。模拟上游提供 6 页、每页 50 项，实际只取了 250 项且状态为 ok。应遍历全部页，或明确显示截断并禁止对未读取的域名自动消警。

## 验证范围

- Node 22.22.3、pnpm 11.5.2。类型检查、git diff --check、Web 构建、Worker dry-run、Node 构建都通过。Web 主 JS 约 932 kB，Vite 仍提示分块体积。
- 仓库 191 项单元、59 项 D1 集成、18 项后台测试全部通过。另做 13 组临时边界检查，其中包含以复现缺陷为目的的断言，不能将其计为修复通过项。
- Docker 使用本次提交原始构建上下文和临时证书，禁用外部网络运行。初始会话 503，签名 v1、v2 推送均 200，会话和 bootstrap 均 200，回退 v1 返回 409。重启后会话和 bootstrap 仍为 200，回退仍为 409。
- Chromium 使用生产前端构建、本地工作台、合成快照与回环 HTTPS 测试上游。未使用真实业务私钥，未连接生产服务、写入远程 D1 或执行真实签发、注销、续费。复审仅新增此报告。
