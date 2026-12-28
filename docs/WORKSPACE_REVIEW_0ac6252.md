# LuyPage 告警迁移复验 · 0ac6252

**[上轮报告](WORKSPACE_REVIEW_efe3691.md)要求的四组负例与两组有效重跑正例全部通过。** 旧 0011 迁移历史得以保留，0012 重复执行结果一致，列表和详情的编号、分支校验符合预期。但已解决告警在迁移后首次同步仍可能被旧快照重新打开。建议修复这一处后再签收“已解决告警不会复活”。

## P1 · 首次同步会把旧失败快照重新写回

**适用条件**　同一仓库的 GitHub 消息已是 resolved，旧快照仍显示 CI 失败，失败表为空。这是本次新增的[文件库用例](../tests/unit/review-round2-regressions.test.ts#L1986)和 [D1 用例](../tests/integration/review-round2-d1.test.ts#L2027)都构造的状态。两者都检查了迁移后的空集合，未对这个账号继续同步。

**复现**　在临时副本中，紧接 D1 测试的 `expect(await keysFor(uResolvedOld11)).toEqual([])` 加入下列步骤。迁移后消息确实为 resolved。首次同步仅返回另一工作流 Docs 的成功运行，旧运行 500 详情返回 404，没有新的失败证据。

```ts
expect(await getSeverity(uResolvedOld11)).toBe('resolved');
listRuns = [{
  id: 501, workflow_id: 101, name: 'Docs', head_branch: 'main',
  status: 'completed', conclusion: 'success',
}];
detail500Payload = null;
await callOwnerJson(uResolvedOld11, '/integrations/connections/github/sync', 'POST', {});
expect(await getSeverity(uResolvedOld11)).toBe('resolved');
expect(await keysFor(uResolvedOld11)).toEqual([]);
```

| 核对点 | 消息状态 | 持久化失败集合 |
| --- | --- | --- |
| 刚执行完 0012 | resolved | 空 |
| 首次同步后实际结果 | warning | legacy:run:500 |
| 首次同步后预期结果 | resolved | 空 |

文件型 SQLite、独立本地 D1 和上述扩展的 D1 路由测试均复现。没有证据表明生产数据已受影响。

**原因**　[0012 回填](../packages/persistence/migrations/0012_backfill_legacy_github_ci_failures.sql#L75)和[配置变更前的回填](../packages/persistence/src/integrations.ts#L1038)已排除 resolved。[同步阶段的旧快照兜底](../packages/persistence/src/integrations.ts#L3389)仅判断失败集合为空、旧快照失败和分支相同。它重新生成 legacy 记录。详情不可用时，这条记录被保留并[生成告警](../packages/persistence/src/integrations.ts#L3825)，[收件箱更新](../packages/persistence/src/integrations.ts#L1377)还会清空已读与归档标记。

**建议**　只在从旧快照重建失败集合时排除同一 owner、来源和仓库已经解决的事件。若所有受支持的库都已执行 0012，也可移除这条重复兜底。保留正常处理新失败的能力。补测上例后，再让同一工作流明确返回更新的失败运行，确认仍能发出新告警。

## 复验通过的项目

使用 2660b00 的同步代码在 0010 生成旧告警，再执行从 c5409a7 提取的原始空表版 0011，最后升级到 0ac6252。以下项目均在文件型 SQLite 和本地 D1 中完成，外部服务响应由本机模拟。

- 两端都保留旧 0011 登记，追加 0012。迁移器再次运行后，直接重放 0012 的 SQL，按全部字段比对失败表内容保持一致。已确认的 id:100 未被覆盖或复制。已解决事件在迁移本身没有被回填。
- 本地开发 D1 的迁移历史经只读检查，同时存在 0011 和 0012 的记录。本次没有向该库写入数据。
- [列表核验](../packages/persistence/src/integrations.ts#L3526)与[详情核验](../packages/persistence/src/integrations.ts#L3547)均匹配具体数值编号和分支。[补入已核实的详情](../packages/persistence/src/integrations.ts#L3614)后，走[统一恢复顺序判断](../packages/persistence/src/integrations.ts#L3731)。

| 场景 | 双端实测 |
| --- | --- |
| 旧 0011 已登记，暂停后仅有收件箱消息，再启用后仅 Docs 成功 | 0012 回填成功，保留 warning |
| 运行详情成功但缺编号和时间 | 保留 legacy:run:500 与 warning，连接 degraded，子集 partial |
| 运行详情编号一致但分支为 feature | 同上 |
| 列表同编号为 feature，详情为 main 上的失败 | 查询一次详情，保留 id:100 与 warning |
| 页外详情确认同运行、同分支重跑成功 | resolved，失败集合为空 |
| 列表直接确认同运行、同分支重跑成功 | 无需查详情，resolved，失败集合为空 |

另测错误编号、字符串编号、缺分支、旧成功运行、较新失败优先于旧详情成功、已确认失败遇到无关成功和详情 404，结果均符合预期。

## 验证范围

- 基线为 efe3691 至 0ac62529b8a947545550c667e458333bc0f2a660。Node 22.22.3、pnpm 11.5.2。原始归档副本中 199 项单测、66 项 D1 集成、18 项后台测试一次通过，共 283 项。类型检查、Web 构建、Worker dry-run、Node 构建和差异空白检查通过。Web 构建仍有分块超过 500 kB 的提示。
- 第二份归档副本中，SQLite 和 D1 各运行 14 组额外场景，每端 13 组通过，1 组出现相同的已解决告警重开问题。额外实验及扩展的路由测试未计入原始套件。
- 本次只新增复验报告，没有修改仓库业务代码或测试，未连接生产服务。
