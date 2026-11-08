# Trae 任务卡：C1-B-B3-A Plot Artifact 与 Agent

## 开始前

读取：

1. `AGENTS.md`
2. `docs/09-project-memory.md`
3. `docs/07-master-roadmap.md`
4. `docs/tasks/C1-B-B2-A-characters-artifact-agent.md`
5. `docs/tasks/C1-B-B2-C-characters-ui-e2e.md`
6. 本卡

基线：`ca2ae3f C1-B-B2-C: Characters 候选 UI、决策客户端与 @characters E2E`。
执行方：Trae。工作区除 `.tmp/` 外必须干净；未得到用户明确要求，不推送远端。

## 边界

本卡只做 Plot 候选域、Plot Agent、确定性 Mock 与服务层：

```text
approved Concept + approved World + approved Characters
→ plot.generate
→ plot revision
→ 作者批准 / 拒绝
```

不接 Coordinator、不做 HTTP / UI、不创建 Work、不写回正式 Entity、不生成大纲。

后续拆分：

- **C1-B-B3-B**：Coordinator 1.4、`plot.generate`、动态 allowedTools 与 API；
- **C1-B-B3-C**：Plot 候选 UI 与浏览器 E2E；
- 之后才进入 C1-B-C 三级大纲。

## 数据迁移

新增 migration，不改已验收历史 migration。

### artifact type / schema

```text
artifact_type: concept | world | characters | plot
schema_version: concept@1.0.0 | world@1.0.0 | characters@1.0.0 | plot@1.0.0
```

继续强制 type ↔ schema 一一对应。

### 依赖

复用现有 dependency 两列：

- `plot` revision 必须依赖同一 run / author、已 approved、current revision 的
  characters artifact；
- approved Characters revision 已通过自身依赖钉住 World，World 再钉住 Concept；
  Plot 不需要复制整条依赖链；
- draft / rejected / pending Characters 不得进入 Plot 生成；
- plot 不允许直接依赖 concept / world；
- concept / world / characters 既有依赖规则不变。

不得放宽：

- `UNIQUE(run_id, artifact_type)`；
- append-only；
- decision 延迟一致性；
- `current_revision = MAX(revision_no)`；
- approved 终态；
- run / author 复合外键。

## Plot Agent

新增：

```text
agent:  novel.plot
schema: plot@1.0.0
tool:   plot.generate（本卡不接 Runtime）
```

输入只允许：

```text
requestText
knownFacts[]
authorFocus nullable
approvedConcept
approvedWorld
approvedCharacters
```

要求：

- 全部前置内容只来自当前 approved 修订；
- Characters 内容的 characterKey / name 作为 Plot 引用白名单；
- 不读取正式 Entity、prompt、原始响应、provider/model 或 Key。

建议严格输出：

```json
{
  "premise": "故事主线的核心命题",
  "centralConflict": "贯穿全书的中心冲突",
  "stakes": "失败将造成的不可逆代价",
  "turningPoints": [
    {
      "ordinal": 1,
      "title": "转折标题",
      "description": "发生什么与为什么改变方向",
      "characterKeys": ["protagonist"],
      "intendedChange": "此转折后故事状态如何变化"
    }
  ],
  "climax": "高潮的核心选择与对抗",
  "resolution": "结局方向与代价回收",
  "subplots": [
    {
      "title": "支线标题",
      "description": "支线冲突",
      "characterKeys": ["supporting"],
      "payoff": "如何服务主线或人物弧"
    }
  ],
  "foreshadowing": [
    {
      "label": "伏笔名称",
      "setupHint": "前期如何埋设",
      "plannedPayoff": "计划在哪里回收"
    }
  ],
  "openQuestions": ["仍需作者决定的问题"]
}
```

边界建议：

- turningPoints 3..10，ordinal 必须从 1 连续递增；
- subplots 0..6，foreshadowing 0..10，openQuestions 0..6；
- characterKeys 1..6，必须引用 approved Characters 中的真实 key、去重；
- all strings trim 后非空，长度受限；
- turning point title / description / intendedChange 必填；
- subplot payoff 必填；
- foreshadow plannedPayoff 必填；
- 拒绝 HTML / Markdown 标题 / 代码围栏 / SQL / Prisma / 路径 / shell /
  工具名 / 写库意图 / 正文 / 章节或分卷大纲；
- 输出是主线/支线/伏笔候选，不是章节大纲或正式 Story Bible。

## Mock

新增 `createNovelPlotMockProvider()`：

- 确定性、不联网、不读时钟 / Key；
- 不复制作者原文、knownFacts、focus 或任一 approved 前置内容；
- 输出至少包含 3 个连续转折、1 个支线、1 个伏笔；
- characterKeys 全部引用提供的 approved Characters；
- 通过同一 Schema + 语义校验；
- 语义失败保留 Provider 已返回的安全 usage 元数据。

## 服务层

新增：

```text
preparePlotCandidate
commitPlotCandidate
requestPlotApproval
decidePlotArtifact
readPlotArtifact
readPlotArtifactByRun
```

要求：

- prepare 前必须有 approved Characters 当前 revision；
- 通过 Characters revision 依赖链校验 approved World / Concept；
- 只读取各前置 approved current revision；
- commit 再校验 Characters id / currentRevision 未变；
- run + plot artifact 双行锁；
- `state_version` + `current_revision` 双 fence；
- 规范 JSON 内容哈希幂等；
- rejected 后允许 N+1，approved 终态；
- 每次实际调用写 `call_kind='tool'` 脱敏遥测；
- 旧 Worker 晚返回只留遥测，不写 plot / step / run；
- 跨作者 / run / 随机 id 统一 404；
- typed read-by-id 继续限 `artifact_type='plot'` 并校验 schema / source agent。

## 测试

至少覆盖：

1. 空库 artifact type / schema / plot 依赖 CHECK；
2. 无 / draft / rejected / pending Characters 不能生成 Plot；
3. Characters 依赖链中的 World / Concept 失效时拒绝；
4. Plot Agent / Mock 合法与非法输出；
5. turningPoints ordinal 不连续、数量越界、characterKey 悬空 / 重复 / 超量；
6. subplots / foreshadowing / openQuestions 边界；
7. 恶意作者 / 前置内容不回显；
8. revision 1、同内容幂等、rejected → 2、approved 后禁止生成；
9. approval / decision 状态迁移；
10. 跨作者、旧 Worker fence、遥测 usage / 脱敏；
11. typed reader 异类型 id → 404；
12. 不写回正式 Entity，现有 Concept / World / Characters 测试不回归。

## 验证

```bash
pnpm --filter @novel/db generate
pnpm --filter @novel/db test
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

- 全新空库执行全部 migration，记录 migrations / 表 / distinct 触发器 / CHECK；
- 浏览器 E2E 回归现有 **196**；
- 至少两项灵敏度：
  1. 允许 draft / rejected Characters 进入 Plot 生成 → 依赖门禁用例失败；
  2. 移除 approved Plot 终态门禁 → 新 revision 用例失败；
- 恢复后全量检查重新全绿。

## 文档

更新：

- `docs/03`：plot artifact / schema / Characters 依赖；
- `docs/04`：Plot 候选域验收项；
- `docs/08`：Plot Agent 契约与服务边界；
- `docs/09`：能力、测试 / migration 数字、风险、决策、下一步；
- `docs/07`：B3-A 状态与 B3-B / B3-C 边界。

## 不做

- Coordinator / ToolWorkflow / HTTP API / UI / 新 E2E；
- Work 绑定；
- 全书 / 分卷 / 章节大纲；
- 正式 Entity / Story Bible 写回；
- RAG / 图谱；
- 推送远端。

## 交付

本地提交，不推送。汇报：

- 提交号、HEAD、工作区；
- migration / Agent / Mock / 服务层；
- 依赖链、幂等、终态、typed reader、旧 Worker fence；
- 空库、全量测试、E2E 回归、静态检查、build；
- 至少两项灵敏度；
- 未做项；
- 等待复审。
