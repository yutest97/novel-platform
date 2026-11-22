# Trae 任务卡：C1-D-D-D-H-REV-01 Worker runtime 测试隔离

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/tasks/C1-D-D-D-H-continuity-review-worker-runtime.md`
4. 读取 `apps/worker/src/runtime.ts`
5. 读取 `apps/worker/vitest.config.ts`
6. 读取 `apps/worker/test/continuity-runtime-db.test.ts`
7. 读取其它 worker DB 测试的清理与 Prisma singleton 用法

代码基线：`ab011c7`。执行方：Trae。工作区除 `.tmp/` 外必须干净；
未得到用户明确要求，不推送远端。完成后把 `docs/automation/CURRENT.json` 的
`taskId` / `card` 切到本卡，状态写 `ready_for_review`，`baseCommit` 写
`ab011c7`，`traeCommit` 写真实实现提交哈希，并随实现一起本地提交。

本卡只修 `continuity-runtime-db` 集成测试的隔离与确定性。除非发现测试暴露的
真实产品缺陷，否则不改 Worker、workflow、Provider、mock 或 runtime 业务逻辑。

## 复审失败事实

新增定向：

- `continuity-runtime.test.ts` 5/5
- `continuity-runtime-db.test.ts` 3/3
- workflow runOnce 8/8

均通过。但独立首跑 worker 全量 **74/75**：

- `continuity-runtime-db` 第 2 条 model mismatch 用例实际领取到另一个测试
  遗留的 `chapter.draft` queued task；
- 目标 continuity task 保持 queued、errorCode 为空；
- 第二次 worker 全量 75/75。

日志明确显示被领取任务 `taskType=chapter.draft`。这不是 assertion 抖动，
而是 `WorkerRunner.runOnce()` 使用全局 queued 队列且测试假设“自己的任务是
唯一可领取任务”。

## 必须修复

让 continuity runtime DB 测试拥有确定性的队列视图。二选一：

1. **优先**：本测试文件使用隔离数据库 / schema，套件开始前在空库部署全部
   migration，结束后释放；
2. 若继续共享数据库：在套件级 setup 中显式清空 / 隔离所有可领取
   `queued/processing` generation tasks，并断言 setup 后只剩本测试创建的
   continuity task；每例 finally / afterEach 再清理。

要求：

1. 不依赖 Vitest 文件执行顺序；
2. 不依赖其它测试文件的 afterEach 恰好清干净；
3. 不清除用户数据或生产 / 非测试库；
4. 清理目标必须限定在当前测试专用数据库或已知测试 schema；
5. 不使用 `skip` / `fixme` / retry 掩盖；
6. 不改变 `WorkerRunner` 全局 claim 的生产语义；
7. 不修改 continuity runtime、workflow、Provider、mock 行为；
8. 测试失败时必须仍尽力清理自身任务。

如果选择测试注入 `claimNextTask`，必须通过显式可选依赖实现，默认生产路径
完全不变，并在任务卡外说明理由；优先不扩生产 API。

## 回归测试

新增 / 修改至少 4 条：

1. suite setup 前人为放入一个无关 `chapter.draft` queued task，
   隔离逻辑后 model mismatch 用例仍准确领取 continuity task；
2. 成功 runOnce 后只清理本套件任务，后续用例可再次成功；
3. 失败 / cancel / mismatch 用例结束后队列无本套件残留；
4. setup 断言当前数据库没有其它可领取任务；
5. 现有 runtime 5 条、DB 3 条、workflow runOnce 8 条全部保留。

必须连续执行：

```text
pnpm --filter @novel/worker test
pnpm --filter @novel/worker test
pnpm --filter @novel/worker test
```

三轮均 75/75；随后全仓 `pnpm test` 至少连续两轮均 **2537**。

## 灵敏度

至少两项，恢复后稳定：

1. 临时移除队列隔离 setup → 注入 stale chapter.draft 的用例失败；
2. 临时让 afterEach 不清理 continuity task → 下一例被 stale continuity
   task 干扰并失败。

## 验证

```text
pnpm --filter @novel/workflow test
pnpm --filter @novel/worker test
pnpm test
pnpm format:check
pnpm lint
pnpm typecheck
pnpm build
pnpm --filter @novel/web test:e2e
git diff --check
git show --check
```

基线：workflow **1303**、worker **75**、全仓 **2537**、九段 E2E **261**、
空库 **25 / 35 / 40 / 121**。

## 文档

更新 `docs/03`、`docs/04`、`docs/07`、`docs/08`、`docs/09`。
新增验收编号从 `AT-WF-738` 开始。

## 不做

- 修改 Worker 生产 claim / lease / retry 语义；
- 修改 continuity workflow / Provider / mock / runtime 行为；
- HTTP API / UI / Coordinator / Runtime / ToolWorkflow；
- task_contexts / audit；
- 新 migration / 表 / 列、放宽数据库约束；
- RAG / 图谱；
- 推送远端。

## 交付

本地提交，不推送。汇报提交号、HEAD、工作区、隔离方案、queue 清理范围、
stale task 回归、连续三轮 worker / 两轮全仓退出码、空库计数、静态检查、
build、两项灵敏度与未做项。

## Codex 复审结果

- 2026-11-22：**本地复审通过**。
- `fdcd589` 只修改 `continuity-runtime-db.test.ts` 与五份契约 / 记忆文档；
  `CURRENT.json`、本任务卡和桥接脚本提交未计入实现。
- 独立复跑：连续三轮 worker **75/75**；随后连续两轮全仓 **2537**
  （15 / 10 / 95 / 132 / 1303 / 907 / 75）；九段 E2E **261**；
  空库 **25 / 35 / 40 / 121**。
- 一次全仓运行出现与本提交无关的既有 `novel-plot-runtime` 偶发失败；
  定向复跑 9/9 通过，随后连续两轮全仓通过，作为既有基线风险记录，不计入
  本卡回归。
- 灵敏度：关闭 suite 队列隔离后，预置 `chapter.draft` 留在目标库并使
  model mismatch 用例失败；关闭 `afterEach` 清理后，残留 continuity task
  被下一例领取，cancel 用例错误得到 `succeeded`。恢复后定向 3/3 通过。
- lint、typecheck、build、涉及文件 Prettier 与 whitespace 检查通过。
