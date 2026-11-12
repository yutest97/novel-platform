# Trae 任务卡：C1-B-D-D-A Work 绑定与 Story Bible 投影编排

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/07-master-roadmap.md`
4. 读取 `docs/tasks/C1-B-D-A-work-binding-core.md`
5. 读取 `docs/tasks/C1-B-D-B-story-bible-projection-core.md`
6. 读取 `packages/workflow/src/novel/work-binding-service.ts`
7. 读取 `packages/workflow/src/novel/story-bible-service.ts`
8. 读取现有 Work binding / Story Bible 真实 PostgreSQL 测试

代码基线：`a291bf1`（H-C-A REV-01）。
执行方：Trae。工作区除 `.tmp/` 外必须干净；未得到用户明确要求，不推送远端。
完成后把 `docs/automation/CURRENT.json` 的 `taskId` / `card` 切到本卡，
状态写 `ready_for_review`，`baseCommit` 写 `a291bf1`，`traeCommit` 写真实
实现提交哈希，并随实现一起本地提交。

本卡只增加现有两个正式服务的编排入口；不新增表 / 列 / migration，不做 HTTP API
或 UI，不写正式 Entity / WorkSetting / Chapter / 正文。

## 目标

新增服务函数，例如：

```text
initializeStoryBibleForRun(db, {
  authorId,
  runId,
  workId,
})
```

把以下正式流程串起来：

```text
bindNovelRunToWorkCore
→ projectStoryBibleV1
```

返回安全白名单：

```text
bindingId
bindingDeduplicated
storyBibleId
versionNo
versionDeduplicated
nodeCount
```

不返回 prompt / provider / model / raw response / lease / stateSummary / 正文。

## 语义

- 所有 author / run / work / approved Chapter Outline 校验继续由现有服务负责，
  编排层不得复制数据库约束或自行猜测；
- 首次绑定成功、首次投影成功：两个 deduplicated 均为 false；
- 同 run + work 重试：binding dedup，projection 同 digest dedup；
- 跨作者 / Work 不存在 / run 不完整 / approved Chapter Outline 缺失等沿用现有
  稳定错误码；
- binding 已存在但 projection 上次失败时，允许重试；不得删除 append-only binding；
- 任意失败不得返回部分成功 DTO；
- 不提供改绑、删除、自动采纳或正式 Entity 写回；
- `call_kind='tool'` 等既有遥测保持由底层服务负责，编排层不重复记。

## 失败与事务边界

绑定与投影现有服务各自管理事务，不允许为了本卡重写其锁序或把大事务强行嵌套。
必须明确：

- 绑定成功、投影失败时，binding 保留；
- retry 通过已存在的 binding 重新投影；
- 错误向上原样传播，不伪装成成功；
- 测试必须证明该失败不会产生 Story Bible 半成品；
- 不允许通过删除 binding 实现回滚。

## HTTP 映射预览

本卡不实现 API，但服务错误需保持未来 HTTP 可映射：

| 情况 | 稳定语义 |
| --- | --- |
| run 不存在 / 跨作者 | 现有 run 404 语义 |
| work 不存在 / 跨作者 | 现有 work 404 语义 |
| run 未完成 / 缺 approved chapter outline | 现有 409 |
| 已绑定其它 Work / Work 已绑定其它 run | 现有 409 |
| Story Bible 投影依赖非法 | 现有 dependency 409 |

不得新增与底层含义重叠的新错误码，除非确有必要并在测试中证明。

## 测试

新增至少 12 条真实 PostgreSQL 用例：

1. 首次绑定 + 投影成功；
2. 返回 DTO 严格白名单、nodeCount 正确；
3. 同 run + work 重试 binding dedup；
4. 同内容投影 dedup；
5. binding 已存在时重新投影；
6. run 不存在 / 跨作者；
7. Work 不存在 / 跨作者；
8. run 非 completed；
9. 缺 approved chapter_outline；
10. 改绑 / Work 复用冲突；
11. 投影依赖损坏时 binding 保留、无 Story Bible；
12. 修复依赖后使用同 binding retry 成功。

测试不得直接放宽约束；允许测试夹具按现有正式服务构造 approved 链。

## 灵敏度

1. 编排层跳过正式 binding 校验直接投影 → 无 binding 用例失败；
2. 投影失败后假装返回成功或回滚删除 binding → 失败重试 / 零半成品用例失败。

## 验证

```text
pnpm --filter @novel/workflow test
pnpm test
pnpm format:check
pnpm lint
pnpm typecheck
pnpm build
pnpm --filter @novel/web test:e2e
git diff --check
git show --check
```

必须：

- workflow 从 **868** 起，全量从 **2024** 起，不得减少；
- 七段既有 E2E **241** 回归；
- 无 migration，空库保持
  **24 migrations / 33 表 / 35 distinct 触发器 / 101 CHECK**；
- 不新增 HTTP / UI / Work 创建入口；
- 不写正式 Entity / WorkSetting / Chapter / 正文。

## 文档

更新 `docs/04` / `07` / `08` / `09` 的服务契约、DTO、测试数、风险与下一步。

## 不做

- HTTP API / UI；
- 新 migration / 表 / 列；
- 跨父拖拽 / 触摸手势；
- Work 自动创建；
- 正式 Entity / WorkSetting / Chapter / 正文；
- 版本 diff / 撤销 / 恢复；
- Coordinator / Runtime / ToolWorkflow；
- RAG / 图谱；
- 推送远端。

## 交付

本地提交，不推送。汇报提交号、HEAD、工作区、DTO、失败重试语义、全量测试、
七段 E2E、空库、静态检查、build、灵敏度与未做项。
