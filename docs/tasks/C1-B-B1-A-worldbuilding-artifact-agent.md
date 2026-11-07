# Trae 任务卡：C1-B-B1-A Worldbuilding Artifact 与 Agent

## 开始前

读取：

1. `AGENTS.md`
2. `docs/09-project-memory.md`
3. `docs/07-master-roadmap.md`
4. `docs/tasks/C1-B-A1-story-artifact-concept.md`
5. `docs/tasks/C1-B-A1-REV-01-artifact-decision-consistency.md`
6. 本卡

基线：`23e48d3 C1-B-A3`。
执行方：Trae。工作区除 `.tmp/` 外必须干净；未得到用户明确要求，不推送远端。

## 边界

C1-B-B 继续拆小：

- **C1-B-B1-A（本卡）**：world artifact 类型、Worldbuilding Agent、Mock、服务层；
- C1-B-B1-B：Coordinator / API / UI / E2E；
- C1-B-B2：Character Agent；
- C1-B-B3：Plot Agent。

本卡不接 Coordinator、不做 HTTP / UI、不创建 Work、不生成人物或大纲。

## 目标

在已验收的 generic artifact revision / decision 域上增加第二类故事候选：

```text
已批准 Concept
→ novel.world 生成 Worldbuilding 候选
→ revision / 作者批准或拒绝
```

复用 A1 的 append-only、作者决策、revision、状态机和 final consistency，不重写一套表。

## 数据迁移

新增一份 migration，不改已验收历史 migration。

### artifact type

把：

```text
novel_artifacts.artifact_type = 'concept'
```

扩展为：

```text
concept | world
```

### schema version

把 revision schema 检查从：

```text
concept@1.0.0
```

扩展为：

```text
concept@1.0.0 | world@1.0.0
```

不得放宽：

- `UNIQUE(run_id, artifact_type)`；
- revision / decision append-only；
- approved / rejected 与 decision 值 deferred 一致性；
- current_revision = MAX(revision_no)；
- 作者 / run 复合外键。

更新 Prisma / docs / 空库迁移测试。

## Worldbuilding Agent

新增：

```text
novel.world@1.0.0
tool: world.generate
```

输入：

```text
requestText
knownFacts[]
authorFocus nullable
approvedConcept
```

`approvedConcept` 只包含已批准 concept 的安全结构化内容；不得读取 draft / rejected / 其它作者版本。

输出严格 JSON，建议：

```json
{
  "overview": "世界观总览",
  "coreRules": ["3..8 条不可随意突破的规则"],
  "locations": ["3..10 个关键地点"],
  "factions": ["2..8 个势力/组织"],
  "history": "与当前冲突有关的历史",
  "constraints": ["3..8 条创作限制与代价"],
  "openQuestions": ["0..5 个待作者决定的问题"]
}
```

语义规则：

- 所有字符串 trim 后非空；
- 数组元素去重、数量与长度受限；
- 拒绝 HTML / Markdown 标题 / 代码围栏 / SQL / Prisma / 路径 / shell；
- 不输出正文、人物档案、章节大纲、工具名或写库意图；
- 输出是候选，不是正式 WorldSetting / Entity。

新增 `createNovelWorldMockProvider()`：

- 确定性、不联网、不读时钟 / Key；
- 不回显作者原文；
- 输出通过同一严格校验。

## 服务层

复用 / 提取 generic artifact 服务，新增：

```text
prepareWorldCandidate
commitWorldCandidate
requestWorldApproval
decideWorldArtifact
readWorldArtifact
```

要求：

- 必须先有 approved concept revision；
- 记录 concept artifact id / revision 作为依赖；
- 只读 approved concept；
- world revision / decision 使用与 concept 相同的 author / run lock 和 fence；
- 同内容幂等；
- world approved 后终止，不可继续生成；
- world rejected 后可以生成下一 revision；
- 每次 World Agent 调用写 `call_kind='tool'` 脱敏遥测；
- 错误使用稳定 artifact 错误码，不泄露跨作者资源。

可以为 generic artifact service 做安全重构，但必须保持 Concept 所有测试不回归。

## 测试

1. world artifact type / schema CHECK；
2. generic revision / decision / deferred 一致性不回归；
3. World Agent / Mock 合法与非法输出；
4. 恶意作者原文不回显；
5. 无 approved concept → 拒绝 world generate；
6. 只有 approved concept 可进入输入，draft / rejected 拒绝；
7. world revision 1，同内容幂等；
8. rejected → revision 2；
9. approved 后禁止新 revision；
10. 跨作者 404；
11. 旧 Worker 晚返回不写 world / step / run state；
12. call telemetry usage / 脱敏。

## 文档

更新 `docs/03`、`docs/08`、`docs/09`、`docs/07`；`docs/04` 补候选域验收项。

## 验证

```bash
pnpm --filter @novel/db generate
pnpm db:deploy
pnpm --filter @novel/db test
pnpm --filter @novel/workflow test
pnpm format:check
pnpm lint
pnpm typecheck
pnpm build
git diff --check
git show --check
```

必须：

- 全新空库 migration；
- 全量单测；
- 浏览器 E2E 回归；
- 至少两次灵敏度验证。

建议灵敏度：

1. 允许 draft concept 进入 World 输入 → 依赖门禁用例失败；
2. 删除 world artifact type check → migration 约束用例失败；
3. 删除 approved world 门禁 → 新 revision 用例失败。

本卡无新 UI；C1-B-B1-B 必须补世界规则候选 UI/E2E。

## 不做

- Coordinator / API / UI；
- Character / Plot / Outline；
- Work 绑定；
- 正式 WorldSetting / Entity 写回；
- RAG / 图谱；
- 推送远端。

## 交付

本地提交，不推送。汇报：

- 提交号、HEAD、工作区；
- migration / World Agent / Mock / service；
- 依赖门禁、审批、幂等、旧 Worker fence；
- 全量测试、空库 migration、静态检查、build；
- 至少两次灵敏度；
- 未做项；
- 等待复审。
