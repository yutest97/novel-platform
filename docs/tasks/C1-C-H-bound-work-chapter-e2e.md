# Trae 任务卡：C1-C-H 绑定作品章节写作浏览器 E2E

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/tasks/C1-C-G-c1-chapter-draft-workflow.md`
4. 读取 `docs/tasks/C1-C-G-REV-02-agent-boundary-telemetry.md`
5. 读取 `apps/web/e2e/chapter-workbench.spec.ts`
6. 读取 `apps/web/e2e/novel-binding-fixture.ts`
7. 读取 `packages/workflow/test/helpers/c1-work.ts`
8. 读取现有 E2E 多段编排脚本与 Worker mock 模式

代码基线：`92444ce`。执行方：Trae。工作区除 `.tmp/` 外必须干净；
未得到用户明确要求，不推送远端。完成后把 `docs/automation/CURRENT.json` 的
`taskId` / `card` 切到本卡，状态写 `ready_for_review`，`baseCommit` 写
`92444ce`，`traeCommit` 写真实实现提交哈希，并随实现一起本地提交。

本卡只补“已绑定 Work 通过现有章节工作台触发 C1 写作”的浏览器 E2E 与必要
测试夹具 / mock 模式。不新增生产 API / 页面 / Coordinator / ToolWorkflow，
不生成正式 ChapterVersion，无 migration。

## 用户路径

浏览器中完成：

1. 准备 completed planning run、正式 binding、Story Bible、approved Chapter Outline；
2. Work 中创建与 approved outline 对应的 Chapter；
3. 打开现有章节工作台，按现有表单提交生成；
4. Worker 将该 `chapter.draft` task 路由到 C1；
5. 页面轮询显示任务成功；
6. 打开候选，显示 C1 Writer 正文、字数与结构化计划；
7. Reviewer 任务自动入队 / 页面可读取审阅信息；
8. 作者仍可走既有采纳 / 编辑 / 定稿入口，但本卡不新增这些业务。

## E2E 夹具 / Worker

- 扩展 fixture 生成绑定 Work、Story Bible、Chapter Outline 对应章节；
- Worker mock 模式必须按 `novel.composer` / `writer.chapter` 身份分派，
  不按调用次数、时间或随机行为切换；
- 可用独立 `mock-c1-chapters` 模式，但不得改变已有 A1 legacy 模式；
- fixture 只能调用正式服务造数，不开生产测试后门；
- 页面响应失败时才允许 route mock。

## 测试

新增至少 10 条 `@c1-writing`：

1. 已绑定 Work 成功生成合同 + candidate，任务状态 succeeded；
2. 页面显示 C1 候选正文 / 字数 / 结构化计划；
3. Reviewer task 自动创建且可在现有审阅区读取；
4. 同 task 重试复用合同 / 候选，不重复 Provider 调用；
5. C1 Composer 失败 → 页面稳定失败，不出现 legacy candidate；
6. C1 Writer 失败 → 合同保持在 DB，页面无候选、可重试；
7. Story Bible source / current version 漂移 → 失败且无 candidate；
8. 未绑定 Work 继续走 A1 legacy 并成功；
9. 成功页面 / URL / storage / 截图不含 prompt、敏感字段或正文泄漏到意外位置；
10. 390×844 页面生成、候选阅读、审阅区不横向撑破。

如现有页面错误文案无法区分 C1 失败，只要求稳定用户文案；不得把失败静默显示成
成功或自动回退 legacy。

## 灵敏度

1. 强制已绑定 Work 走 legacy → 第 1–3 条失败；
2. C1 失败后自动回退 legacy → 第 5 / 6 条失败；
3. 删除 Reviewer task 自动入队 → 第 3 条失败。

恢复后 `@c1-writing` 全绿。

## 验证

```text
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

- 全量从 **2245** 起；workflow 1020 不变，除非补充正式单测；
- E2E 八段 251 → 新增第九段后 **≥261**；
- 无 migration，空库 **24 / 33 / 35 / 101**；
- 不新增生产 HTTP / UI / Runtime / ToolWorkflow。

## 文档

更新 `docs/04` / `07` / `08` / `09` 的浏览器路径、E2E 数字与下一步。

## 不做

- Coordinator / ToolWorkflow；
- 新生产 API / 页面能力；
- 自动采纳 / 定稿 / Reviser；
- Entity / WorkSetting / Story Bible 写回；
- migration；
- 推送远端。

## 交付

本地提交，不推送。汇报提交号、HEAD、工作区、绑定 Work fixture、Worker
mock 分派、10 条用户路径、C1 失败无回退、legacy 回归、全量 / E2E、空库、
静态检查、build、三项灵敏度与未做项。
