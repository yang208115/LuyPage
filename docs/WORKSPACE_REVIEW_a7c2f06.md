# LuyPage 工作台终审复验 · a7c2f06

**结论为暂缓上线。** 对照[上轮复审](WORKSPACE_REVIEW_e42529a.md)的 11 项未结问题，5 项原验收场景通过，6 项仍有缺口。其中 #06、#11 各发现一个关联回归。最高优先级是阻止启动时误删连接器凭据，以及在身份策略缺失时阻止私钥提交。此次没有访问生产数据或真实签发、巡检、续费服务。

审查范围为 `e42529a..a7c2f06` 的 27 个文件，验证基线为 `git archive a7c2f0681cdfb5247df6ff01445bf2ab4734041a`。上轮已通过的 11 项随全套测试回归，未重新执行上轮所有人工实验。

## 逐项结论

| 原编号 | 本轮结论 | 验收依据 |
| --- | --- | --- |
| 01 | 部分通过 | 配置策略时，证书身份、有效期、客户端用途、签名和密钥配对负例通过。浏览器拿不到策略时仍尝试提交其他 workload 的材料。真实上游授权未落地。 |
| 04 | 部分通过 | 工作台的直连目标、真实模板、无模板禁用、无快照巡检均通过 Chromium 测试。实际部署的上游 CORS、权限和审计仍待验收。 |
| 06 | 原场景通过 | [同源私有 CA 保留](../packages/persistence/src/integrations.ts#L757)和浏览器地址变更后的缓存、索引失效通过。另发现停用时删除来源消息。 |
| 07 | 部分通过 | 官方域名限制及显式内网名单生效。Node 空名单及 Fetch 自定义域名的约束仍不完整。 |
| 08 | 通过 | [总截止计时器](../apps/api/src/node/mtls-transport.ts#L112)覆盖证书检查、域名解析和请求，挂起 DNS 的回归测试通过。 |
| 10 | 部分通过 | 空对象、503、跨分支、仓库名前缀碰撞及 PR 截断回归通过。重复节点、未知状态或跳过的 CI 仍可误消警。 |
| 11 | 原场景通过 | 标准库中两种乱序、配置变更和双 SQLite 连接实验均未出现旧数据覆盖。另发现被拒的旧结果仍随 API 返回。异常库问题见 #13。 |
| 13 | 部分通过 | 带数据的 0009 升级、缺表、缺唯一约束和已有外键错误的用例通过。缺少约束定义的库仍可被登记为完整。 |
| 14 | 通过 | [同一批次内两条 SQL](../packages/persistence/src/integrations.ts#L1378)对账。人工归档在完成后重开仍保留，自动归档正常重开。 |
| 20 | 部分通过 | 短 hex、短 Base64、AI 无主密钥写入、跨源复用、personal 角色限制及正常轮换回归通过。漏配旧密钥时启动清理会丢数据。 |
| 21 | 通过 | [Cloudflare 分页](../packages/persistence/src/integrations.ts#L3100)实测 6 页共 300 项，含末页异常。实际返回数量小于声明总量时标记 degraded，禁止按全量消警。实现设有 50 页上限。 |

## 上线阻断项

### P0 · #20　一次主密钥误配会永久清除已保存的有效凭据

[启动逻辑](../apps/api/src/node/server.ts#L323)仅在配置了旧密钥时先执行轮换，随后对所有连接执行清理。[清理逻辑](../packages/persistence/src/integrations.ts#L562)将普通连接器解密失败也归为损坏，继续[停用并清除密文、快照和索引](../packages/persistence/src/integrations.ts#L600)。清理更新只用 owner 和 id 定位。现象不限于不合规的客户端证书。

在临时文件库保存一条使用合成 Bearer 的 NekOps 连接并同步一个节点，用同一 Node 启动函数在回环地址重启。A、B 均为独立生成的 32 字节随机密钥。未使用真实凭据。

| 启动顺序 | 启用 | 密文存在 | 快照数 | 索引数 |
| --- | --- | --- | --- | --- |
| 原密钥 A | 是 | 是 | 1 | 1 |
| 只配置 B | 否 | 否 | 0 | 0 |
| 恢复 A | 否 | 否 | 0 | 0 |
| 独立对照组，A → B 加旧密钥 A → 仅 B | 是 | 是 | 1 | 1 |

**修复要求**　启动先只读校验存量密文。无法解密时拒绝启动相关服务或隔离连接并报警，保留密文及关联数据。只有成功解密且确认违反凭据政策后才可清理，并用版本和实例标识保护写入。补充错配后恢复 A 的回归。升级前保留可还原备份，勿用生产库尝试错误密钥。

### P0 · #01　浏览器在策略缺失时仍会发起私钥提交

[设置页](../apps/web/src/ServiceConnectionSettings.tsx#L916)在概览加载失败时仍渲染表单。[预检](../apps/web/src/ServiceConnectionSettings.tsx#L140)对缺失策略默认使用空信任域、空 ID 和 `requirePinnedIdentity=false`。此时无法判断证书是否属于专用工作负载。服务端随后拒绝也无法满足发送前拦截要求。

用 Chromium 打开生产构建的设置表单，在浏览器测试层截获保存请求并返回模拟响应。下表记录发起的 PUT 数量，全部材料来自本机临时测试 CA，未向真实 VPS 发送。

| 概览策略 | 管理员证书和配对密钥 | 另一个 workload 证书和配对密钥 |
| --- | --- | --- |
| 有指定域和 ID | 0，私钥框清空 | 0，私钥框清空 |
| 概览返回 503 | 0，私钥框清空 | 1，私钥框仍有内容 |

**修复要求**　仅在明确支持上传、成功加载可信策略且域与 ID 齐全时允许手动提交。加载中、报错和无策略的宿主均应停止提交并清除私钥。优先使用受控挂载。[Node 初始化](../apps/api/src/node/server.ts#L282)未指定 ID 时会从挂载证书本身取 ID，若要求独立配置绑定，生产启动应拒绝缺失 ID。[用途检查](../packages/contracts/src/integrations.ts#L1259)只在存在 KeyUsage 扩展时检查 digitalSignature，若承诺必须存在该扩展，应补对应负例。

### 上游依赖 · #01、#04　真实服务尚未完成联调

- [参考契约](../apps/api/src/node/upstream-contract.ts#L97)只被单测引用。[四角色矩阵](../tests/unit/review-round2-regressions.test.ts#L382)使用真实 TLS 1.3 和本机参考服务。相邻 LuyCA 的 `internal/server/server.go:213–242,264–276` 仍对管理摘要要求 admin，NekOps 的 `apps/server/src/modules/auth/mtls.middleware.ts:78–90` 仍把管理路径限定为 admin。部署层有无其他代理配置未知。
- Chromium 在两个直连来源字段不一致的情况下使用了已配置的 browserUrl。测试上游关闭 CORS 时仅收到 OPTIONS，放行后五个 CA 和两个运维动作均带测试客户端证书、均无 operationId。模板列表返回的 `internal-web` 被用于签发，列表不可用时按钮禁用。无 NekOps 快照且摘要失败时，手填节点 ID 的巡检请求也带证书到达。模拟端点只核对请求，未执行实际写操作。
- 上线前按[集成指南](UPSTREAM_INTEGRATION.md)在实际服务或受控代理验证指定 workload、其他 workload、personal、admin 的读写结果和审计主体。预检和实际响应均应按允许来源配置跨域响应头，详见 [MDN 的凭据与预检说明](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CORS#preflight_requests_and_credentials)。保持服务端高权限写代理关闭。

## 高优先级一致性问题

### P1 · #13　存量库缺少关键约束时仍被接管，影响 #11

[结构检查](../apps/api/src/node/sqlite-d1.ts#L322)验证 mutation_guards 的列和主键，但未验证 [passed 必须等于 1 的约束](../packages/persistence/migrations/0001_core.sql#L90)。[同步批次](../packages/persistence/src/integrations.ts#L1157)依赖该约束拒绝过期版本。另一个缺口是 [foreign_key_check](../apps/api/src/node/sqlite-d1.ts#L587)只能检查已声明的外键是否存在数据冲突。外键定义应另用 [SQLite foreign_key_list](https://www.sqlite.org/pragma.html#pragma_foreign_key_list) 验证。

在两个无迁移记录的同版本临时库中分别模拟约束丢失，保留列和主键。一个缺少 guards 的 CHECK，另一个缺少 service_snapshots 外键。两者都成功登记了 10 条迁移记录。第一个库中，旧同步提交批次前更新连接至 v2，结果 v2 显示 idle，却存在旧快照、critical 告警和旧节点索引。标准库的同类交错被正确拒绝。

**修复要求**　历史表与无历史两条路径均应在登记前校验关键约束及外键的子列、父表、父列和级联规则。可在回滚的保存点内验证无效 guard 必须触发指定 CHECK。异常时停止接管并明确指出缺失的结构。

### P1 · #10　不完整的节点清单和未执行的 CI 仍能消警

- [节点解析](../packages/persistence/src/integrations.ts#L2146)只要求 nodeKey 非空，并[用数组长度判断完整性](../packages/persistence/src/integrations.ts#L2200)。临时测试先返回在线 A、离线 B，再返回两份 A，概览总数保持 2。连接显示 ok，B 的离线告警变为 resolved。单节点从 offline 变为未识别的 unknown 也产生相同结果。
- [GitHub 判断](../packages/persistence/src/integrations.ts#L2962)把 skipped、neutral 和 success 同等处理。同一默认分支、同一工作流由 failure 转为 skipped，实测显示 success 并消警。[PRD](WORKSPACE_PRD.md#L230)要求 CI 变绿后更新。

**修复要求**　校验节点唯一性、状态枚举和总数。缺失或未识别的信息保留既有告警，标记降级。仅明确成功的对应 CI 运行可关闭失败事件，补齐跳过、中性结果与多工作流测试。

### P1 · #07　内网目的地约束随宿主和配置变化

[Node 解析结果校验](../packages/contracts/src/integrations.ts#L760)在内网名单非空时才限制私网目标。空配置下，允许内网的提供方仍可连接未列出的私网目标。[Fetch 传输](../packages/persistence/src/integrations.ts#L159)按 URL 字面识别私网或本地域名，GitHub 和 Cloudflare 已固定官方端点，其余普通 HTTPS 域名缺乏同等的连接地址限制。此项基于源码，未对外部服务作网络探测。

**修复要求**　生产环境默认拒绝未明确授权的内网目标。无法绑定解析结果的宿主应仅开放固定目标或受控出口，保留本地开发的显式例外。参见 [OWASP 的目的地白名单建议](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html)。

## 原场景通过后发现的关联回归

- **P1 · #06 停用会删除历史消息。** [配置更新](../packages/persistence/src/integrations.ts#L875)将 enabled=false 视为目标变更，随后[删除该来源全部收件箱记录](../packages/persistence/src/integrations.ts#L966)。只把测试连接从启用改为停用，原 1 条 critical 记录即消失。建议将暂停、换源和清除历史分开处理，保留已读和归档事件。
- **P2 · #11 被拒的旧结果仍作为成功响应返回。** 在两个独立 SQLite 连接上，较新的在线节点 new 正确保存在数据库，未创建旧告警。但较早发起、较晚提交的请求仍返回旧节点 old。[拒绝分支](../packages/persistence/src/integrations.ts#L1520)只重新获取连接元数据，[调用方](../packages/persistence/src/integrations.ts#L1669)仍拼入本轮未提交的快照，[路由](../apps/api/src/integrations.ts#L145)直接返回。建议显式标记过期或返回 409，若需返回快照则读取同一已提交版本。

## 验证记录与边界

- Node 22.22.3、pnpm 11.5.2。类型检查、196 项单元测试、62 项本地 D1 集成测试、18 项后台任务测试均通过，共 276 项。Web、Worker dry-run、Node 三端构建及提交差异空白检查通过。Web 构建仍有超过 500 kB 的分块提示。
- 本轮重跑了[新增单测](../tests/unit/review-round2-regressions.test.ts)及[新增集成测试](../tests/integration/review-round2-d1.test.ts)。另执行 11 个临时 SQLite/模拟连接器实验和 Chromium 表单、直连、降级场景。临时实验包括确认缺陷的观察项，未计入 276 项通过数。
- 未部署 Worker、修改真实数据库、调用线上管理接口或变更相邻仓库。本次只新增复验报告，尚未修复上述问题。
