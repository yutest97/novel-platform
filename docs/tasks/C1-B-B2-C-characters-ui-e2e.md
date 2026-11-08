# Trae 任务卡：C1-B-B2-C Characters 候选 UI 与 E2E

## 开始前

读取：

1. `AGENTS.md`
2. `docs/09-project-memory.md`
3. `docs/07-master-roadmap.md`
4. `docs/tasks/C1-B-B2-A-characters-artifact-agent.md`
5. `docs/tasks/C1-B-B2-B-characters-runtime-api.md`
6. 本卡

基线：`9da810e C1-B-B2-B: Characters Coordinator、动态 allowedTools 与只读 API`。
执行方：Trae。工作区除 `.tmp/` 外必须干净；未得到用户明确要求，不推送远端。

## 边界

本卡完成作者可见的 Characters 候选纵向切片：

```text
approved Concept + approved World
→ Characters 候选生成
→ 角色卡展示
→ 作者批准 / 退回
→ run 继续或重做
```

复用 B2-B 已交付的 GET API、通用 decision API、Runtime 与 `mock-characters`。

不改数据库、Characters Agent、Coordinator action 契约或正式 Entity 写回。

## 前端 decision client

B2-B 已交付严格 GET parser / `fetchCharactersArtifact`；本卡补：

```text
ChapterCharactersDecisionResult
parseChapterCharactersDecisionResult
decideCharactersArtifact
```

要求：

- 请求继续走通用：
  `POST /api/novel-runs/:runId/artifacts/:artifactId/decision`；
- 请求体只含 `{ expectedVersion, revisionNo, decision }`；
- 不发送 `artifactType`；
- 响应必须校验 status === decision、UUID、revision、runVersion、时间戳、
  `deduplicated` boolean；
- 畸形成功响应收敛 `INTERNAL_ERROR`，409 稳定码原样保留。

## 纯展示策略

新增 `apps/web/src/lib/novel-characters-view.ts`：

- Characters 四个状态的固定中文标签与说明；
- 版本文字 `版本 vN · revision N`；
- 批准 / 退回成功提示；
- 404 信息态与冲突码判定；
- 按钮双门禁：
  - run `waiting_approval`
  - Characters `pending_approval`
- 角色类型中文标签：protagonist / antagonist / supporting；
- 旧响应序号判定。

## 页面

在 `/novel-runs/[runId]`，World approved 后才读取 Characters：

- Concept / World 卡继续保留，既有行为不回归；
- World 未 approved 时只显示固定等待态，不请求 Characters；
- Characters 卡读取中、404、5xx / parser 失败、draft、pending、approved、rejected
  各有固定展示；
- 每张角色卡展示：
  - role 中文徽章；
  - name / characterKey（key 仅作稳定标识，可弱化展示）；
  - identity / appearance；
  - personality 列表；
  - coreGoal / motivation / innerConflict；
  - secret 或“未填写故事内秘密”；
  - growthArc；
  - relationships；
- relationship 的 `targetKey` 必须解析成同候选中的 name；未知 targetKey 显示安全
  回退“未知角色”，不能渲染为 HTML；
- characters 2..12 张卡按服务端顺序展示；
- 显示 `worldArtifactId / worldRevisionNo` 的版本 provenance，可弱化为
  “基于世界观版本 vN”；
- 全部角色字段使用 React 文本节点 + `pre-wrap`；
- 不使用 `dangerouslySetInnerHTML`；
- 不显示 prompt、provider / model、stateSummary、step decision、租约或 Key。

批准 / 退回：

- 按钮只在正确 run + Characters 状态出现；
- in-flight 去重，同时只发一个 decision；
- 409 / stale / already decided 后重读 run + Concept + World + Characters；
- 失败保留已加载角色候选，显示局部错误；
- 读取失败不清空 Concept / World / 已加载 Characters。

## 请求隔离

run / Concept / World / Characters 各用独立单调序号 + AbortController。

- Characters 响应必须同时校验 run 序号、World 序号与当前 approved World 的
  `artifactId + revisionNo`；
- 快速切换、重新读取、hidden / visible 时旧 Characters 响应不得覆盖新状态；
- 页面隐藏时暂停轮询与后续读取，恢复可见立即刷新四处数据；
- 卸载时 abort 请求、清理 timer 与 visibility 监听；
- 同一候选重新读取不能只靠 artifactId 判定新旧。

## E2E 编排

新增 `@characters` spec，编排扩成四段：

```text
pass A：mock-questions，排除非 concept / world / characters
pass B：mock-concept，运行 @concept
pass C：mock-world，运行 @world
pass D：mock-characters，运行 @characters
```

每段使用干净数据库状态与同一套凭据准备流程；不得根据调用次数或随机值切换 Mock。

## 浏览器 E2E

新增 `apps/web/e2e/novel-characters-flow.spec.ts`，至少覆盖：

1. 真实闭环：新小说 → 批准 Concept → 批准 World → Characters pending →
   角色卡完整展示 → 批准 → run completed；
2. Characters 退回 → revision 2 → 再批准 → completed；
3. 双击 / 同时点两个按钮只发一个 decision；
4. 409 / stale 后提示并重读 run + Concept + World + Characters，再批准成功；
5. 无 Characters 候选显示信息态而不是错误；
6. 读取失败保留已加载角色卡并显示局部“重新读取”；
7. `<script>` / `<img onerror>` 在角色字段中只显示文本，无元素执行；
8. hidden 暂停四处轮询，visible 立即刷新；
9. 迟到的旧 Characters / run 响应不覆盖新状态；
10. 375 宽无横向溢出；
11. World 未 approved 时不请求、不展示可决定的 Characters；
12. 按钮只在正确 run + artifact 状态出现；
13. relationship targetKey 正确显示人物名，未知 key 使用安全回退；
14. 第 13 个角色或非法 DTO 被 parser 拒绝，页面进入局部错误而不是渲染半份数据。

## 单元测试

至少覆盖：

- decision result 严格 parser 与请求体三字段；
- 状态 / role 标签、版本文字、按钮门禁、冲突判定、旧响应判定；
- relationship 名称解析与未知 key 回退；
- 页面无 `dangerouslySetInnerHTML`；
- 既有 Concept / World client / view 测试不回归。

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

- 空库保持 **18 migrations / 29 表 / 27 distinct 触发器 / 87 CHECK**；
- pass A / B / C / D 全部 exit=0，记录最终 E2E 总数；
- 至少两项灵敏度：
  1. 去掉按钮的 run / artifact 双门禁 → 对应 E2E 失败；
  2. 去掉 Characters 序号、abort，或 World dependency 校验 →
     迟到 / 旧 World 依赖隔离用例失败；
- 恢复后全量检查重新全绿。

## 文档

更新：

- `docs/04`：Characters UI 验收项；
- `docs/08`：Characters UI 与四段 E2E；
- `docs/09`：能力、测试数、E2E、灵敏度、风险、决策、下一步；
- `docs/07`：B2-C 状态与 B3 Plot 边界。

## 不做

- Work 绑定；
- Plot / Outline；
- 正式 Entity / 人物资料写回；
- 增量编辑、撤销 / 改判；
- RAG / 图谱；
- 新 migration 或后端契约变更；
- 推送远端。

## 交付

本地提交，不推送。汇报：

- 提交号、HEAD、工作区；
- decision client / 角色卡 / relationship 展示 / 请求隔离 / 四段 E2E；
- 状态与冲突处理、XSS 纯文本证据；
- 全量测试、E2E、空库计数、静态检查、build；
- 至少两项灵敏度；
- 未做项；
- 等待复审。
