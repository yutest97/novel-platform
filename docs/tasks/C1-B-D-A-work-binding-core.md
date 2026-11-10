# Trae 任务卡：C1-B-D-A 一次性 Work 绑定核心

## 开始前

读取：

1. `AGENTS.md`
2. `docs/09-project-memory.md`
3. `docs/07-master-roadmap.md`
4. `docs/03-data-model.md` 中 Work / novel_runs / novel_artifacts
5. `docs/tasks/C1-B-C-E-outline-ui-e2e.md`
6. 本卡

基线：`ee220cc feat(web): add C1-B-C-E outline candidate UI and browser E2E`
已完成本地复审。执行方：Trae。工作区除 `.tmp/` 外必须干净；
未得到用户明确要求，不推送远端。

## 边界

本卡只建立“故事规划 run”与“正式 Work”之间可审计、一次性的绑定：

```text
completed Novel Run
+ approved Chapter Outline 当前 revision
+ same-author existing Work
→ append-only binding
```

本卡**不创建 Work**，不投影 Story Bible / Entity，不生成章节，不接
Coordinator / HTTP API / UI。后续卡才做投影、编辑与页面。

## Migration / 数据模型

新增 `novel_run_work_bindings`：

```text
id uuid primary key
run_id uuid not null
author_id uuid not null
work_id uuid not null
chapter_outline_artifact_id uuid not null
chapter_outline_revision_no integer not null
bound_at timestamptz not null default clock_timestamp()
```

约束：

- `UNIQUE(run_id)`：一个 run 最多绑定一次；
- `UNIQUE(work_id)`：一个 Work 最多由一个规划 run 初始化；
- `chapter_outline_revision_no >= 1`；
- `(run_id, author_id)` 复合外键到 `novel_runs`；
- `(work_id, author_id)` 复合外键到 `works`；
- `(chapter_outline_artifact_id, chapter_outline_revision_no)` 复合外键到
  `novel_artifact_revisions`；
- PostgreSQL 复合外键要求目标列有唯一键；如 `works` 尚无 `(id, author_id)`
  唯一键，可在同一 migration 增加冗余但必要的 `UNIQUE(id, author_id)`，
  不改变 Work 语义；
- 绑定必须引用同一 run / author 的 Chapter Outline，artifact type、
  approved 状态、当前 revision 由 INSERT guard 校验；
- binding append-only：UPDATE / DELETE 由触发器拒绝；
- 不修改 `novel_runs.work_id`，不改历史 migration。

新增 migration 后，空库计数按实际结果报告；预期业务表从 29 增为 **30**。

## 绑定门禁

只允许以下条件同时成立：

- run 属于作者且状态为 `completed`；
- Work 属于同一作者，未软删除；
- run 尚未绑定，Work 尚未绑定到其它 run；
- 同 run / author 有 `chapter_outline` artifact；
- artifact `status='approved'`；
- 绑定的 revision 等于 artifact `current_revision`；
- revision 的 `schema_version='chapter_outline@1.0.0'`，
  `source_agent='novel.outline.chapter'`；
- 同一事务再次读取时上述事实未变化。

错误码至少稳定区分：

```text
NOVEL_RUN_NOT_FOUND
WORK_NOT_FOUND
NOVEL_RUN_NOT_COMPLETED
NOVEL_ARTIFACT_DEPENDENCY_REQUIRED
NOVEL_RUN_ALREADY_BOUND
WORK_ALREADY_BOUND
NOVEL_RUN_WORK_BINDING_CONFLICT
```

跨作者、随机 Work / Run 对外可统一映射 404，但内部测试应能区分原因。

## 服务层

新增 `bindNovelRunToWorkCore`：

输入只允许：

```text
authorId
runId
workId
```

要求：

- 使用 Work 级 advisory lock + 事务；
- 锁序固定为 run → work → binding；
- 只从数据库推导 approved Chapter Outline 当前 revision，不接受客户端传
  artifactId / revisionNo；
- 同 run + 同 Work 重试返回 `deduplicated=true`；
- 同 run + 不同 Work → `NOVEL_RUN_ALREADY_BOUND`；
- 不同 run + 已绑定 Work → `WORK_ALREADY_BOUND`；
- 并发同请求最终最多一行；
- 并发不同 Work / 不同 Run 不能突破唯一约束；
- 失败不改 run / Work / artifact / revision / decision；
- 成功只新增 binding，不改其它业务表；
- 不写 prompt、正文或缓存。

新增只读：

```text
readNovelRunWorkBinding
readWorkBindingByRun
```

只返回白名单：

```text
bindingId
runId
authorId
workId
chapterOutlineArtifactId
chapterOutlineRevisionNo
boundAt
```

跨作者 / 不存在统一 404。

## 测试

至少覆盖：

1. completed run + approved Chapter Outline 当前 revision → 绑定成功；
2. 同 run / 同 Work 幂等，不新增第二行；
3. run 已绑定另一 Work → 409；
4. Work 已绑定另一 run → 409；
5. run 未 completed → 稳定错误且零写入；
6. Chapter Outline 缺失 / draft / rejected / pending → 拒绝；
7. 旧 Chapter Outline revision → 拒绝；
8. 跨作者 Run / Work / binding 读取统一 404；
9. 软删 Work → 拒绝；
10. binding UPDATE / DELETE 被数据库拒绝；
11. 并发同请求只产生一行；
12. 两个 run 并发抢同一 Work 只有一个成功；
13. 成功与所有失败场景均不改 run / Work / artifact / revision / decision；
14. 不创建 Work、Chapter、Story Bible、Entity 或正文。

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

- 全新空库运行 migration，报告实际 migrations / 表 / distinct 触发器 / CHECK；
- 六段既有浏览器 E2E **227** 回归通过（本卡无 UI）；
- 至少两项灵敏度：
  1. 去掉 Chapter Outline approved / current revision 门禁 →
     对应依赖测试失败；
  2. 去掉 `UNIQUE(work_id)` 或 binding append-only 触发器 →
     对应并发 / 改绑测试失败；
- 恢复后相关测试和全量检查重新全绿。

## 文档

更新：

- `docs/03`：binding 表、复合外键、append-only 与门禁；
- `docs/04`：C1-B-D-A 验收项；
- `docs/08`：绑定核心服务边界；
- `docs/09`：能力、数字、风险、决策与下一步；
- `docs/07`：C1-B-D-A 状态与后续 Story Bible 投影边界。

## 不做

- 创建 Work；
- Story Bible 投影 / 编辑 / revision；
- Chapter / Entity 写回；
- Coordinator / ToolWorkflow / HTTP API / UI；
- 新浏览器 E2E；
- RAG / 图谱；
- 推送远端。

## 交付

本地提交，不推送。汇报：

- 提交号、HEAD、工作区；
- migration / 表 / 约束 / 触发器；
- 绑定服务与只读 DTO；
- 一次性、并发、幂等、跨作者与零副作用证据；
- 全量单测、E2E 回归、空库计数、静态检查、build；
- 至少两项灵敏度；
- 未做项；
- 等待复审。
