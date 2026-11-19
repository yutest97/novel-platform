# Trae 任务卡：C1-D-D-D-C-REV-01 执行遥测运行时校验

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/tasks/C1-D-D-D-C-continuity-review-execution-telemetry.md`
4. 读取 `packages/workflow/src/novel/continuity-review-execution.ts`
5. 读取 `packages/workflow/test/novel-continuity-review-execution.test.ts`
6. 读取本卡「复审失败事实」

代码基线：`5afe80c`。执行方：Trae。工作区除 `.tmp/` 外必须干净；
未得到用户明确要求，不推送远端。完成后把 `docs/automation/CURRENT.json` 的
`taskId` / `card` 切到本卡，状态写 `ready_for_review`，`baseCommit` 写
`5afe80c`，`traeCommit` 写真实实现提交哈希，并随实现一起本地提交。

本卡只修 Continuity review 成功遥测的运行时校验与安全对象重建。
不改 Provider / Agent 调用、生命周期、completion / fail、retry 策略、
公开类型、数据库或 Worker / API / UI，无 migration。

## 复审失败事实

当前成功返回：

```text
return { ...record, usage: result.usage, latencyMs: result.latencyMs };
```

Provider 返回值被直接展开，没有运行时校验。Codex 探针让 Provider 返回：

```text
usage = {
  promptTokens: -1,
  completionTokens: 1.5,
  prompt: "must-not-leak"
}
latencyMs = NaN
```

当前实现仍返回 `succeeded`，负数和 NaN 进入执行结果，额外 `prompt` 字段
也随 usage 展开进入 DTO。这违反 C1-D-D-D-C 的明确要求。

## 必须修复

在 `runNovelContinuity` 成功后、调用 completion 前增加运行时校验：

1. `usage` 必须是非 null 对象；
2. `promptTokens` 与 `completionTokens` 必须是非负安全整数；
3. `latencyMs` 必须是非负安全整数；
4. 拒绝 `NaN` / `Infinity` / 小数 / 负数 / 缺失 / 错误类型；
5. 校验后必须创建新对象：

```text
{
  promptTokens: result.usage.promptTokens,
  completionTokens: result.usage.completionTokens
}
```

禁止把原 `usage` 对象直接展开或返回，确保任意额外字段都被丢弃。

建议抽取内部纯函数，例如：

```text
sanitizeNovelContinuityExecutionTelemetry(result)
```

返回精确 `{ usage, latencyMs }`，便于独立边界测试。

## 非法遥测路径

遥测校验必须位于 Provider 调用的现有 try / catch 范围内。非法时：

1. 抛 `ModelProviderError('MODEL_INVALID_RESPONSE', 固定安全文案)`；
2. 不把原始 usage、额外字段或底层对象放进 message / callMetadata；
3. 走现有失败路径：当前 running attempt → `failed`，
   `error_code='MODEL_INVALID_RESPONSE'`，无 issue，清空租约；
4. 原样重抛该安全 `MODEL_INVALID_RESPONSE` 错误；
5. fail fence 丢失仍优先 `NOVEL_RUN_LEASE_LOST`；
6. new run 与显式 retry 必须共用同一路径。

合法边界包括 `promptTokens=0`、`completionTokens=0`、`latencyMs=0`。

## 成功 DTO

成功结果必须满足：

```text
usage = { promptTokens: nonNegativeSafeInteger,
          completionTokens: nonNegativeSafeInteger }
latencyMs = nonNegativeSafeInteger
```

`usage` 恰好只有这两个字段；provider / model 仍取实际 `result` 身份。
terminal / busy / retry_required 仍不得包含 `usage` / `latencyMs`。

## 测试

扩展现有 `novel-continuity-review-execution.test.ts`，至少新增 8 条：

1. 负 `promptTokens / completionTokens` → failed `MODEL_INVALID_RESPONSE`；
2. 小数 completionTokens → 同上；
3. `NaN` / `Infinity` token → 同上；
4. 负 / 小数 / `NaN` / `Infinity` latencyMs → 同上；
5. `usage=null` / 非对象 / 缺字段 → 同上且不抛原生 TypeError；
6. usage 携带额外 `prompt` / messages 字段时，合法成功结果只含两个 token 字段；
7. 合法 0 值可 succeeded；
8. 显式 retry attempt N+1 上同样校验，非法时该 attempt failed、无 issue；
9. 非法遥测 DB 行只含固定 `MODEL_INVALID_RESPONSE`，无原始 usage / 额外字段；
10. 现有 execution 31 条、start/completion 16 条、lifecycle 22 条全回归。

灵敏度至少三项，恢复后全绿：

1. 删除 token 非负整数校验 → 负 token 用例失败；
2. 删除 latency 校验 → NaN latency 用例失败；
3. 恢复 `{ ...result.usage }` 原对象返回 → 额外字段泄漏用例失败。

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

基线：workflow **1222**、全量 **2448**、九段 E2E **261**、空库
**25 migrations / 35 tables / 40 triggers / 121 CHECK**。

本卡只增加服务与测试，迁移 / 表 / 触发器 / CHECK 必须不变。

## 文档

更新 `docs/03`、`docs/04`、`docs/07`、`docs/08`、`docs/09`。
新增验收编号从 `AT-WF-665` 开始。

## 不做

- 改变 Provider / Agent 输出结构；
- 改变 terminal / busy / retry_required 或 retry 策略；
- 改写 completion / fail / lifecycle / database；
- Worker / 任务入队 / `llm_call_logs` / task_contexts；
- HTTP API / UI / Coordinator / Runtime / ToolWorkflow；
- 新 migration / 表 / 列、放宽数据库约束；
- RAG / 图谱；
- 推送远端。

## 交付

本地提交，不推送。汇报提交号、HEAD、工作区、遥测校验规则、安全对象重建、
非法遥测 failed 路径、new / retry 一致、新增测试数、九段 E2E、空库计数、
静态检查、build、三项灵敏度与未做项。
