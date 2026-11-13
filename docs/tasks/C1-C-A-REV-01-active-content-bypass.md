# Trae 修复卡：C1-C-A-REV-01 Composer 主动内容绕过

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/tasks/C1-C-A-composer-contract.md`
4. 读取 `packages/workflow/src/novel/chapter-composer-agent.ts`
5. 读取 `packages/workflow/src/novel/story-bible-service.ts` 中
   `UNSAFE_ACTIVE_CONTENT` / `assertSafeActiveContent`
6. 读取 `packages/workflow/test/chapter-composer-agent.test.ts`

代码基线：`bc5c25f`。执行方：Trae。工作区除 `.tmp/` 外必须干净；
未得到用户明确要求，不推送远端。完成后把 `docs/automation/CURRENT.json` 的
`taskId` / `card` 切到本卡，状态写 `ready_for_review`，`baseCommit` 写
`bc5c25f`，`traeCommit` 写真实实现提交哈希，并随实现一起本地提交。

本卡只修 Composer 主动内容安全绕过；不改 Agent 语义、Mock 业务逻辑、
DB / Runtime / API / UI。

## 复审问题

`validateNovelChapterComposerOutput` 以下输出被错误接受：

```json
{
  "goal": "<svg/onload=alert(1)>",
  ...
}
```

原因：Composer 自建的 HTML 正则只识别标签名后空白或 `/?>`，没有覆盖 Story Bible
已经修复过的 slash 分隔事件属性：

```text
<svg/onload=...>
<a/href=...>
<!-- comment -->
javascript: ...
```

现有 25 条测试只覆盖标准 `<script>`，因此全绿仍未捕获。

## 修复要求

- 不要把弱正则继续复制到其它地方；
- 优先提取 / 复用一个纯文本主动内容 helper，规则至少覆盖：
  - 标准 HTML 标签与 HTML 注释；
  - slash 分隔属性 `<svg/onload=...>`、`<a/href=...>`；
  - `javascript:` 伪协议，允许字符间空白；
  - 现有 Markdown / SQL / Prisma / path / shell / tool / prompt / model 规则；
- Composer 的所有输出字符串（goal / mustInclude / mustNotInclude /
  characters / scene 四字段）必须经过同一 helper；
- 错误仍然只含路径与固定原因，不回显原文；
- 不放松 Story Bible 已有安全检查。

## 测试

在现有 25 条基础上至少新增：

1. `goal` 为 `<svg/onload=alert(1)>` → `AGENT_OUTPUT_INVALID`；
2. `goal` 为 `<a/href=javascript:alert(1)>` → 拒绝；
3. `goal` 为 `<!-- comment -->` → 拒绝；
4. `goal` 为 `java script : alert(1)` 或等价允许空白的
   `javascript:` 变体 → 拒绝；
5. 标准 `<script>`、正常中文策划文本仍保持原行为；
6. 错误不回显危险原文。

灵敏度：

1. 回退到旧 HTML 正则 → 新 slash 属性用例失败；
2. 回退 `javascript:` 规则 → 对应伪协议用例失败。

恢复后全绿。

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

- workflow 从 **907** 起，全量从 **2132** 起；
- 八段 E2E **251** 回归；
- 无 migration，空库 **24 / 33 / 35 / 101**；
- 不新增 API / UI / Runtime / DB。

## 不做

- Composer 功能扩展；
- Story Bible 业务行为变化；
- DB / Runtime / API / UI；
- 正文生成 / Reviser；
- 推送远端。

## 交付

本地提交，不推送。汇报提交号、HEAD、工作区、安全 helper、测试数、
八段 E2E、空库、静态检查、build、两项灵敏度与未做项。
