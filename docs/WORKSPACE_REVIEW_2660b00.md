# LuyPage 修复复验 · 2660b00

**两个 P0 的原复现均已通过。建议暂缓签收完整工作台。** 本轮核对[上轮报告](WORKSPACE_REVIEW_a7c2f06.md)指定的 7 个编号。5 项通过，#10 和 #11 仍有可复现的差异。另有真实上游授权和浏览器跨域联调尚未验收，独立于本次代码修复。

审查基线为 `a7c2f06..2660b0069887254a97d7c5873d106dac899778dd`，共 13 个文件。使用两个 git archive 副本，一个运行原始套件，另一个做额外实验。测试数据、凭据和证书均为临时生成，未连接真实上游。

## 剩余问题

### P1 · #10　GitHub Actions 仍会误消警或无法消警

[当前轮次按 workflow_id 分组](../packages/persistence/src/integrations.ts#L3134)，但[跨轮次只记住一个失败工作流的名称](../packages/persistence/src/integrations.ts#L3162)，且依赖上一份快照的状态恰好为 failure。[告警键只包含仓库名](../packages/persistence/src/integrations.ts#L3245)。因此，另一个工作流可能关闭原有告警。在相反方向，[任意无明确结论的工作流](../packages/persistence/src/integrations.ts#L3182)还会阻止已恢复的 CI 消警。

以下各行独立运行，均使用同一仓库和默认分支。A、B 代表不同的 workflow_id。各轮只列出本次响应中可见的运行，未出现的工作流没有恢复证据。

| 模拟上游按时间先后返回的运行 | 实际结果 | 预期 |
| --- | --- | --- |
| A 失败 → 同名 B 成功，A 未返回 | resolved | warning |
| A 和 B 都失败 → 只有 A 成功 | resolved | warning |
| A 失败 → A 运行中 → 只有 Docs 成功 | resolved | warning |
| A 失败 → 暂停再启用连接 → 只有 Docs 成功 | resolved | warning |
| A 失败 → A 成功且从未失败的 Docs 跳过 | warning | resolved |
| 对照组，A 失败 → A 跳过且 Docs 成功 → A 成功 | warning → warning → resolved | 符合预期 |

**复现与修复建议**　在本地 D1 中复用[已有夹具](../tests/integration/review-round2-d1.test.ts#L858)，第一轮工作流 101 名为 CI 且失败。第二轮返回 30 条名为 CI、ID 为 102 的成功运行，覆盖当前查询页。原告警从 warning 变为 resolved。建议独立于可失效快照保存每个仓库、分支、workflow_id 的未恢复失败集合。只用同一工作流更新的明确成功记录移除对应失败，且仅在集合清空后关闭仓库告警。缺页、运行中、跳过和无关工作流不应改变其他失败的状态。

### P2 · #11　过期同步在上游失败时仍返回 502

[成功写回路径](../packages/persistence/src/integrations.ts#L1539)已将事务条件失配转为 409。旧请求自身失败时，[失败写回路径](../packages/persistence/src/integrations.ts#L1587)遇到相同冲突直接返回，随后[外层错误处理](../packages/persistence/src/integrations.ts#L1800)将旧上游错误映射为 502。

本地 D1 单独修改[原并发夹具](../tests/integration/review-round2-d1.test.ts#L83)的首轮 overview 响应为 503。保持 nodes 等待，保存 v2 后释放 v1。实际收到 `502 UPSTREAM_SYNC_FAILED`，期望为 `409 SYNC_SUPERSEDED`。另以 SQLite 先提交新同步再释放旧错误，已提交状态仍为 ok。**数据库未被旧请求覆盖，差异限于返回语义。** 建议失败写回遇到过期条件时抛出同一 409，保留当前有效请求真正失败时的 502。

## 已通过的场景

| 编号 | 复验结果 |
| --- | --- |
| P0 · #20 | [启动流程](../apps/api/src/node/server.ts#L333)在迁移后、轮换和清理前先做[只读解密检查](../packages/persistence/src/crypto-vault.ts#L365)。误配后拒绝启动，恢复旧密钥可正常使用。另测混合密钥与完整行比对，见下文。 |
| P0 · #01 | [表单预检](../apps/web/src/ServiceConnectionSettings.tsx#L134)及[概览状态传递](../apps/web/src/ServiceConnectionSettings.tsx#L970)通过 9 组 Chromium 组合。启动函数和[环境变量入口](../apps/api/src/node/server.ts#L648)均拒绝挂载证书却缺独立 ID 的配置。缺 KeyUsage 的证书负例通过。 |
| P1 · #13 | [外键定义比对](../apps/api/src/node/sqlite-d1.ts#L225)和[约束检查](../apps/api/src/node/sqlite-d1.ts#L295)已生效。缺少 guard CHECK、缺快照外键的无历史库均拒绝接管且未登记迁移。带快照的正常 0009 库升级到 0010 后外键检查为空，快照保留。 |
| P1 · #07 | [Node 连接时校验](../apps/api/src/node/mtls-transport.ts#L55)默认开启，生产空名单拒绝私网和回环。非固定官方端点的 [Fetch 请求](../packages/persistence/src/integrations.ts#L163)需要匹配配置名单。已核查空名单、非授权内网解析、官方域名限制和显式允许回环的回归。 |
| P1 · #06 | [暂停和换源已分开处理](../packages/persistence/src/integrations.ts#L983)。只停用时未读 critical 消息仍在。改源保留已读或归档历史，会删除未读且未归档的旧来源消息。 |

#10 的重复节点、未知状态、跳过或中性 CI 的原始用例均通过。#11 的正常迟到结果在双 SQLite 连接和 D1 中都返回 409，新结果保持不变。

### 凭据恢复实验

用主密钥 A 创建带快照及索引的连接，单独改为 B 后启动报 `VAULT_MASTER_KEY_MISMATCH`，恢复 A 可再次同步。补充一组混合库，连接用 A 加密，AI 设置用 B 加密。分别只配 A、只配 B，均拒绝启动。失败前后逐行比较连接、AI 设置、快照、索引和收件箱，五张表内容完全相同。再以 A 为当前密钥、B 为旧密钥启动完成轮换，移除 B 后仍能读回正确的测试 AI Key。此结论针对业务数据，启动预检前仍会先执行数据库迁移。

### 浏览器发送前预检

Chromium 使用该提交的 Web 和 Node 构建产物，在设置页选择手动 mTLS。由浏览器测试层拦截连接器保存请求，下表为发起的 PUT 数量。所有阻止提交的场景均检查到私钥框已清空。唯一允许的请求在本机截获，未实际上传凭据。

| 概览响应 | admin | 非绑定 workload | 绑定 workload |
| --- | --- | --- | --- |
| 200 且策略完整 | 0 | 0 | 1 |
| 200 但缺策略 | 0 | 0 | 0 |
| 503 | 0 | 0 | 0 |

## 测试与范围

- Node 22.22.3、pnpm 11.5.2。类型检查、Web 构建、Worker dry-run、Node 构建、提交差异空白检查均通过。Web 仍有分块体积提示。
- 仓库套件首轮通过 277/278。197 项单测和 18 项后台测试全部通过，D1 通过 62/63。[5000 条布局用例](../tests/integration/core.test.ts#L267)首次用时 31.49 秒，超过 30 秒。未调整超时，单独复跑通过，用例阶段 28.39 秒。所有原用例均有通过记录，整套首次运行仍存在超时。
- 仓库套件之外，在临时副本中执行 19 项 SQLite 及配置实验，13 项通过，6 项差异对应上述 5 种 CI 场景和 1 种过期错误。再以本地 D1 路由重现同名工作流和过期错误两例。额外实验未计入仓库套件。
- [上游集成指南](UPSTREAM_INTEGRATION.md)仍是上线依赖。相邻 LuyCA 的 `internal/server/server.go:236,264–268` 和 NekOps 的 `apps/server/src/modules/auth/mtls.middleware.ts:78–90` 仍要求管理接口具备 admin 角色。未验证部署层是否已有只读授权、跨域及审计配合。本次未修改业务代码、测试文件或相邻仓库，未部署到生产。
