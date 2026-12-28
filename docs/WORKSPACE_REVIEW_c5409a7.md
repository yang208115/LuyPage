# LuyPage 修复复验 · c5409a7

**#11 通过，0011 表结构接管校验通过，#10 部分通过。** [上轮报告](WORKSPACE_REVIEW_2660b00.md)的六组 CI 场景在新版库中全部通过。但旧库已有未恢复告警时，升级仍会出现误消警。建议先修复存量告警衔接，再签收升级。

## P1 · #10　升级前的失败记录可能被无关工作流关闭

[0011](../packages/persistence/migrations/0011_github_workflow_failures.sql#L5)创建空表。[旧快照兼容逻辑](../packages/persistence/src/integrations.ts#L3243)只在当前分支没有持久化失败项时，按名称把旧失败放入内存 Map。它没有把旧失败写入新表，也没有记录原运行编号。因而存在三种丢失途径。

- [暂停会清除快照](../packages/persistence/src/integrations.ts#L965)，下次轮询没有依据恢复旧失败。
- 其他工作流失败写入新表后，下一轮不再读取旧失败。
- [同名成功运行会删除临时旧记录](../packages/persistence/src/integrations.ts#L3473)，没有验证运行顺序和工作流身份。

**复现**　在隔离的本地 D1 初始化前 10 个迁移，使用 `2660b00` 的同步实现为六个独立账号分别生成真实格式的旧快照和 warning。每个账号的同一仓库 main 分支都有名为 CI 的工作流 A（workflow_id 100）在运行 500 失败，链接以 `/actions/runs/500` 结尾。确认新表尚不存在，再应用 0011，用 `c5409a7` 继续同步。B 的 workflow_id 为 101，名称为 Docs。下表每行使用独立账号。

| 升级后操作 | 实际 | 预期 |
| --- | --- | --- |
| 暂停并重新启用，仅 B 成功 | resolved | warning |
| 仅 B 失败，下一轮仅 B 成功 | resolved | warning |
| A 的 500 仍在重跑，同页 499 为成功 | resolved | warning |
| 同名工作流 103 成功，A 不在本页 | resolved | warning |
| 仅 B 成功，未暂停 | warning | warning |
| A 在运行 504 成功 | resolved | resolved |

文件型 SQLite 也复现了暂停、部分恢复和旧运行误消警。即使先成功同步一次无关的 Docs，再暂停并重新启用，原告警仍会在下一次 Docs 成功时关闭。

**建议**　在首次可能清空快照之前，将未恢复的旧失败独立持久化。优先用旧链接中的运行 ID 和可信上游的运行详情确认工作流 ID。缺乏可靠映射时保留待确认记录，避免按显示名猜测恢复。每次对账都合并尚未映射的旧失败和新版失败，直至分别确认恢复。补充上述先写旧数据再升级的测试。

### 关联边界　无法比较先后的成功记录

[运行顺序判断](../packages/persistence/src/integrations.ts#L2930)在没有可比较的编号和时间时也返回 true。独立 SQLite 实验在新版库中先写 A 的失败运行 500，再返回同一 workflow_id 的 success，但省略运行 id 和时间。告警变为 resolved。建议已知失败编号或时间时，缺少可比较证据的成功响应应保留原状态并标记数据不完整。此项使用模拟缺字段响应，未对线上 GitHub 的返回频率作判断。

## 已通过的检查

- **#10 新版记录**　[六组原场景](../tests/integration/review-round2-d1.test.ts#L1050)全部通过。额外使用文件型 SQLite，每次同步后关闭再重开，复验同名不同 ID、两个失败仅恢复一个、运行中后仅 Docs 成功、暂停恢复、无关工作流跳过、原失败先跳过后成功，结果均符合预期。已存运行 500 时，同页 499 的成功不会消警。同一 ID 改名后的更新成功记录可正常消警。
- **#11 过期请求**　[失败写回](../packages/persistence/src/integrations.ts#L1598)与成功写回均把过期条件映射为 409。D1 覆盖配置改版及同版本新请求抢先提交，旧请求遇到上游 503 均返回 `409 SYNC_SUPERSEDED`，有效请求遇到同一错误仍返回 `502 UPSTREAM_SYNC_FAILED`。另用 SQLite 延迟旧同步，分别返回成功与错误，均未覆盖新状态，两项未恢复失败记录都保留。[工作流写入与消息对账](../packages/persistence/src/integrations.ts#L1790)同批提交。
- **0011 结构接管**　[校验器](../apps/api/src/node/sqlite-d1.ts#L843)检查列名、四列联合主键和指向 users(id) 的级联外键。无历史、已有 _luypage_migrations、已有 d1_migrations 三种 SQLite 历史状态各测正常、缺外键、主键错误、缺列、删除规则错误，共 15 组均符合预期。历史表场景用 SQLite 模拟，迁移数据验证另在本地 D1 执行。

## 验证范围

- 基线为 `2660b00..c5409a72e552d6d8c6613ed648ed0c9f276913f4`，共 8 个文件。在独立 git archive 副本使用 Node 22.22.3 和 pnpm 11.5.2，原始套件一次通过 279/279，包括 197 项单测、64 项 D1 集成与 18 项后台测试。类型检查、Web、Worker dry-run、Node 构建和提交差异空白检查通过。Web 构建仍提示分块超过 500 kB。
- 第二份副本的额外实验中，SQLite 31 项有 26 项符合预期，4 项旧告警衔接和 1 项缺少时间顺序证据未通过。本地 D1 升级的 6 组独立场景中 4 组未通过，详见上表。额外实验不计入仓库测试数。
- 本轮仅新增复验报告。未改动业务代码和仓库测试，未连接真实上游或修改线上数据库。此前的 LuyCA、NekOps 部署联调仍在本轮范围之外。
