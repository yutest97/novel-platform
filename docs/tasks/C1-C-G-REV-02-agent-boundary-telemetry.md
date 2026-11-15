# Trae 任务卡：C1-C-G-REV-02 将模型计量移到完整 Agent 校验边界

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/tasks/C1-C-G-REV-01-c1-worker-telemetry-context.md`
4. 读取 `packages/workflow/src/chapter/c1-telemetry.ts`
5. 读取 `packages/workflow/src/novel/chapter-composer-service.ts`
6. 读取 `packages/workflow/src/novel/writer-input-service.ts`
7. 读取 `packages/workflow/src/agent.ts` 的 AgentRunner / AgentOutputInvalidError
8. 读取 `packages/workflow/test/chapter-workflow-c1.test.ts`

代码基线：`2d649b4`。执行方：Trae。工作区除 `.tmp/` 外必须干净；
未得到用户明确要求，不推送远端。完成后把 `docs/automation/CURRENT.json` 的
`taskId` / `card` 切到本卡，状态写 `ready_for_review`，`baseCommit` 写
`2d649b4`，`traeCommit` 写真实实现提交哈希，并随实现一起本地提交。

本卡只修 C1 `llm_call_logs` 的 success / failure 判定边界；已修复的 C1
task_contexts、路由、合同、候选、Reviewer 入队业务保持不变，无 migration。

## 复审失败事实

当前 `withLlmCallTelemetry` 包装的是 Provider.generateJson：

1. Provider 返回原始 JSON；
2. 包装器立即写 `success=true`；
3. 此后 AgentRunner 才做 JSON / Schema / 语义校验；
4. Composer / Writer 服务之后还可能执行 `prepareDraftText` 等业务校验。

如果第 3 / 4 步失败，任务实际以 `AGENT_OUTPUT_INVALID` 失败，但
`llm_call_logs` 已经是成功。

复审实验：

- Composer Provider 返回 `{ invalid: true }`；
- 任务实际失败，错误码 `AGENT_OUTPUT_INVALID`；
- 日志实际为 `success=true`、`errorCode=null`。

同类路径还包括：

- Composer 输出 Schema 通过、语义校验失败；
- Writer 文本过短 / 超长，`prepareDraftText` 失败；
- 其他 AgentRunner 返回后、业务 accepted 前的校验失败。

## 必须修复

1. 计量边界必须是“一次完整 Agent 调用 + 该 Agent 的业务 accepted 校验”，
   不是裸 Provider 返回；
2. 只有 AgentRunner 与对应服务校验都成功后才写 `success=true`；
3. `AgentOutputInvalidError`、业务 `AGENT_OUTPUT_INVALID`、Provider error 都写
   `success=false` 和稳定 errorCode；
4. 失败保留 `callMetadata` 中的 provider / model / usage / latency；
   无 metadata 时 usage 0、latency 可用本地测量；
5. 每次实际 Provider 调用仍恰好一条日志，不能 Provider 包装与服务回调重复写；
6. Agent 输入校验在 Provider 前失败时没有实际调用，不写日志；
7. 已有合同 / 候选 Provider 0 次时仍不新增日志；
8. stage、安全字段、C1 task_contexts 与 legacy 行为保持 REV-01 已通过状态。

推荐在 Composer / Writer 内部 service 外层接受 telemetry callback，或用能包住
“AgentRunner + 业务校验”的内部执行函数；不要再把 Provider 层 success 当成
最终成功。

## 测试

现有 24 条保留，并新增至少 6 条：

1. 合法 Composer + Writer → 2 条 success 日志，无重复；
2. Composer JSON / Schema 无效 → 1 条 failure，errorCode `AGENT_OUTPUT_INVALID`；
3. Composer Schema 有效但语义无效 → 1 条 failure；
4. Writer 输出过短 → Composer success + Writer failure，errorCode
   `AGENT_OUTPUT_INVALID`，无 candidate / review；
5. Writer 输出超长 → 同上；
6. Agent 输入在 Provider 前失败 → Provider 0 次且 0 条日志；
7. Provider 抛错 / 超时仍 1 条 failure，usage metadata 保留；
8. 重试每次实际调用各一条，不重复、不遗漏。

## 灵敏度

1. 恢复 Provider 层提前 success → Schema / 语义 / 过短 / 超长用例失败；
2. 删除 AgentOutputInvalidError 的 failure 日志 → 对应用例失败；
3. telemetry 同时写 Provider 与服务边界 → 日志数量用例失败。

恢复后目标测试全绿。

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

- workflow 从 **1014** 起，全量从 **2239** 起；
- 八段 E2E **251** 回归；
- 无 migration，空库 **24 / 33 / 35 / 101**；
- 不新增 API / UI / Coordinator / ToolWorkflow。

## 文档

更新 `docs/04` / `07` / `08` / `09` 的失败根因、计量边界、测试与下一步。

## 不做

- 改路由、合同、candidate、Reviewer 或 task_contexts 业务；
- Coordinator / ToolWorkflow / HTTP API / UI；
- 正式版本 / Reviser / Entity / Story Bible 写回；
- migration；
- 推送远端。

## 交付

本地提交，不推送。汇报提交号、HEAD、工作区、Agent 校验边界、Composer /
Writer success / failure / metadata、Provider 0 次、日志唯一性、测试数、
八段 E2E、空库、静态检查、build、三项灵敏度与未做项。
