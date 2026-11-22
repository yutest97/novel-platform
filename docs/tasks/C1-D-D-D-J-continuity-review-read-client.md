# Trae 任务卡：C1-D-D-D-J Continuity review 严格只读 client

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/tasks/C1-D-D-D-I-continuity-review-read-api.md`
4. 读取 `docs/tasks/C1-D-D-D-I-REV-01-stable-error-code-allowlist.md`
5. 读取 `packages/workflow/src/novel/continuity-review-read.ts`
6. 读取 `apps/web/src/lib/chapter-review-view.ts`
7. 读取 `apps/web/src/lib/api.ts` 中 `fetchChapterReview` 与
   `fetchNovelRunWorkBinding` 的现有模式

代码基线：`2c69a79e9452cec3a4a18dfe1a8cda49984978f2`。
执行方：Trae。工作区除 `.tmp/` 外必须干净；未得到用户明确要求，不推送远端。
完成后把 `docs/automation/CURRENT.json` 的 `taskId` / `card` 切到本卡，
状态写 `ready_for_review`，`baseCommit` 写实际代码基线，`traeCommit` 写真实
实现提交哈希，并随实现一起本地提交。

本卡只增加 Continuity review 只读响应在前端的**严格 parser 与 fetch**。
不接页面，不触发任务或 Provider，不重试、不取消、不采纳、不改正文、
不写 Story Bible / Entity，无 migration、无 browser E2E。

## 实现边界

允许修改：

- 新增 `apps/web/src/lib/continuity-review-view.ts`
- `apps/web/src/lib/api.ts`
- 新增 `apps/web/test/continuity-review-view.test.ts`
- `docs/04`、`docs/07`、`docs/08`、`docs/09`
- `docs/automation/CURRENT.json`

不得修改：

- 后端只读 service / route、白名单、数据库和 migration；
- 页面、React component、client 之外的展示逻辑；
- 既有 Chapter Reviewer client、Candidate client 或错误响应形状；
- 除 `.tmp/` 外的临时探针、skip / fixme 或网络测试替身脚本；
- 已验收任务卡和历史摘要。

## 类型与 parser

`continuity-review-view.ts` 必须定义并导出：

```ts
export type ContinuityReviewTaskStatus =
  | 'queued'
  | 'processing'
  | 'succeeded'
  | 'failed'
  | 'cancelled';

export type ContinuityReviewTaskStep = 'execute_continuity_review';
export type ContinuityReviewRunStatus = 'running' | 'succeeded' | 'failed';
export type ContinuityReviewSeverity = 'low' | 'medium' | 'high';
export type ContinuityReviewCategory =
  | 'realm'
  | 'power'
  | 'resource'
  | 'item'
  | 'knowledge'
  | 'timeline'
  | 'foreshadow';
```

`parseContinuityReview(body)` 只接受：

```ts
{
  review: {
    task: {
      status: ContinuityReviewTaskStatus;
      currentStep: ContinuityReviewTaskStep | null;
      errorCode: string | null;
    };
    run: null | {
      id: string;
      status: ContinuityReviewRunStatus;
      passed: boolean | null;
      issueCount: number;
      memoryTruncated: boolean;
      errorCode: string | null;
      attemptNo: number;
      createdAt: string;
      startedAt: string;
      finishedAt: string | null;
      issues: Array<{
        severity: ContinuityReviewSeverity;
        category: ContinuityReviewCategory;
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

严格要求：

1. 最外层、`review`、`task`、`run`、每条 issue 只允许契约中的字段；
   未知字段、Symbol 键或敏感字段扩展必须整份拒绝。可复用现有 exact-key
   helper，但不得依赖后端类型包做运行时类型断言。
2. `task.status`、`currentStep`、`run.status`、severity、category 必须命中
   上述白名单；未知值整份拒绝。
3. `run.id` 必须是 UUID；`attemptNo` 必须是正安全整数；`issueCount` 必须是
   非负安全整数；三个时间戳必须可解析，`finishedAt` 可 null。
4. 每条 issue 的文本字段必须为非空字符串；引用数组必须是 string / number
   数组且每个元素类型正确，`relatedChapterNos` 使用正安全整数。
5. `status='succeeded'` 时 `passed` 必须为 boolean、`finishedAt` 非 null，
   `issueCount === issues.length`。
6. `status='running'` 时 `passed` 与 `finishedAt` 必须为 null，
   `issueCount=0` 且 `issues=[]`。
7. `status='failed'` 时 `passed` 必须为 null、`issues=[]`、
   `issueCount=0`；`finishedAt` 不得为 null。
8. `task` 在成功响应中始终存在；`run=null` 表示已入队但尚未创建 run。
9. parser 只返回重建后的白名单对象，绝不扩散额外属性。新增独立的
   payload error 类型，调用方统一收敛 `INTERNAL_ERROR`。

## fetch 边界

在 `apps/web/src/lib/api.ts` 增加：

```ts
fetchContinuityReview(
  workId: string,
  chapterId: string,
  candidateId: string,
  options?: { readonly signal?: AbortSignal },
): Promise<ContinuityReviewView>
```

对应：

```text
GET /api/works/:workId/chapters/:chapterId/candidates/:candidateId/continuity-review
```

要求：

1. 三个路径 id 先做本地 UUID 校验；非法值固定
   `ApiError('VALIDATION_FAILED', 400)`，不得发 fetch。
2. 只发 GET，不带 query / body；同源会话由既有 client 机制提供；
   `signal` 原样透传，不传时行为与既有只读 fetch 一致。
3. 成功只接受 HTTP 200；响应形状错误收敛为 `INTERNAL_ERROR`，不把半截
   review 返回给调用方。
4. 404 `CONTINUITY_REVIEW_NOT_FOUND` 原样保留；401 / 403 沿用现有稳定码；
   其它未知 404 码或非 200 成功码收敛 `INTERNAL_ERROR`。
5. `ApiErrorCode` 与中文错误文案增加
   `CONTINUITY_REVIEW_NOT_FOUND`，不加其它业务码。

## 测试

至少新增 12 条纯 client / parser 测试，不依赖数据库或浏览器：

1. `queued + run=null` 合法解析；
2. `failed + PROVIDER_ERROR` 合法解析，task / run 都保留稳定码；
3. `failed + LEASE_EXHAUSTED / LEASE_EXPIRED` 合法解析；
4. `running` 合法解析及不变量；
5. `succeeded + passed=true + issues=[]`；
6. `succeeded + passed=false + issues`，类别、严重度、引用与顺序原样返回；
7. 最外层 / review / task / run / issue 缺字段或类型错误整份拒绝；
8. 未知 task status / step、run status、severity、category 整份拒绝；
9. 额外字段（含 provider / model / prompt / inputSnapshot / lease /
   attemptToken）整份拒绝，不能只靠“丢弃未知字段”静默接受；
10. `issueCount` 不一致、非 succeeded 带 passed / finishedAt / issues、
    running finishedAt 非 null、failed finishedAt null 均拒绝；
11. UUID、正安全整数、非负安全整数、时间戳与引用数组边界；
12. fetch 成功解析；畸形 200 → `INTERNAL_ERROR`；
    404 `CONTINUITY_REVIEW_NOT_FOUND` 保留；401 / 403 / 未知码稳定；
    本地非法 id 不发 fetch；可选 signal 原样透传。

## 灵敏度

至少两项，执行后恢复：

1. 去掉 `issueCount === issues.length` 校验 → 对应的 succeeded 用例失败；
2. 允许任意额外字段 → 敏感字段 / exact-key 用例失败。

## 验证

数据库可用时执行：

```text
pnpm --filter @novel/web test -- test/continuity-review-view.test.ts
pnpm --filter @novel/web test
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

回归基线：

- workflow **1303**
- web **925**
- worker **75**
- 全仓 **2555**
- 九段 E2E **261**
- 空库 **25 / 35 / 40 / 121**
- 无 migration

新增测试应只增加 web 与全仓计数；若环境缺失，必须如实报告无法复跑项，
不得用环境失败冒充代码通过或失败，也不得使用 skip / fixme。

## 文档

- `docs/04` 新增验收编号从 `AT-WF-765` 开始；
- `docs/07` 记录 J 卡完成状态与下一小步；
- `docs/08` 记录严格 client 契约与错误映射；
- `docs/09` 更新完成能力、下一步、测试数、环境风险和决策日志。

## 不做

- UI / 页面 / client hook / 自动轮询；
- 新 browser E2E；
- 后端 service / API / DTO / 错误白名单变更；
- enqueue、Provider、retry、cancel、claim、takeover；
- 问题处置、自动采纳、正文改写、Story Bible / Entity / WorkSetting 写回；
- Coordinator / Runtime / ToolWorkflow；
- migration / 表 / 列 / 约束修改；
- RAG / 图谱；
- 推送远端。

## 交付

本地提交，不推送。汇报真实提交号、HEAD、工作区、client 文件名、严格 DTO
字段、错误映射、测试数、两项灵敏度、静态检查、build、九段 E2E、空库计数、
环境缺口与未做项。

## Codex 复审结果

- 2026-11-22：**本地复审通过**。
- 实现提交 `30c60ae` 只新增严格 client / parser、API 接线、22 条测试和文档；
  自动化状态提交 `a9bf829` 不计入产品实现。
- 后端 DTO、状态、step、severity 与 category 白名单逐项比对一致；
  `fetchContinuityReview` 的 200 解析、404 / 401 / 403 / 未知码映射与
  AbortSignal 透传成立。
- Codex 独立恢复 PostgreSQL 后实跑：目标测试 22/22、全仓 2577、九段 E2E
  261、空库 25 / 35 / 40 / 121；format / lint / typecheck / build /
  whitespace 全部通过。
- 两项灵敏度均命中并还原：移除 `issueCount === issues.length` 时 2 条失败；
  放开 exact-key / Symbol 拒绝时 3 条失败。
- 未发现阻断项。下一步只做只读 UI，不增加轮询、动作或写回。
