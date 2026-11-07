# Trae 任务卡：C1-B-B1-B2 Worldbuilding 候选 UI 与 E2E

## 开始前

读取：

1. `AGENTS.md`
2. `docs/09-project-memory.md`
3. `docs/07-master-roadmap.md`
4. `docs/tasks/C1-B-B1-B1-worldbuilding-runtime-api.md`
5. `docs/tasks/C1-B-B1-B1-REV-01-freeze-coordinator-v1-1-schema.md`
6. 本卡

基线：`358ea21 C1-B-B1-B1-REV-01: 冻结 Coordinator 1.1 输出 Schema 的工具枚举`。
执行方：Trae。工作区除 `.tmp/` 外必须干净；未得到用户明确要求，不推送远端。

## 边界

本卡只做作者可见的 Worldbuilding 候选纵向切片：

```text
Concept approved
→ World 候选生成
→ 候选卡展示
→ 作者批准 / 退回
→ run 继续或重做
```

复用 B1-B1 已交付的 `GET artifacts/world`、通用 decision API、Runtime 和
`mock-world`。不改数据库、World Agent、Coordinator action 契约或正式设定写回。

## API 客户端

在 `apps/web/src/lib/api.ts` 增加严格 DTO / Parser：

```text
ChapterWorldContent
ChapterWorldArtifact
ChapterWorldDecisionResult
parseChapterWorldContent
parseChapterWorldArtifact
fetchWorldArtifact
```

World content 只接受：

```text
overview            1..600
coreRules          3..8 条，每条 1..200
locations          3..10 条，每条 1..120
factions           2..8 条，每条 1..120
history            1..600
constraints        3..8 条，每条 1..200
openQuestions      0..5 条，每条 1..200
```

Artifact DTO 必须严格拒绝未知字段，并校验：

- 状态枚举、`currentRevision === revisionNo`；
- `schemaVersion === 'world@1.0.0'`；
- `sourceAgent === 'novel.world'`；
- `decision` 与 `approved / rejected` 状态自洽；
- `conceptArtifactId` / `conceptRevisionNo` 为正数 / UUID；
- 时间戳可解析；
- 解析失败统一收敛为 `INTERNAL_ERROR`，404 保留
  `NOVEL_ARTIFACT_NOT_FOUND`。

decision 请求继续使用：

```text
POST /api/novel-runs/:runId/artifacts/:artifactId/decision
{ expectedVersion, revisionNo, decision }
```

前端不得发送 `artifactType`。可以提取通用 decision result parser，但既有 Concept
函数、字段与错误处理不得回归。

## 纯展示策略

新增 `apps/web/src/lib/novel-world-view.ts`，不依赖 DOM / React，至少提供：

- World 状态标签与说明；
- 按钮门禁：仅 run `waiting_approval` 且 World `pending_approval`；
- 版本文案：`版本 vN · revision N`；
- 批准 / 退回成功提示；
- 404 信息态与冲突类错误判定；
- 是否为旧响应的单调序号判定。

状态文案建议：

| 状态 | 展示 |
| --- | --- |
| draft | 世界观候选已生成，等待进入确认 |
| pending_approval | 待你确认世界观规则 |
| approved | 世界观已确认 |
| rejected | 已退回重做，等待 Coordinator 重新生成 |

## 页面

在 `/novel-runs/[runId]` 增加 World 候选卡：

- Concept 卡继续保留，不改其既有行为；
- Concept approved 后开始读取 World；未到该阶段可显示等待态，
  不得用虚构候选填充；
- 读取中、404、网络 / 5xx、draft、pending、approved、rejected 各有固定展示；
- 展示全部 World 字段：总览、核心规则、关键地点、势力、历史、限制与代价、
  待作者判断的问题；
- 数组字段逐项展示，空 `openQuestions` 显示明确空态；
- 全部内容使用 React 文本节点与 `white-space: pre-wrap`，禁止
  `dangerouslySetInnerHTML`；
- 不展示 prompt、provider / model、stateSummary、step decision 或租约；
- 批准 / 退回按钮必须有 in-flight 去重；失败保留已有候选并显示局部错误；
- 409 / stale / already decided 后重新读取 run + concept + world，再允许决定；
- 读取失败不清空 Concept、World 已加载内容或页面其它状态。

## 请求隔离

run、Concept、World 分别使用独立单调序号与 AbortController：

- 切换 / 重新读取 World 时，旧 World 响应不能覆盖新内容；
- 旧 run 响应对应的 World 响应必须整体丢弃；
- 页面隐藏时暂停轮询与在途后续读取，恢复可见立即刷新；
- 卸载时清理 timer、abort 请求与 visibility / focus 监听；
- 同一 World 候选“重新读取”与“离开后再返回”必须靠序号区分，不能只比较 id。

## Worker Mock / E2E 编排

使用现有 `NOVEL_COORDINATOR_MODE=mock-world`，E2E 分为三段：

```text
pass A：mock-questions，运行非 @concept / 非 @world 用例
pass B：mock-concept，运行 @concept
pass C：mock-world，运行 @world
```

不得用随机行为或调用次数切换 mock。每段使用干净数据库状态与同一套凭据准备流程。

## 浏览器 E2E

新增 `apps/web/e2e/novel-world-flow.spec.ts`，标记 `@world`，至少覆盖：

1. 真实闭环：新小说 → Concept pending → 批准 → World pending → 字段展示 →
   批准 → run completed；
2. World 退回 → revision 2 → 再批准 → completed；
3. 同一候选双击 / 两按钮并发只发一次 decision；
4. 409 / stale 后提示并重读 run + concept + world，再批准成功；
5. 无 World 候选显示信息态而不是红色错误；
6. 读取失败保留已加载 World 候选并显示局部“重新读取”；
7. `<script>` / `<img onerror>` 在 World 字段中只显示为文本，无元素执行；
8. hidden 暂停轮询，visible 立即刷新；
9. 迟到 World / run 响应不覆盖新状态；
10. 375 宽无横向溢出；
11. 未批准 Concept 时不展示可决定的 World；
12. 批准 / 退回按钮只在正确 run + artifact 状态出现。

## 单元测试

至少覆盖：

- World 内容严格 parser 的全部字段、数量、长度与未知字段；
- schema / source agent / decision 状态一致性；
- API 解析失败收敛与 404 保留；
- 状态标签、版本文字、按钮门禁、冲突判定；
- 请求序号边界；
- Concept 既有 parser / UI 测试不回归。

## 验证

```bash
pnpm --filter @novel/web test
pnpm --filter @novel/web typecheck
pnpm test
pnpm format:check
pnpm lint
pnpm typecheck
pnpm build
git diff --check
git show --check
```

必须：

- 空库保持 **17 migrations / 29 表 / 27 distinct 触发器 / 87 CHECK**；
- pass A / B / C 全部 exit=0，记录新增 E2E 总数；
- 至少两项灵敏度：
  1. 去掉按钮的 run / artifact 双重门禁 → 对应 E2E 失败；
  2. 去掉 World 请求序号或 abort → 迟到响应用例失败；
- 恢复后全量检查重新全绿。

## 文档

更新：

- `docs/04`：World UI 验收项；
- `docs/08`：World UI 与 E2E 模式；
- `docs/09`：能力、当前下一步、测试数、灵敏度、风险与决策；
- `docs/07`：B1-B2 状态与后续 Character 边界。

## 不做

- Work 绑定；
- Character / Plot / Outline；
- 正式 WorldSetting / Entity 写回；
- World 增量编辑、撤销 / 改判、重做按钮；
- RAG / 图谱；
- 新 migration 或后端契约变更；
- 推送远端。

## 交付

本地提交，不推送。汇报：

- 提交号、HEAD、工作区；
- API parser / 页面 / 请求隔离 / E2E 编排；
- 状态与冲突处理、XSS 纯文本证据；
- 全量测试、三段 E2E、migration 计数、静态检查、build；
- 至少两项灵敏度；
- 未做项；
- 等待复审。
