# Trae 任务卡：C1-D-D-D-I Continuity review 只读 API

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/tasks/C1-D-D-D-H-continuity-review-worker-runtime.md`
4. 读取 `docs/tasks/C1-D-D-D-H-REV-01-worker-test-isolation.md`
5. 读取 `packages/workflow/src/novel/continuity-review-store.ts`
6. 读取 `packages/workflow/src/novel/continuity-review-lifecycle.ts`
7. 读取章节 Reviewer 的只读服务 / route / 测试，复用其作者隔离和错误响应模式

代码基线：`627f8d4`（复审通过提交；产品代码仍与 `180884b` 相同）。
执行方：Trae。工作区除 `.tmp/` 外必须干净；未得到用户明确要求，不推送远端。
完成后把 `docs/automation/CURRENT.json` 的 `taskId` / `card` 切到本卡，
状态写 `ready_for_review`，`baseCommit` 写实际代码基线，`traeCommit` 写真实
实现提交哈希，并随实现一起本地提交。

本卡只增加 Continuity review 的**只读 HTTP API**，让作者能读取候选最近的
`continuity.review` 任务与已持久化 run / issues。不接页面，不触发任务或
Provider，不重试、不取消、不采纳、不改正文、不写 Story Bible / Entity，
无 migration。

## 服务边界

新增内部只读服务
`getNovelChapterCandidateContinuityReviewForAuthor`（名称可微调，但语义固定）：

输入只来自服务端会话与 route：

```ts
{
  authorId: string;
  workId: string;
  chapterId: string;
  candidateId: string;
}
```

读取顺序：

1. 校验 Work 属于当前 author；Candidate 同时属于当前 Work + Chapter。
2. 在 `generation_tasks` 中查找该 Candidate 最近一次
   `taskType='continuity.review'`，且 `input_snapshot.candidateId` 等于当前
   Candidate 的任务；按 `created_at DESC, id DESC` 取一条。
3. 在 `novel_continuity_review_runs` 中查找该 Candidate 最近一次 run；
   不要求 run 与 task 有直接外键关系。按 `created_at DESC, id DESC` 取一条。
4. 只读 run 为 succeeded / failed / running 时，按 `ordinal ASC` 读取 issues。

不新增表列，不引入 task-run 关联 migration。不得用 requestId、artifact id 或
任意客户端字段猜测身份。

## HTTP 契约

新增：

```text
GET /api/works/:workId/chapters/:chapterId/candidates/:candidateId/continuity-review
```

只读、`Cache-Control: no-store`。成功统一：

```ts
{
  review: {
    task: null | {
      status: 'queued' | 'processing' | 'succeeded' | 'failed' | 'cancelled';
      currentStep: string | null;
      errorCode: string | null;
    };
    run: null | {
      id: string;
      status: 'running' | 'succeeded' | 'failed';
      passed: boolean | null;
      issueCount: number;
      memoryTruncated: boolean;
      errorCode: string | null;
      attemptNo: number;
      createdAt: string;
      startedAt: string;
      finishedAt: string | null;
      issues: Array<{
        severity: 'low' | 'medium' | 'high';
        category: string;
        evidence: string;
        explanation: string;
        suggestion: string;
        relatedFactIds: string[];
        relatedNodeKeys: string[];
        relatedChapterNos: number[];
      }>;
    };
  };
}
```

语义：

- Candidate 不存在、跨 Work / Chapter、跨作者：统一 404
  `CONTINUITY_REVIEW_NOT_FOUND`，不泄露存在性；
- Candidate 存在但从未入队：同样 404 `CONTINUITY_REVIEW_NOT_FOUND`；
- task 已入队但尚未创建 run：200 且 `run=null`；
- 未登录 401、管理员 403；畸形 UUID 统一 404；
- 不返回正文全文、prompt、原始响应、input / source digest 原文、
  `input_snapshot`、requestId、租约、attemptToken、Provider Key。
- `provider / model` 本卡也不返回；后续如需展示，另开变更。

## 测试

至少新增 12 条真实 PostgreSQL + route handler 测试：

1. queued task、无 run → 200 + `run=null`；
2. succeeded + passed=true + 0 issue；
3. failed / passed=false + 1..20 issue，按 ordinal 返回；
4. running run 字段完整且无 finishedAt；
5. 同候选多次 task / run 时选择最近一条；
6. Candidate 跨 Chapter / 随机 id → 404；
7. Candidate 跨 Work / 随机 id → 404；
8. 他人 Work、他人 Candidate → 统一 404；
9. 未登录 401；管理员 403；
10. Candidate 存在但从未入队 → 404；
11. 响应严格不含 prompt / 正文 / digest / snapshot / requestId / 租约 /
    attemptToken / provider Key；
12. GET 零写入：task / run / issue / candidate / chapter 快照不变，
    Provider 0 次，无 audit / llm_call_logs / task_contexts 新增；
13. 旧请求不属于当前 Candidate 时不串数据；
14. 现有 Reviewer 只读 route 与 Candidate 详情 route 不回归。

灵敏度至少两项：

1. 移除 Candidate 的 Work + Chapter 归属条件 → 跨作品 / 跨章节用例失败；
2. 把 latest 改为任意一条 → 多次 task / run 用例失败。

## 验证

```text
pnpm --filter @novel/workflow test
pnpm --filter @novel/web test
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

基线：workflow **1303**、web **907**、worker **75**、全仓 **2537**、
九段 E2E **261**、空库 **25 / 35 / 40 / 121**。

## 文档

更新 `docs/04`、`docs/07`、`docs/08`、`docs/09` 的 API 契约、安全边界、
测试与下一步。无数据模型变化，不修改 `docs/03`。
新增验收编号从 `AT-WF-743` 开始。

## 不做

- 页面 / 前端 client / 新 E2E；
- enqueue、Provider 调用、自动 claim、retry、cancel、takeover；
- 作者问题处置、自动采纳、正文改写；
- Story Bible / Entity / WorkSetting 写回；
- Coordinator / Runtime / ToolWorkflow；
- migration / 表 / 列 / 约束修改；
- RAG / 图谱；
- 推送远端。

## 交付

本地提交，不推送。汇报提交号、HEAD、工作区、API 路径、准确 DTO、作者隔离、
latest 选择规则、零副作用、测试数、九段 E2E、空库计数、静态检查、build、
两项灵敏度与未做项。
