# Trae 任务卡：C1-B-C-E 三级大纲候选 UI 与 E2E

## 开始前

读取：

1. `AGENTS.md`
2. `docs/09-project-memory.md`
3. `docs/07-master-roadmap.md`
4. `docs/tasks/C1-B-C-D-outline-runtime-api.md`
5. 本卡

基线：`053afdb C1-B-C-D: 三级大纲 Runtime 与 API` 已完成本地复审。
执行方：Trae。工作区除 `.tmp/` 外必须干净；未得到用户明确要求，不推送远端。

## 边界

本卡完成作者可见的三级大纲纵向切片：

```text
approved Plot
→ Master Outline 候选展示 / 批准 / 退回
→ approved Master
→ Volume Outline 候选展示 / 批准 / 退回
→ approved Volume
→ Chapter Outline 候选展示 / 批准 / 退回
→ approved Chapter → finish
```

复用 C1-B-C-D 的三个 GET API、通用 decision API、Coordinator 1.5 与
`mock-outlines`。

不改数据库、Server / Runtime / Agent 契约，不创建 Work，不写 Story Bible /
Entity，不生成正文。

## 前端 client / parser

在 `apps/web/src/lib/api.ts` 新增 Master / Volume / Chapter Outline 的严格类型、
parser、fetch 与 decision client。

每个 DTO 只接受 12 个白名单字段：

```text
artifactId
runId
status
currentRevision
revisionNo
schemaVersion
content
sourceAgent
sourceAgentVersion
上游依赖 artifactId
上游依赖 revisionNo
decision
```

上游依赖分别为：

```text
master_outline  → plotArtifactId / plotRevisionNo
volume_outline → masterOutlineArtifactId / masterOutlineRevisionNo
chapter_outline → volumeOutlineArtifactId / volumeOutlineRevisionNo
```

要求：

- `currentRevision === revisionNo`；
- 固定 schema / source agent：
  `master_outline@1.0.0 / novel.outline.master`、
  `volume_outline@1.0.0 / novel.outline.volume`、
  `chapter_outline@1.0.0 / novel.outline.chapter`；
- UUID、正整数 revision、可解析时间戳；
- status 四态；approved / rejected 必须与 decision 自洽；draft / pending 必须无
  decision；
- 未知字段、非法数组 / 文本 / ordinal 全部拒绝；
- 畸形成功响应收敛 `INTERNAL_ERROR` 500，不回显原内容；
- 404 保留 `NOVEL_ARTIFACT_NOT_FOUND`；409 稳定码原样保留；
- decision 请求体只发送 `{ expectedVersion, revisionNo, decision }`。

Content parser 必须沿用 direct service 的语义：

- Master：themes / characterArcs / acts / openQuestions，act ordinal 连续，
  characterKey 命中当前 approved Characters；
- Volume：卷数 1..12、ordinal 连续、characterKeys 命中 Characters；
- Chapter：volumes / ordinal / 顺序与当前 approved Volume 完全一致，
  chapterNo 全书连续、chapter title 全书唯一、scene ordinal 连续、
  characterKey 命中 Characters。

跨候选依赖由页面额外校验，不能只相信 DTO 内 id。

## 展示策略

新增：

```text
apps/web/src/lib/novel-outline-view.ts
```

至少包含：

- 三类候选四状态中文标签 / 说明；
- `版本 vN · revision N`；
- Master 来源：`基于剧情版本 vN`；
- Volume 来源：`基于全书结构版本 vN`；
- Chapter 来源：`基于分卷结构版本 vN`；
- 三类批准 / 退回提示；
- 404 / 冲突码 / 旧序号判定；
- 按钮双门禁：run `waiting_approval` + 对应候选 `pending_approval`；
- Master / Volume / Chapter 与当前 approved 上游的
  `artifactId + revisionNo` 比较；
- 稳定排序与人物名解析；未知 characterKey 回退「未知角色」。

## 页面

在 `/novel-runs/[runId]` 保留既有 Concept / World / Characters / Plot 卡，新增：

1. Master Outline 卡：Plot approved 后才请求；
2. Volume Outline 卡：Master approved 后才请求；
3. Chapter Outline 卡：Volume approved 后才请求。

每张卡覆盖：

- loading / 404 / 5xx / parser 失败 / draft / pending / approved / rejected；
- 完整内容；
- `版本 vN · revision N`；
- 上游依赖版本；
- 决定时间；
- 批准 / 退回按钮；
- 409 / stale / already decided 后的全链重读；
- 局部读取失败保留已有候选，并提供局部重试。

Master 展示 themes、centralQuestion、characterArcs、acts、ending、openQuestions。
Volume 展示 overview、每卷 purpose / conflict / escalation / climax / outcome /
人物名。
Chapter 展示 overview、每卷章节、chapterNo、goal / conflict / outcome、
scenes、foreshadowing 与人物名。

所有内容使用 React 文本节点和 `pre-wrap`，禁止 `dangerouslySetInnerHTML`。
不显示 prompt、provider / model、stateSummary、step decision、租约、原始响应
或正文。

## 请求隔离

run / Concept / World / Characters / Plot / Master / Volume / Chapter
共八路独立单调序号 + AbortController。

- Master 响应必须通过八路序号，并匹配当前 approved Plot id + revision；
- Volume 响应必须匹配当前 approved Master id + revision；
- Chapter 响应必须匹配当前 approved Volume id + revision；
- hidden 暂停八路请求，visible 立即刷新；
- 卸载 abort 八路 controller，清理 timer / listener；
- 同一候选重读不能只靠 artifactId 判新旧；
- 上游未 approved / 缺失 / 404 时清空并作废所有下游候选。

## 决策

- 三类 decision 复用通用 POST 路由；
- 同卡双击 / 两个按钮并发只发一个请求；
- in-flight 时双按钮禁用；
- 成功后只局部更新对应状态 / decision，随后由轮询重读八路；
- 409 / stale 提示后重读八路；
- 失败保留已有候选；
- 批准后立即关闭该卡操作按钮；退回后等待 revision N+1。

## E2E 编排

新增 `@outlines` spec，并扩为六段：

```text
A: mock-questions
B: mock-concept
C: mock-world
D: mock-characters
E: mock-plot
F: mock-outlines
```

既有 A–E 必须排除 `@outlines`。F 使用干净数据库与 `mock-outlines` 全链。

## 浏览器 E2E

至少覆盖：

1. Plot approved → Master 全字段展示 → 批准 → Volume → 批准 → Chapter → 批准 →
   finish；
2. Master 退回 → revision 2 → 再批准，后续只使用新 revision；
3. Volume 退回 → revision 2 → 再批准；
4. Chapter 退回 → revision 2 → 再批准；
5. 三类双击 / 双按钮并发只发一个 decision；
6. 409 / stale 后重读八路并恢复；
7. 三类 404 信息态；
8. 读取失败保留候选并局部重试；
9. `<script>` / `<img onerror>` 在 Master / Volume / Chapter 中都只显示原文；
10. hidden 暂停八路，visible 立即刷新；
11. 迟到旧候选 / 旧上游响应不覆盖新状态；
12. 上游未 approved 时不请求、不展示下一层候选；
13. 三类按钮只在正确 run + artifact 状态出现；
14. Master / Volume / Chapter 的依赖 id + revision 不匹配时不展示；
15. 375 宽无横向溢出；
16. parser 拒绝坏 ordinal / chapterNo / scene / 悬空 characterKey；
17. 页面与截图不含口令、邮箱、Cookie、token、prompt、provider 或 model。

## 单测

至少覆盖：

- 三类 DTO / content 严格 parser；
- 三字段 decision 请求体与严格响应；
- 状态、版本、来源、门禁、冲突与旧序号策略；
- 三类依赖匹配；
- 排序与人物名解析；
- 页面无 `dangerouslySetInnerHTML`；
- 既有 Concept / World / Characters / Plot UI / client 测试不回归。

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

- 不新增 migration：空库保持
  **22 migrations / 29 表 / 27 触发器 / 87 CHECK**；
- A–F 六段浏览器 E2E 全部 exit=0，报告最终总数；
- 至少两项灵敏度：
  1. 去掉三类按钮的 run / artifact 双门禁 → 对应 E2E 失败；
  2. 移除八路序号 / abort 或任一上游依赖 id + revision 校验 →
     迟到 / 旧依赖隔离 E2E 失败；
- 恢复后相关测试与全量检查重新全绿。

## 文档

更新：

- `docs/04`：大纲 UI 验收项；
- `docs/08`：三级大纲 UI、八路请求隔离与六段 E2E；
- `docs/09`：能力、测试数、E2E、灵敏度、风险、决策与下一步；
- `docs/07`：C1-B-C-E 状态与 C1-B-D 边界；
- 不改 `docs/03`（本卡无数据域变化）。

## 不做

- Work 绑定；
- Story Bible / 正式 Entity 投影；
- 正文生成；
- 增量编辑、撤销 / 改判；
- RAG / 图谱；
- 新 migration / 后端契约变更；
- 推送远端。

## 交付

本地提交，不推送。汇报：

- 提交号、HEAD、工作区；
- client / parser / 展示策略 / 三张卡 / 八路隔离 / 六段 E2E；
- 状态、冲突、依赖与纯文本 XSS 证据；
- 全量单测、E2E、空库计数、静态检查、build；
- 至少两项灵敏度；
- 未做项；
- 等待复审。
