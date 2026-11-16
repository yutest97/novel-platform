# Trae 任务卡：C1-D-C-REV-01 修正 `maxChapters` 运行时校验

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/tasks/C1-D-C-continuity-candidate-service.md`
4. 读取 `packages/workflow/src/novel/continuity-service.ts`
5. 读取 `packages/workflow/src/novel/story-memory-snapshot.ts`
6. 读取 `packages/workflow/test/novel-continuity-service.test.ts`

代码基线：`814aeb6`。执行方：Trae。工作区除 `.tmp/` 外必须干净；
未得到用户明确要求，不推送远端。完成后把 `docs/automation/CURRENT.json` 的
`taskId` / `card` 切到本卡，状态写 `ready_for_review`，`baseCommit` 写
`814aeb6`，`traeCommit` 写真实实现提交哈希，并随实现一起本地提交。

本卡只修 Continuity 服务可选 `maxChapters` 的“缺省”与“显式非法值”分流，
补运行时边界测试。不改同事务候选 + Story Memory 装配、12 字段 DTO、
身份门禁、Agent / Mock、调用边界、Runtime / API / UI，无 migration。

## 复审失败事实

当前实现：

```text
const maxChapters = input.maxChapters ?? DEFAULT_CONTINUITY_MAX_CHAPTERS;
```

因此显式传入 `null` 会被当成“未提供”，静默使用默认 50。

复审实验使用合法 Work / Chapter / Candidate：

```text
maxChapters: null
```

实际得到：

```text
{"outcome":"accepted","memoryTruncated":false}
```

卡面要求 `maxChapters` 非安全正整数统一 `VALIDATION_FAILED`；`null`
不属于安全正整数，不能走默认值。Provider 也必须保持 0 次。

## 必须修复

只有 `undefined` 表示未提供：

```text
const maxChapters =
  input.maxChapters === undefined
    ? DEFAULT_CONTINUITY_MAX_CHAPTERS
    : input.maxChapters;
```

要求：

1. 省略字段 / `undefined` → 默认 50；
2. `null` → 交给 Story Memory 校验并 `VALIDATION_FAILED`；
3. 字符串、布尔、对象等非 number → `VALIDATION_FAILED`；
4. `NaN` / `Infinity` / `-Infinity` → `VALIDATION_FAILED`；
5. 0、负数、小数 → `VALIDATION_FAILED`；
6. 大于 100 的安全正整数仍按既有规则 clamp 到 100，不报错；
7. 所有非法值 Provider 0 次；
8. 不把非法值 catch 成默认 50，不在服务层复制一套长度校验。

## 新增回归

在 `packages/workflow/test/novel-continuity-service.test.ts` 保留原 20 条，
新增表驱动测试：

1. 省略 / `undefined` → 使用默认 50；
2. `null` → `VALIDATION_FAILED`、Provider 0 次；
3. `'50'` / `true` / `{}` → 同上；
4. `NaN` / `Infinity` / `-Infinity` → 同上；
5. 0 / -1 / 1.5 → 同上；
6. 1 / 50 / 101 / `Number.MAX_SAFE_INTEGER` 的合法行为符合既有
   clamp / truncated 规则；
7. `DEFAULT_CONTINUITY_MAX_CHAPTERS === 50` 仍成立。

每例至少断言：

- 错误码 / 返回值；
- Provider 实际调用次数；
- 不因为输入非法而写任何数据库行。

## 灵敏度

至少一项真实灵敏度：

1. 把逻辑恢复为 `input.maxChapters ?? 50` → 新增 `null` 用例失败，
   实际成功调用 Agent；
2. 恢复正确分流后全部测试通过。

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

- workflow 从 **1087** 起，全量从 **2313** 起；
- 九段 E2E **261** 回归；
- 无 migration，空库仍为 **24 / 33 / 35 / 101**；
- 不新增 API / UI / Worker 模式 / Coordinator / Runtime / ToolWorkflow /
  持久化服务 / 新错误码。

## 文档

更新 `docs/04` / `docs/07` / `docs/08` / `docs/09` 的失败根因、分流规则、
测试计数与下一步。无数据模型变化，不修改 `docs/03`。

## 不做

- 修改 Story Memory 的 `maxChapters` 规则；
- 修改候选 + Story Memory 同快照装配；
- Continuity 结果持久化 / API / UI / Runtime；
- 自动改写、自动采纳、重试 / 取消 / 处置；
- Librarian、Story Bible / Entity / WorkSetting 写回；
- RAG / 图谱、migration；
- 推送远端。

## 交付

本地提交，不推送。汇报提交号、HEAD、工作区、失败根因、`undefined` /
非法值分流、表驱动边界、Provider 0 次证据、测试数、九段 E2E、空库、
静态检查、build、灵敏度与未做项。
