# Trae 修复卡：C1-D-D-D-I-REV-01 稳定错误码白名单

## 来源

C1-D-D-D-I 首次 Codex 复审不通过。

- 实现基线：`210d15951978bde5b591056cc14403f54d7f6f35`
- 修复基线：`210d15951978bde5b591056cc14403f54d7f6f35`
- 复审结论：`changes_requested`

可复现问题：

1. `packages/workflow/src/novel/continuity-review-read.ts` 的
   `STABLE_CONTINUITY_REVIEW_ERROR_CODES` 遗漏了
   `PROVIDER_ERROR`，但
   `packages/workflow/src/novel/continuity-review-execution.ts` 会把非四个
   专用 `MODEL_*` 的 `ModelProviderError` 稳定落库为
   `PROVIDER_ERROR`；`continuity-review-lifecycle.ts` 的
   `SAFE_FAILURE_ERROR_CODES` 也明确允许该码。
2. 同一白名单遗漏了 `packages/workflow/src/queue.ts` 在租约重试用尽后写入
   的稳定任务码 `LEASE_EXHAUSTED`。
3. 因此合法的 failed task / run 经只读 API 返回
   `errorCode: null`。用 `PROVIDER_ERROR` 假事务探针实际得到：

   ```json
   {
     "task": {
       "status": "failed",
       "currentStep": "execute_continuity_review",
       "errorCode": null
     },
     "run": {
       "status": "failed",
       "passed": null,
       "errorCode": null
     }
   }
   ```

这违反 C1-D-D-D-I 的 failed 状态应返回稳定 `errorCode` 契约。提交中的第 4 条
只覆盖 `MODEL_TIMEOUT`，第 7 条只覆盖未知内部值，没有覆盖真实 Provider
通用失败与队列租约耗尽。

## 只改什么

只修 Continuity review 只读 DTO 的稳定错误码白名单和对应测试 / 文档。

允许修改：

- `packages/workflow/src/novel/continuity-review-read.ts`
- `apps/web/test/continuity-review-api.test.ts`
- `docs/04`、`docs/07`、`docs/08`、`docs/09` 与
  `docs/automation/CURRENT.json`

不得修改：

- Continuity 执行、生命周期、Workflow、Worker、任务队列或数据库结构；
- API 路径、请求 / 响应字段形状、404 语义、latest 选择、作者隔离、issue DTO；
- 页面 / client / E2E；
- 已验收 migration、历史摘要或无关自动化脚本。

## 修复要求

1. `STABLE_CONTINUITY_REVIEW_ERROR_CODES` 至少补齐且保留：
   - `PROVIDER_ERROR`
   - `LEASE_EXHAUSTED`
   - 既有 `LEASE_EXPIRED`
2. task 与 run 的 `errorCode` 都必须通过同一白名单；未知 / 内部值继续
   收敛为 `null`，不得原样回显。
3. 白名单应覆盖当前连续性执行 + 任务队列实际可产生的稳定安全码。若抽共享
   常量会扩大改动面，可以保持本卡局部常量，但必须用测试锁住本轮两个缺口。
4. 不改变 DTO 字段、字段顺序、时间格式、issue 映射或零写入行为。

## 必补测试

至少新增或扩展现有真实 PostgreSQL + route handler 测试：

1. task / run 均为 `failed + PROVIDER_ERROR` 时，task 与 run 都原样返回
   `PROVIDER_ERROR`，不得变成 `null`。
2. task 为 `failed + LEASE_EXHAUSTED` 时返回
   `LEASE_EXHAUSTED`；run 侧既有 `LEASE_EXPIRED` 仍返回原值。
3. 未知内部错误码仍返回 `null`，响应正文不包含原值。
4. 既有 queued / succeeded / failed(MODEL_TIMEOUT) / running、latest、
   404 隔离、权限、脱敏、零写入与旧接口回归全部保留并通过。

## 灵敏度

至少两项，执行后恢复：

1. 从白名单删除 `PROVIDER_ERROR` → 第 1 条失败。
2. 从白名单删除 `LEASE_EXHAUSTED` → 第 2 条失败。

## 验证

数据库可用时执行：

```text
pnpm --filter @novel/web test -- test/continuity-review-api.test.ts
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
- web **923**
- worker **75**
- 全仓 **2553**
- 九段 E2E **261**
- 空库 **25 / 35 / 40 / 121**
- 无 migration

若本机只恢复失败环境而未改变代码，应明确标注环境阻塞；不得用 `skip` /
`fixme` 掩盖真实数据库测试。

## 文档

- 更新 `docs/04` 的失败复审与 REV 验收，新增编号从 `AT-WF-760` 开始；
- 更新 `docs/07` 的 C1-D-D-D-I / REV 状态与测试数；
- 更新 `docs/08` 的稳定错误码白名单契约；
- 更新 `docs/09` 的状态、下一步、测试数字与决策日志。

## 交付

本地提交，不推送。汇报真实提交号、HEAD、工作区、两个缺口的正反例、
灵敏度、测试数、九段 E2E、空库计数、静态检查、build 和未做项。

## Codex 复审结果

- 2026-11-22：**本地复审通过**。
- `2c69a79e9452cec3a4a18dfe1a8cda49984978f2` 只修改
  `continuity-review-read.ts` 的稳定错误码白名单、API 测试和四份项目文档；
  `CURRENT.json`、本任务卡与桥接提交未计入任务实现。
- 生产来源核对：执行层写 `PROVIDER_ERROR`；队列写 `LEASE_EXHAUSTED` /
  `LEASE_EXPIRED`；生命周期写 `LEASE_EXPIRED`。task / run 继续共用同一
  白名单，未知值仍收敛为 `null`。
- 无数据库生产函数探针：`PROVIDER_ERROR`、`LEASE_EXHAUSTED`、
  `LEASE_EXPIRED` 在 task / run 均原样返回；`SOME_INTERNAL_DB_DETAIL`
  在 task / run 均为 `null`。
- 灵敏度：临时移除 `PROVIDER_ERROR` 后仅该码变为 `null`；恢复后移除
  `LEASE_EXHAUSTED` 后仅该码变为 `null`；再次恢复后四项结果全部正确。
- 测试清单：目标 API 文件从 16 条增至 18 条；workflow **1303**、
  web **925** 的 Vitest 收集数已独立核对，component 合计为全仓 **2555**；
  worker **75** 未被本提交修改，沿用既有基线。
- `format:check`、lint、typecheck、build、`git show --check` 与
  `git diff --check` 通过。
- 环境缺口：本机 PostgreSQL 端口未监听，且没有 Docker / psql / pg_ctl；
  Node 为 v26.10.0（项目要求 22.22.2）。因此真实 PostgreSQL 测试、九段 E2E
  与空库迁移本轮未独立复跑，不能声称已执行；该环境缺口不改变代码审查结论。
