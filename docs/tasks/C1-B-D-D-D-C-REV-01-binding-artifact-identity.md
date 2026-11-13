# Trae 修复卡：C1-B-D-D-D-C-REV-01 绑定摘要 artifact 身份

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/tasks/C1-B-D-D-D-C-binding-ui.md`
4. 读取 `apps/web/app/novel-runs/[runId]/page.tsx`
5. 读取 `apps/web/src/lib/novel-binding-view.ts`
6. 读取 `apps/web/test/novel-binding-view.test.ts`

代码基线：`ab1f84b`。执行方：Trae。工作区除 `.tmp/` 外必须干净；
未得到用户明确要求，不推送远端。完成后把 `docs/automation/CURRENT.json` 的
`taskId` / `card` 切到本卡，状态写 `ready_for_review`，`baseCommit` 写
`ab1f84b`，`traeCommit` 写真实实现提交哈希，并随实现一起本地提交。

本卡只修首次复审发现的一个缺口；不改 API / client / 初始化流程，不做新 E2E。

## 复审问题

原卡要求 binding 200 摘要展示：

```text
Work
chapter outline artifact / revision
绑定时间
```

当前页面只显示：

```text
章节结构候选版本：vN
```

没有展示 `binding.chapterOutlineArtifactId`。现有测试也把验收口径弱化为
“版本文案”，因此 13/13 全绿仍漏掉 artifact 身份。

## 修复要求

在 `novel-binding-view.ts` 新增纯 helper，例如：

```text
novelBindingArtifactText(binding)
```

输出固定的安全短 id 文案，例如：

```text
章节结构候选：11111111…
```

- 只使用 `chapterOutlineArtifactId`；
- 不复用 Work id / run id 冒充 artifact；
- 文案固定中文，不包含 prompt / provider / model / 正文；
- 页面在绑定摘要中同时展示 artifact 短 id 与现有 revision、时间。

页面增加稳定 test id，例如：

```text
novel-binding-artifact
```

## 测试

在现有 `novel-binding-view.test.ts` 增加至少 2 条：

1. helper 用已知 artifact UUID 输出对应安全短 id；
2. 页面静态断言绑定摘要渲染 artifact helper / test id，且不误用 workId。

原 13 条必须保留。

## 灵敏度

必须实际执行并恢复：

1. 删除页面 artifact 摘要行 → 页面静态断言失败；
2. helper 输出 revision 而不含 artifact id → artifact helper 用例失败。

恢复后新增测试文件全绿。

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

- web 从 **905** 起，全量从 **2105** 起；
- workflow **882** 不变；
- 七段既有 E2E **241** 回归；
- 无 migration，空库保持 **24 / 33 / 35 / 101**；
- 不新增浏览器 E2E，不改初始化 / API / DB。

## 文档

更新 `docs/04` / `07` / `08` / `09` 的 artifact 摘要验收与复审状态。

## 不做

- 新 E2E；
- API / client / workflow / DB / migration 改动；
- 初始化流程重写；
- Work 自动创建、改绑 / 删除 binding；
- Entity / WorkSetting / Chapter / 正文写回；
- 推送远端。

## 交付

本地提交，不推送。汇报提交号、HEAD、工作区、artifact 文案、页面接线、
测试数、七段 E2E、空库、静态检查、build、两项灵敏度与未做项。
