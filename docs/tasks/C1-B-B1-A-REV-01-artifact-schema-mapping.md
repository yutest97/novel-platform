# Trae 任务卡：C1-B-B1-A-REV-01 Artifact 类型与 Schema 绑定

## 开始前

读取：

1. `AGENTS.md`
2. `docs/09-project-memory.md`
3. `docs/07-master-roadmap.md`
4. `docs/tasks/C1-B-B1-A-worldbuilding-artifact-agent.md`
5. 本卡

基线：`0a1dce4 C1-B-B1-A: Worldbuilding artifact 与 Agent`。
执行方：Trae。工作区除 `.tmp/` 外必须干净；未得到用户明确要求，不推送远端。

## 复审结论

`0a1dce4` 本地复审不通过。主流程、World Agent、Mock、依赖门禁、事务 fence、
遥测、全量单测和构建均通过，但数据库约束存在一个阻塞的数据完整性漏洞：

```text
novel_artifact_revisions_schema_version_check
只检查 schema_version ∈ {concept@1.0.0, world@1.0.0}
没有检查 schema_version 必须与所属 novel_artifacts.artifact_type 一一对应
```

真实 PostgreSQL 已复现：

1. 创建 approved concept；
2. 通过服务层创建合法 world revision 1；
3. 直接在同一事务中为 world artifact 插入 revision 2，并记录合法 concept 依赖；
4. 错误地把 revision 2 的 `schema_version` 写成 `concept@1.0.0`；
5. 推进 `novel_artifacts.current_revision = 2`；
6. 事务**提交成功**。

结果是数据库可以产生 `artifact_type = world` 但当前 revision 为
`concept@1.0.0` 的候选。后续读取、批准或 Generation 工具可能把错误结构的 content
当作 world 候选；这违反了 B1-A「每种 artifact 使用对应严格 Schema」的数据域契约。

## 目标

在同一份**尚未推送**的 migration
`20261107120000_c1b_b1a_world_artifact/migration.sql` 内原地修复，不新增 migration。

扩展 `novel_artifact_revisions_guard`，在现有 append-only、approved 终态和
world approved concept 依赖检查之外，强制：

```text
artifact_type = 'concept' → schema_version = 'concept@1.0.0'
artifact_type = 'world'   → schema_version = 'world@1.0.0'
```

未知 artifact type 继续拒绝。不得放宽：

- `UNIQUE(run_id, artifact_type)`；
- revision / decision append-only；
- approved / rejected 与 decision 的延迟一致性；
- `current_revision = MAX(revision_no)`；
- world revision 的 approved concept / 同 run / 同 author / 当前 revision 依赖；
- concept revision 不得携带依赖。

## 测试要求

在真实 PostgreSQL 集成测试中补直接数据库断言，不能只通过服务层间接覆盖：

1. world artifact + `schema_version = 'concept@1.0.0'`：
   - 即使依赖是合法 approved concept；
   - INSERT revision 或推进 current revision 必须失败；
   - 事务回滚后 revision / current_revision 均不变。
2. concept artifact + `schema_version = 'world@1.0.0'` 必须失败。
3. 正确配对继续成功：
   - concept artifact + `concept@1.0.0`；
   - world artifact + 合法依赖 + `world@1.0.0`。
4. 现有 B1-A 测试全部通过，不降低用例数量，不使用 `skip` / `fixme`。

建议新增在 `packages/workflow/test/novel-world-service.test.ts` 的
「world artifact 数据约束」分组。

## 文档要求

修复后同步：

- `docs/03`：明确 schema_version 与 artifact_type 必须一一对应；
- `docs/04`：更新 AT-WF-221，加入错误配对拒绝；
- `docs/08`：更新 revision guard 契约；
- `docs/09`：更新 B1-A 修复状态、当前下一步、灵敏度与风险；
- `docs/07`：更新 B1-A 状态和历史行。

## 验证

```bash
pnpm --filter @novel/db generate
pnpm --filter @novel/db test
pnpm --filter @novel/workflow test
pnpm test
pnpm format:check
pnpm lint
pnpm typecheck
pnpm build
git diff --check
git show --check
```

必须：

- 全新空库执行全部 migrations；
- 记录 migrations / 表 / distinct 触发器 / CHECK 数量；
- 跑必要的浏览器 E2E 回归；
- 至少做一次灵敏度验证：删除 type ↔ schema 交叉检查后，两条错误配对用例必须失败；
- 恢复后相关测试与全量检查重新全绿。

## 不做

- Coordinator / HTTP API / UI / E2E 新功能；
- Character / Plot / Outline；
- Work 绑定；
- 正式 WorldSetting / Entity 写回；
- RAG / 图谱；
- 推送远端。

## 交付

本地提交，不推送。汇报：

- 提交号、HEAD、工作区；
- migration 原地修复内容；
- 两条错误配对与两条正确配对证据；
- 全量测试、空库 migration、静态检查、build、E2E 回归；
- 灵敏度验证；
- 未做项；
- 等待复审。
