# Trae 任务卡：C1-D-B-REV-01 修正 Continuity 输入校验顺序

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/tasks/C1-D-B-continuity-agent.md`
4. 读取 `packages/workflow/src/novel/continuity-agent.ts`
5. 读取 `packages/workflow/test/novel-continuity-agent.test.ts`
6. 读取 `packages/workflow/src/agent.ts` 的 `AgentRunner.run`

代码基线：`b7fd626`。执行方：Trae。工作区除 `.tmp/` 外必须干净；
未得到用户明确要求，不推送远端。完成后把 `docs/automation/CURRENT.json` 的
`taskId` / `card` 切到本卡，状态写 `ready_for_review`，`baseCommit` 写
`b7fd626`，`traeCommit` 写真实实现提交哈希，并随实现一起本地提交。

本卡只修 Continuity 运行入口的输入校验顺序和缺失 / `null` / 畸形嵌套结构回归。
不改 Agent Schema、输出语义门禁、Mock 行为、Runtime / ToolWorkflow / API / UI，
无 migration。

## 复审失败事实

当前 `runNovelContinuity`：

```text
resolveNovelContinuityContext(input)
  → runner.run(...)  // 这里才校验输入 Schema
  → validateNovelContinuityOutput(...)
```

`resolveNovelContinuityContext` 直接读取：

```text
input.draft
input.storyMemory.acceptedFacts.map(...)
input.storyMemory.storyBibleNodes.map(...)
input.storyMemory.finalizedChapters.map(...)
```

因此 AgentRunner 还没有机会执行 Schema 校验时，缺少 `storyMemory` 的 `{}` 已先抛：

```text
TypeError: Cannot read properties of undefined (reading 'acceptedFacts')
```

卡面要求所有输入 Schema 不合法统一 `AGENT_INPUT_INVALID`，且 Provider 0 次。
`storyMemory=null`、`acceptedFacts=null`、缺少数组或数组元素为 `null` 同样
不得绕过 Runner。

## 必须修复

1. `runNovelContinuity` 必须先执行 `runner.run`；
2. 只有 `runner.run` 已通过输入 Schema 且 Provider 返回严格符合输出 Schema 后，
   才调用 `resolveNovelContinuityContext` / `validateNovelContinuityOutput`；
3. 输入 Schema 失败保持 AgentRunner 原生 `AGENT_INPUT_INVALID`，Provider 0 次；
4. 合法输入后的 evidence / 引用 / truncated 语义失败仍为
   `AGENT_OUTPUT_INVALID`，且保留 provider / model / usage / latency；
5. 不改 `continuityInputSchema`、七类输出、Mock、工具名常量或 allowedTools；
6. 不增加任何 catch 吞错、回退默认输入或把 TypeError 映射成成功。

可以不改变公开函数签名；允许把上下文构造保留为内部 helper。

## 新增回归

在 `packages/workflow/test/novel-continuity-agent.test.ts` 保留原 23 条，
至少新增以下真实运行用例：

1. `{}` → `AGENT_INPUT_INVALID`，Provider 0 次；
2. 缺少 `storyMemory` → 同上；
3. `storyMemory: null` → 同上；
4. `storyMemory.acceptedFacts: null` → 同上；
5. `storyMemory.storyBibleNodes: null` / 缺少数组 → 同上；
6. `storyMemory.finalizedChapters: null` → 同上；
7. 数组成员为 `null`（至少 acceptedFacts / storyBibleNodes）→ 同上；
8. 合法输入 + 伪造 evidence → 仍 `AGENT_OUTPUT_INVALID` 且 callMetadata 保留；
9. 合法输入 + 七类输出 / Mock 原 23 条继续通过。

缺失 / `null` / 畸形嵌套结构可用表驱动测试，但每个输入必须断言：

- 错误码恰为 `AGENT_INPUT_INVALID`；
- `error.name` 不得是 `TypeError`；
- Provider `generateJson` 调用数为 0；
- 不泄漏输入字段值。

## 灵敏度

至少一项真实灵敏度：

1. 把 `resolveNovelContinuityContext(input)` 恢复到 `runner.run` 之前 →
   新增缺失 / `null` 用例失败，实际回到 TypeError；
2. 恢复正确顺序后全部测试通过。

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

- workflow 从 **1065** 起，全量从 **2291** 起；
- 九段 E2E **261** 回归；
- 无 migration，空库仍为 **24 / 33 / 35 / 101**；
- 不新增 API / UI / Worker 模式 / Coordinator / Runtime / ToolWorkflow / DB 服务。

## 文档

更新 `docs/04` / `docs/07` / `docs/08` / `docs/09` 的失败根因、校验顺序、
测试计数与下一步。无数据模型变化，不修改 `docs/03`。

## 不做

- 修改 Agent 输入 / 输出 Schema 或七类业务语义；
- Continuity DB 输入装配 / 结果持久化 / Runtime 工具 / allowedTools；
- Librarian、Story Bible / Entity / WorkSetting 写回；
- 自动改写、自动采纳、重试 / 取消 / 问题处置；
- API、UI、新浏览器 E2E；
- RAG / 图谱、migration；
- 推送远端。

## 交付

本地提交，不推送。汇报提交号、HEAD、工作区、失败根因、修复后的校验顺序、
新增畸形输入用例、Provider 0 次证据、测试数、九段 E2E、空库、静态检查、
build、灵敏度与未做项。
