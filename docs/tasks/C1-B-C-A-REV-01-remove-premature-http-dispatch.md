# Trae 修复卡：C1-B-C-A-REV-01 移除提前 HTTP 分派并纠正复审记录

## 开始前

读取：

1. `AGENTS.md`
2. `docs/09-project-memory.md`
3. `docs/07-master-roadmap.md`
4. `docs/tasks/C1-B-C-A-master-outline-artifact-agent.md`
5. 本卡

基线：`c0ad009 C1-B-C-A: Master Outline artifact、Agent 与服务层`。
执行方：Trae。工作区除 `.tmp/` 外必须干净；未得到用户明确要求，不推送远端。

## 复审结论

C1-B-C-A 的实现主体、全量单测、E2E、空库迁移、静态检查和 build 均通过；
但本卡复审不通过，有两个必须修复的问题。

### P1：提前接入既有 HTTP decision 分派

`packages/workflow/src/novel/artifact-approval.ts` 当前：

- import `commitMasterOutlineApproval` / `decideMasterOutlineArtifactInTx`；
- `ArtifactApprovalResult.artifactType` 增加 `master_outline`；
- `commitArtifactApprovalInTx` 增加 master_outline 分支；
- `decideArtifact` 增加 master_outline 分支。

该模块被既有
`POST /api/novel-runs/:runId/artifacts/:artifactId/decision`
直接调用，因此本卡没有修改 route 文件，却已经扩展了 HTTP API 可接受的候选类型，
违反原任务卡“不接 Runtime / HTTP API / UI”的边界。

### P1：文档提前写成复审通过且测试数字错误

- `docs/07` 把 C1-B-C-A 写成“本地复审通过”，实际只完成了实现汇报；
- `docs/09` 同样写成“本地复审通过”；
- 两处把全量 **1629** 错写成 **1633**；
- 文档还把下一步提前推进到 C1-B-C-B，实际必须先执行本修复卡。

## 修复要求

### 1. 撤回提前的 HTTP / generic approval 接线

修改 `packages/workflow/src/novel/artifact-approval.ts`：

- 删除 master-outline service 的 import；
- 把 `ArtifactApprovalResult.artifactType` 恢复为既有四类：
  concept / world / characters / plot；
- 从 `commitArtifactApprovalInTx` 删除 master_outline 分支；
- 从 `decideArtifact` 删除 master_outline 分支及其返回类型；
- 恢复文件注释为 concept / world / characters / plot 四类；
- 不修改 HTTP route，不修改 web client / UI。

以下 direct service 必须保留：

```text
requestMasterOutlineApproval
decideMasterOutlineArtifact
decideMasterOutlineArtifactInTx
commitMasterOutlineApproval
```

它们只能由内部服务 / 后续 C1-B-C-B Runtime 调用。

边界证据：

- `artifact-approval.ts` 不再出现 `master_outline` /
  `MASTER_OUTLINE` / `commitMasterOutline` / `decideMasterOutline`；
- 既有 decision route 在本卡阶段仍只支持 concept / world / characters / plot；
- `novel-mock-provider.ts` 的 Master Outline 身份分派可以保留，它不扩大
  HTTP 候选类型。

### 2. 增加边界回归测试

至少新增两条真实 PostgreSQL 测试：

1. 对一条 master_outline draft 直接调用
   `commitArtifactApprovalInTx` → `NOVEL_ARTIFACT_NOT_FOUND`；artifact 仍 draft、
   run 状态与 version 不变；
2. 对一条 master_outline pending_approval 直接调用 `decideArtifact`
   → `NOVEL_ARTIFACT_NOT_FOUND`；不新增 decision、artifact 仍 pending、
   run 仍 waiting_approval。

不得通过删除现有 direct Master Outline approval / decision 测试来“修复”。

### 3. 纠正文档

更新：

- `docs/07`：
  - C1-B-C-A 状态为“复审不通过 / REV-01 待执行”；
  - 全量数从 1633 改为 1629；
  - 不把下一步写成 C1-B-C-B，改成等待 REV-01 复审；
- `docs/08`：
  - 明确本卡 direct service 复用 artifact 状态机，但不接
    `artifact-approval.ts` / 既有 HTTP decision 分派；
  - 删除“`artifact-approval.ts` 增加 master_outline 分派”的表述；
  - 写明 master_outline 接入 generic route / runtime 留给 C1-B-C-B；
- `docs/04`：
  - 增加“本卡阶段 generic artifact approval / decision 仍只支持四类”的
    REV-01 验收项；
  - 新增边界测试后按实际测试数更新，不沿用错误的 1633；
- `docs/09`：
  - 复审状态改为 REV-01 待执行；
  - 删除所有 1633 错数，当前基线应为 1629；
  - 记录两条复审问题与本卡修复动作；
  - 当前下一步改为先完成 REV-01；
  - REV-01 测试数如有新增，按实际总数更新，不硬套旧数字。

## 验证

```bash
pnpm --filter @novel/workflow test
pnpm test
pnpm format:check
pnpm lint
pnpm typecheck
pnpm build
git diff --check
git show --check
```

必须：

- 全量单测 exit 0；基线 1629，加上新增边界测试后按实际数量汇报；
- 五段浏览器 E2E **210** 回归通过；
- 全新空库保持 **20 migrations / 29 表 / 27 触发器 / 87 CHECK**；
- 至少两项灵敏度：
  1. 临时恢复 `decideArtifact` 的 master_outline 分支 →
     对应 pending_approval 边界测试失败；
  2. 临时恢复 `commitArtifactApprovalInTx` 的 master_outline 分支 →
     对应 draft 边界测试失败；
- 两处恢复后相关测试与全量检查重新全绿；
- `git grep -n -e master_outline -e MASTER_OUTLINE --
  packages/workflow/src/novel/artifact-approval.ts` 零命中。

## 不做

- Coordinator / Runtime / ToolWorkflow；
- HTTP API / UI / 新浏览器 E2E；
- Volume / Chapter Outline；
- Work 绑定、Story Bible / Entity 写回、RAG / 图谱；
- 新 migration 或表结构变化；
- 推送远端。

## 交付

本地提交，不推送。汇报：

- 提交号、HEAD、工作区；
- 从 `artifact-approval.ts` 撤回的具体 import / union / 分支；
- 两条边界测试与失败回滚证据；
- 文档状态与测试数字纠正；
- 全量单测、E2E、空库计数、静态检查、build；
- 两项灵敏度；
- 未做项；
- 等待复审。
