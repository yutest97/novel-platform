# Trae 任务卡：C1-C-G 接入 chapter.draft 的 C1 合同与候选链

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/tasks/C1-C-F-writer-candidate-persistence.md`
4. 读取 `packages/workflow/src/chapter/workflow.ts`
5. 读取 `packages/workflow/src/novel/chapter-contract-persistence-service.ts`
6. 读取 `packages/workflow/src/novel/chapter-candidate-persistence-service.ts`
7. 读取现有 `chapter.draft` Worker / workflow 回归测试

代码基线：`d821253`。执行方：Trae。工作区除 `.tmp/` 外必须干净；
未得到用户明确要求，不推送远端。完成后把 `docs/automation/CURRENT.json` 的
`taskId` / `card` 切到本卡，状态写 `ready_for_review`，`baseCommit` 写
`d821253`，`traeCommit` 写真实实现提交哈希，并随实现一起本地提交。

本卡只把已验收的 C1 Composer 合同与 Writer candidate 服务接入现有
`chapter.draft` Worker 流程。未绑定正式 Work / Story Bible 的作品继续走原 A1
Planner → Writer 路径。不接 Coordinator / ToolWorkflow / HTTP / UI，无 migration。

## 路由条件

在现有 `chapter.draft` workflow 开始执行时，按 `fence.workId` 判断：

1. 存在正式 `novel_run_work_bindings`、Story Bible 与 frozen/可生成合同链路 →
   走 C1 路径；
2. 不存在正式 binding → 保持现有 A1 上下文、Planner、Writer 流程；
3. 不得用“C1 路径失败后自动回退 A1”掩盖数据损坏；已绑定 Work 的 C1 错误
   必须稳定失败，不偷偷生成另一份合同；
4. 路由判断必须同时检查 author / work，不能只看 workId。

## C1 路径

复用现有服务，不复制业务规则：

1. `persistComposedChapterContract`：
   - `runId` 从 binding 取得；
   - `chapterNo` 从已校验 Chapter 取得；
   - style / targetWords 从服务端 task 输入 / workflow 配置取得；
   - Provider 使用当前 Worker 已配置的 Agent Provider；
2. `persistNovelChapterCandidate`：
   - 使用同一 fence / style / Provider；
   - reviewTaskSpec 只取服务端 workflow 的 `{ provider, model }`；
3. 两者都通过后，workflow 返回成功，由既有 Worker 终态逻辑标记 task succeeded；
4. 任一失败按现有 Worker 失败 / 重试分类处理，不能写半成品；
5. 不新增第二套 Coordinator、Runtime 或 tool 执行循环。

如现有 workflow 的 task input 不含所需 style / targetWords，只能使用当前
workflow 已有服务端配置或合同生成前的安全默认值；不得信任客户端 prompt。

## 幂等与旧 Worker

- 同 task 已有合同 → contract service 复用；
- 同 task 已有 candidate → candidate service 复用且 Writer Provider 0 次；
- 同 task 已有 candidate 缺 review task → 同事务补齐；
- 迟到旧 Worker 在 contract / candidate 写锁处仍由 `assertTaskFence` 拒绝；
- 不新增 ChapterVersion / Entity / WorkSetting，不自动采纳候选；
- 不重复 Planner / Writer 调用。

## 测试

至少 14 条真实 PostgreSQL / workflow：

1. 已绑定 Work → C1 合同与 candidate 成功，legacy Planner / Writer 0 次；
2. 未绑定 Work → legacy A1 行为不变；
3. C1 contract 成功、Writer 失败 → 合同保留 outlined，无 candidate / review；
4. C1 contract 失败 → 无 candidate，task 按现有失败语义；
5. 同 task 重跑（已有 contract / candidate）→ 两个 Provider 都不再调用；
6. candidate 缺 review task → 补齐；
7. C1 合同人物 / Story Bible / refs 变化 → workflow 失败且零候选；
8. 迟到旧 Worker → 不覆盖合同 / candidate / 章节；
9. 已绑定 Work 的 C1 失败不得回退 legacy；
10. 未绑定 Work 的 legacy 失败行为不变；
11. 成功不写 ChapterVersion / Entity / WorkSetting；
12. reviewTask 只接收服务端 provider / model；
13. 任务最终状态与现有 Worker 完成 / 失败语义一致；
14. 现有 chapter.draft 全量回归通过。

## 灵敏度

1. 把已绑定 Work 强制走 legacy → C1 路由用例失败；
2. C1 失败后自动回退 legacy → “不得回退”用例失败；
3. 删除已有 candidate 的 Provider 0 次复用 → 幂等用例失败。

恢复后目标 workflow 测试全绿。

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

- workflow 从 **990** 起，全量从 **2215** 起；
- 八段 E2E **251** 回归；
- 无 migration，空库 **24 / 33 / 35 / 101**；
- 不新增 HTTP / UI / Coordinator / ToolWorkflow。

## 文档

更新 `docs/04` / `07` / `08` / `09` 的路由条件、C1 / legacy 边界、测试与下一步。

## 不做

- Coordinator / ToolWorkflow / Runtime 工具扩展；
- HTTP API / UI / 新 E2E；
- 正式版本采纳 / 定稿 / Reviser；
- Entity / WorkSetting / Story Bible 写回；
- migration；
- 推送远端。

## 交付

本地提交，不推送。汇报提交号、HEAD、工作区、路由条件、C1 / legacy 边界、
幂等、迟到 Worker、测试数、八段 E2E、空库、静态检查、build、三项灵敏度与
未做项。
