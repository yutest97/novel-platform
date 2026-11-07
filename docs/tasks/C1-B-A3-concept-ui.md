# Trae 任务卡：C1-B-A3 Concept 候选 UI 与浏览器 E2E

## 开始前

读取：

1. `AGENTS.md`
2. `docs/09-project-memory.md`
3. `docs/07-master-roadmap.md`
4. `docs/tasks/C1-B-A2-coordinator-concept-tools.md`
5. 本卡

基线：`ae70630 C1-B-A2`。
执行方：Trae。工作区除 `.tmp/` 外必须干净；未得到用户明确要求，不推送远端。

## 目标

把已经存在的 Concept artifact GET / decision API 做成作者可操作的页面闭环：

```text
Coordinator 生成故事创意候选
→ 页面显示候选
→ 作者批准 / 退回重做
→ run 继续 / 重新生成
```

本卡只做前端、Worker 测试配置和 E2E；不改 Agent 契约、不改数据表。

## Worker Mock 配置

C1-B-A2 的 `createNovelMockProvider()` 默认 `questions` 模式，保证旧 C1-A E2E。
A3 必须让真实 Mock Worker 在概念 UI E2E 中使用 `concept` 模式：

- 新增明确配置，例如 `NOVEL_COORDINATOR_MODE=mock-questions|mock-concept`；
- 默认保持 `mock-questions` 以兼容现有 E2E；
- C1-B-A3 E2E 启动 Worker 时显式设置 `mock-concept`；
- 不得用全局调用次数、随机值或测试专用分支绕过 Provider；
- production 的 OpenAI-compatible Provider 不受影响。

## 前端 API 客户端

### 类型

- `NovelRunStatus` 增加 `waiting_approval`；
- 新增 `ChapterConceptArtifact` / `ChapterConceptDecision` 等前端 DTO；
- 内容字段与 A2 GET DTO 完全一致，不额外膨胀。

### 函数

```text
fetchConceptArtifact(runId, { signal? })
decideConceptArtifact(runId, artifactId, {
  expectedVersion,
  revisionNo,
  decision
})
```

- 严格解析响应字段；
- `decision` 只接受 approved / rejected；
- `content` 字段类型、数组、长度与 A1 Concept Schema 一致；
- 畸形响应映射 `INTERNAL_ERROR`；
- HTTP 404 保留 `NOVEL_ARTIFACT_NOT_FOUND`；
- 不把 prompt、provider/model、stateSummary、lease 带入前端类型。

## 页面

在 `/novel-runs/[runId]` 增加只读/确认区，不改固定问答区。

状态：

| 条件 | 展示 |
| --- | --- |
| 正在读取 | 正在读取故事创意候选… |
| 404 | 还没有故事创意候选 |
| draft | 候选已生成，等待进入确认 |
| pending_approval | 待你确认故事方向 |
| approved | 故事方向已确认 |
| rejected | 已退回重做，等待 Coordinator 重新生成 |
| 5xx / 解析失败 | 候选读取失败 + 局部「重新读取」 |

候选卡片字段：

```text
标题建议
一句话 hook
核心冲突
目标读者
叙事基调
卖点列表
主题列表
阅读承诺
开放问题
版本 vN
```

交互：

- 只在 run `waiting_approval` + artifact `pending_approval` 时显示按钮；
- 两个按钮：
  - 「批准这个方向」→ `approved`
  - 「退回重做」→ `rejected`
- 提交中禁用两个按钮；
- 批准成功后 run 恢复 queued，重新启动 run 轮询；
- 拒绝成功后 run 恢复 queued，提示“等待重新生成”；
- 409 / stale 时提示并重新读取 run + artifact；
- 读取失败不清空已有候选，显示局部错误；
- 版本号 `version` / `revisionNo` 必须来自服务端响应；
- 页面刷新后从 GET 恢复，不使用 localStorage / sessionStorage。

纯文本安全：

- 所有候选字段、问题、evidence 文本走 React 文本节点；
- 不使用 `dangerouslySetInnerHTML`；
- 换行用 `white-space: pre-wrap`；
- E2E 插入 `<script>` / `<img onerror>` 文本，页面只能显示原文，不能生成元素。

## 请求隔离与轮询

- run 轮询继续 1s → 2s → 5s；
- artifact 读取使用独立单调 seq + AbortController；
- 决策提交不直接覆盖其它候选字段，成功后重读 run + artifact；
- 同一候选批准 / 退回复用一个 in-flight ref，双击只发一个请求；
- 切换 run、页面卸载、run 终态时清理 artifact 请求与定时器；
- 页面 hidden 时暂停；
- 恢复 visible 立即刷新 run + artifact；
- 旧 artifact 响应不得覆盖新 run / revision。

## 测试

### 纯函数

1. 状态标签和说明；
2. Concept 响应严格解析；
3. 畸形字段、非法 status、decision、revision 拒绝；
4. 超长摘要 / 空字段拒绝；
5. 按钮可见性：仅 waiting_approval + pending；
6. 版本号 / revision 文案；
7. 错误码中文映射；
8. 请求退避边界；
9. 文本是否可安全展示；
10. 旧 artifact / decision 响应序号判定。

### 页面 / E2E

至少覆盖：

1. 新小说 → Coordinator 生成 Concept → 候选卡显示；
2. 批准 → run queued → 后续 finish；
3. 退回 → run queued → revision 2 → 再批准；
4. 请求重复 decision 只发一个请求；
5. 409 后重新读取；
6. 无候选 / 404 信息态；
7. 读取失败局部重试；
8. XSS 证据；
9. hidden 暂停、visible 恢复；
10. 旧 run / artifact 响应晚返回不覆盖；
11. 移动端不撑破；
12. 管理员 / 未登录由既有鉴权覆盖。

E2E 使用真实 web + Worker + `mock-concept` Provider。不得用整个组件 mock 替代页面。

## 不做

- World / Character / Plot / Outline；
- Work 创建 / 绑定；
- 增量编辑候选；
- 撤销 / 改判；
- RAG / 图谱；
- 新 Agent / 新 migration；
- 推送远端。

## 文档与验证

更新 `docs/03`（如无 schema 变化明确不改表）、`docs/04`、`docs/07`、`docs/08`、`docs/09`。

```bash
pnpm --filter @novel/web test
pnpm --filter @novel/web typecheck
pnpm --filter @novel/worker test
pnpm format:check
pnpm lint
pnpm typecheck
pnpm build
git diff --check
git show --check
```

必须：

- 全量单测；
- 完整浏览器 E2E；
- 空库 migration 回归；
- 至少两次灵敏度验证。

建议灵敏度：

1. 允许非 pending 状态显示 decision 按钮 → 门禁用例失败；
2. 去掉 artifact 请求序号 / abort → 旧响应覆盖用例失败；
3. 用 `dangerouslySetInnerHTML` → XSS 用例失败。

## 交付

本地提交，不推送。汇报：

- 提交号、HEAD、工作区；
- Worker Mock 配置；
- 前端 API / 解析；
- Concept 卡片 / 批准拒绝 / 冲突恢复；
- 单测、E2E、format / lint / typecheck / build；
- 灵敏度结果；
- 未做项；
- 等待复审。
