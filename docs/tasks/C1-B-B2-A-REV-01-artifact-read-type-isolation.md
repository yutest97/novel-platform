# Trae 任务卡：C1-B-B2-A-REV-01 Artifact 读取类型隔离

## 开始前

读取：

1. `AGENTS.md`
2. `docs/09-project-memory.md`
3. `docs/07-master-roadmap.md`
4. `docs/tasks/C1-B-B2-A-characters-artifact-agent.md`
5. 本卡

基线：`2caecdc C1-B-B2-A: 实现 Characters artifact 与 Agent`。
执行方：Trae。工作区除 `.tmp/` 外必须干净；未得到用户明确要求，不推送远端。

## 复审结论

`2caecdc` 首次复审不通过。Characters Agent、migration、依赖门禁、服务主流程、
1420 单测、静态检查和构建主体均通过，但 artifact read-by-id 存在真实类型混淆：

```text
readCharactersArtifact(authorId, runId, artifactId)
```

只按 `artifactId + runId + authorId` 查询，没有限定
`artifact_type = 'characters'`。我已在真实 PostgreSQL 中复现：传入同一 run 的
World artifactId，函数成功返回：

```json
{
  "accepted": true,
  "schemaVersion": "world@1.0.0",
  "contentKeys": [
    "history",
    "factions",
    "overview",
    "coreRules",
    "locations",
    "constraints",
    "openQuestions"
  ]
}
```

即 World content 被 cast 成 `NovelCharactersArtifactView.content`。这违反了：

- typed reader 必须只返回对应 artifact 类型；
- 错误类型 / 随机 id 应统一 `NOVEL_ARTIFACT_NOT_FOUND`；
- 后续 API 不得依赖运行时的“调用方不会传错 id”假设。

同类根因还存在于已有 `readConceptArtifact`：传入 World artifactId 会返回
`schemaVersion = world@1.0.0` 的 Concept view。`readWorldArtifact` 传 Concept id
虽会因缺少依赖字段报错，但错误码也不是统一 404。

## 根因

三个 read-by-id 入口都只查询：

```text
id + run_id + author_id
```

没有把期望的 `artifact_type` 加进数据库条件，也没有校验返回 revision 的
`schema_version` / `source_agent` 与 reader 类型一致。

## 目标

一次性收口 Concept / World / Characters 三个 read-by-id 的类型隔离：

```text
readConceptArtifact      → WHERE artifact_type = 'concept'
readWorldArtifact        → WHERE artifact_type = 'world'
readCharactersArtifact   → WHERE artifact_type = 'characters'
```

要求：

- 相同 run / author，但传入其它 artifact type 的 id → 404
  `NOVEL_ARTIFACT_NOT_FOUND`；
- 随机 id、跨 run、跨作者继续统一 404；
- 正确类型读取行为、字段、状态、decision、依赖信息保持不变；
- `readConceptArtifactByRun` / `readWorldArtifactByRun` /
  `readCharactersArtifactByRun` 既有按类型过滤不得回归；
- 可在 generic read helper 中增加 expected artifact type，但不得把类型判断
  留给调用方或 TypeScript cast；
- 不需要新增 migration。

## 测试要求

在真实 PostgreSQL 中补直接服务测试：

1. 同一 run 的 World id 传给 `readCharactersArtifact` → 404；
2. 同一 run 的 Concept id 传给 `readCharactersArtifact` → 404；
3. 同一 run 的 World id 传给 `readConceptArtifact` → 404；
4. 同一 run 的 Character / Concept id 传给 `readWorldArtifact` → 404；
5. 三种正确类型读取仍返回各自 schema / content；
6. 跨作者、跨 run、随机 id 继续 404；
7. by-run readers 继续只返回本类型；
8. 不使用 `skip` / `fixme`，不降低既有用例数。

建议测试位置：

- `novel-concept-service.test.ts`
- `novel-world-service.test.ts`
- `novel-characters-service.test.ts`

## 灵敏度

至少做一次：

- 临时删除 Characters read 的 `artifact_type` 条件 →
  World / Concept id 错误类型用例失败；
- 恢复后相关测试全绿。

如同步修正三个 reader，也应分别验证 Concept / World 的错误类型用例。

## 文档

更新：

- `docs/03`：typed read-by-id 必须按 artifact_type 隔离；
- `docs/08`：Concept / World / Characters reader 契约；
- `docs/09`：B2-A 复审状态、下一步、测试数与风险；
- `docs/07`：B2-A 状态和历史行。

## 验证

```bash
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

- 浏览器 E2E 回归现有 **182**；
- 空库保持 **18 migrations / 29 表 / 27 distinct 触发器 / 87 CHECK**；
- 全量检查重新全绿。

## 不做

- Coordinator / ToolWorkflow / HTTP API / UI；
- Character 业务 Schema 或依赖模型重构；
- Work 绑定、Plot / Outline、正式 Entity 写回；
- 新 migration；
- 推送远端。

## 交付

本地提交，不推送。汇报：

- 提交号、HEAD、工作区；
- 三个 typed reader 的修改；
- 错误类型、随机 id、跨作者 / run 与正确类型证据；
- 全量测试、E2E 回归、空库计数、静态检查与 build；
- 灵敏度；
- 未做项；
- 等待复审。
