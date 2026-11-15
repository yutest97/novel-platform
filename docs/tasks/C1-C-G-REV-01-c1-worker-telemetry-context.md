# Trae 任务卡：C1-C-G-REV-01 补 C1 Worker 模型计量与上下文追溯

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/08-workflow-and-agents.md` 中 Worker / `llm_call_logs` / `task_contexts`
4. 读取 `docs/tasks/C1-C-G-c1-chapter-draft-workflow.md`
5. 读取 `packages/workflow/src/chapter/workflow.ts`
6. 读取 `packages/workflow/src/queue.ts` 的 `recordLlmCall`
7. 读取 `packages/workflow/test/chapter-workflow-c1.test.ts`

代码基线：`51cb77b`。执行方：Trae。工作区除 `.tmp/` 外必须干净；
未得到用户明确要求，不推送远端。完成后把 `docs/automation/CURRENT.json` 的
`taskId` / `card` 切到本卡，状态写 `ready_for_review`，`baseCommit` 写
`51cb77b`，`traeCommit` 写真实实现提交哈希，并随实现一起本地提交。

本卡只修 C1 路由接入 Worker 后的模型调用计量与任务上下文追溯；路由、合同、
候选、Reviewer 入队业务不变，不接 Coordinator / HTTP / UI，无 migration。

## 复审失败事实 1：C1 模型调用未写 llm_call_logs

项目既有契约：每次实际模型调用必须由调用方写一条 `llm_call_logs`，只含
taskId / stage / provider / model / usage / latency / success / errorCode，
不得含 prompt / 正文 / Key。

当前 C1 路径：

- `persistComposedChapterContract` 内部实际调用 Composer；
- `persistNovelChapterCandidate` 内部实际调用 Writer；
- 两者都绕过 chapter workflow 的 `callAgent`；
- C1 服务自身也未写 `llm_call_logs`。

复审实验：已绑定 Work 的成功任务实际发生 Composer + Writer 两次调用，
`llm_call_logs where taskId = ...` 实际为 **0 条**，预期 2 条。

这会破坏 token / 成本 / 延迟计量和失败调用审计。

### 必须修复

1. 每次实际 Composer 调用写一条安全 `llm_call_logs`；
2. 每次实际 Writer 调用写一条安全 `llm_call_logs`；
3. success / failure 都记录；失败保留 provider 已返回的 usage，否则 0；
4. 已有合同跳过 Composer → 不新增 Composer 日志；
5. 已有候选跳过 Writer → 不新增 Writer 日志；
6. Provider 重试的每次实际调用各写一条；
7. 只记录稳定 error code，不记录原始错误、prompt 或正文。

可使用服务内部 telemetry callback / 记录型 Provider wrapper / 其他不复制业务
规则的方案；不要为了日志复制 Composer / Writer 校验流程。

## 复审失败事实 2：task_contexts 记录的不是 C1 实际输入

当前 `assemble_context` 无条件先执行 legacy `buildChapterDraftContext`，并把
Work direction / Entity 等 legacy sources 写入 `task_contexts`；随后才判断
binding 并切到 C1。

C1 Composer / Writer 实际读取的是：

- frozen / approved Chapter Outline；
- Story Bible id / version / nodes；
- 七类 approved source refs；
- 前章 finalized 摘要。

因此已绑定 Work 的 task_contexts 会让后续审计误以为 C1 模型看到了 legacy
Entity 上下文。项目约定 task_contexts 用于回答“模型实际看到了什么”。

### 必须修复

1. C1 路径的 `task_contexts` 必须反映实际 C1 来源；不得继续把 legacy
   direction / Entity rows 当作 C1 实际来源；
2. 至少记录 chapter、Story Bible id/version、Chapter Outline artifact/revision、
   七类 approved artifact refs、前章摘要 id/序号等安全引用；
3. snippet ≤ 500，不写 prompt、正文、Key、Cookie；
4. legacy 未绑定路径的原有 task_contexts 行为保持不变；
5. 重试时仍先删后插，保持稳定排序 / rank，不重复残留旧来源。

如 C1 services 需要返回内部 sources 供 Worker 写 task_contexts，内部快照不得
扩进公开 `composeNovelChapterDraft` 的 13 字段 DTO。

## 测试

原有 16 条全部保留，并新增至少 8 条：

1. C1 成功：恰好 2 条 `llm_call_logs`，分别为 Composer / Writer，usage 非零；
2. Composer 失败：1 条失败日志，errorCode 稳定，无 prompt / 正文；
3. Writer 失败：合同存在，1 条 Writer 失败日志，无 candidate / review；
4. Writer 超时后成功重试：Composer 1 次，Writer 2 次，对应日志 1 + 2 条；
5. 已有合同 / 候选 Provider 0 次：llm_call_logs 不新增；
6. C1 成功 task_contexts 包含实际 StoryBible / outline / source refs 与摘要；
7. C1 task_contexts 不再包含 legacy direction / Entity 作为“实际输入”；
8. legacy 路径 task_contexts 与 A1 原行为一致。

## 灵敏度

1. 删除 C1 Composer / Writer 日志写入 → 成功 / 失败计量用例失败；
2. 保留 legacy task_contexts → C1 上下文来源用例失败；
3. legacy 路径被 C1 上下文误伤 → legacy task_contexts 用例失败。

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

- workflow 从 **1006** 起，全量从 **2231** 起；
- 八段 E2E **251** 回归；
- 无 migration，空库 **24 / 33 / 35 / 101**；
- 不新增 API / UI / Coordinator / ToolWorkflow。

## 文档

更新 `docs/04` / `07` / `08` / `09` 的失败根因、telemetry / context 契约与测试。

## 不做

- 改合同 / candidate 业务、路由条件或 Reviewer 入队语义；
- Coordinator / ToolWorkflow / HTTP API / UI；
- 正式版本 / Reviser / Entity / Story Bible 写回；
- migration；
- 推送远端。

## 交付

本地提交，不推送。汇报提交号、HEAD、工作区、两类模型调用日志、失败 / 重试 /
Provider 0 次计量、C1 / legacy task_contexts、测试数、八段 E2E、空库、静态
检查、build、三项灵敏度与未做项。
