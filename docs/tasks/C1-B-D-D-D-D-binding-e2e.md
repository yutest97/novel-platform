# Trae 任务卡：C1-B-D-D-D-D Work 绑定初始化 E2E

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/07-master-roadmap.md`
4. 读取 `docs/tasks/C1-B-D-D-D-C-binding-ui.md`
5. 读取 `docs/tasks/C1-B-D-D-D-C-REV-01-binding-artifact-identity.md`
6. 读取 `apps/web/e2e/story-bible-fixture.ts`
7. 读取现有多段 E2E 编排与 `apps/web/app/novel-runs/[runId]/page.tsx`

代码基线：`006508b`。执行方：Trae。工作区除 `.tmp/` 外必须干净；
未得到用户明确要求，不推送远端。完成后把 `docs/automation/CURRENT.json` 的
`taskId` / `card` 切到本卡，状态写 `ready_for_review`，`baseCommit` 写
`006508b`，`traeCommit` 写真实实现提交哈希，并随实现一起本地提交。

本卡只新增浏览器 E2E 与测试夹具；不改页面业务、API、workflow、DB / migration，
不新增生产测试后门。

## 测试夹具

新增可复用的 Work binding E2E 夹具，只通过正式服务 / API造数：

```text
作者 Work
→ 七类 approved 当前 revision
→ completed run
→ 可选：预先绑定 + Story Bible v1
```

要求：

- Work 通过作者会话调用正式 `POST /api/works`；
- 七类候选走 `@novel/workflow` 正式服务，不放宽约束；
- run 必须持锁造数，避免 Worker 抢占；
- `@binding` 段在 Worker 停止后执行；
- 不写正文 / Entity / WorkSetting，不触碰其它 Work。

## E2E 场景

新增 `apps/web/e2e/novel-binding-flow.spec.ts`，使用 `@binding` 标签，
至少 8 条：

1. completed + 未绑定：显示 Work 选择器，不显示红色 404；
2. 选择 Work 后初始化成功：显示摘要、artifact 短 id、revision、时间与
   Story Bible 入口；
3. 双击初始化按钮 / 同时重复点击：真实 POST 只发生 1 次；
4. 预绑定 run：刷新后直接显示摘要与入口，不显示选择器；
5. run 未完成：只显示等待文案，binding / Work 请求 0 次；
6. Work 列表为空 / 读取失败：分别显示创建提示 / 局部错误与重试；
7. binding 读取 500：显示局部错误，不显示未绑定选择器；重试成功恢复；
8. 初始化 409：固定错误文案、保留 Work 选择、不显示伪成功；
9. 390×844：选择、初始化、摘要与 Story Bible 入口不撑破视口；
10. 页面 / URL / storage 不出现 prompt、token、正文或敏感字段。

允许用 Playwright route mock 覆盖错误态；成功主链必须走真实 API / DB。

## 灵敏度

必须实际执行并恢复：

1. 临时不渲染 artifact 摘要行 → 成功摘要 E2E 失败；
2. 临时移除初始化 in-flight 守卫 → 双击单请求 E2E 失败；
3. 若发现真实实现缺陷，停止扩大测试范围，记录最小复现并等待 Codex 发修复卡；
   不在本卡顺手改业务。

## 验证

```text
pnpm --filter @novel/web test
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

- web 从 **907** 起，全量从 **2107** 起；
- workflow **882** 不变；
- 新 `@binding` 段从 **8** 条起，既有七段 **241** 回归；
- 空库保持 **24 migrations / 33 表 / 35 distinct 触发器 / 101 CHECK**；
- 无 migration / 生产 UI 改动。

## 文档

更新 `docs/04` / `07` / `08` / `09` 的 `@binding` 场景、总 E2E 数、灵敏度与下一步。

## 不做

- 生产页面 / client / API / workflow / DB 修改；
- Work 自动创建、改绑 / 删除 binding；
- Entity / WorkSetting / Chapter / 正文写回；
- Coordinator / Runtime / ToolWorkflow；
- RAG / 图谱；
- 推送远端。

## 交付

本地提交，不推送。汇报提交号、HEAD、工作区、夹具、`@binding` 场景、
八段总 E2E、空库、静态检查、build、灵敏度与未做项。
