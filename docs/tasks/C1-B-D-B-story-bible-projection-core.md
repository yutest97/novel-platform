# Trae 任务卡：C1-B-D-B Story Bible 初始投影核心

## 开始前

读取：

1. `AGENTS.md`
2. `docs/09-project-memory.md`
3. `docs/07-master-roadmap.md`
4. `docs/03-data-model.md` 中 novel_artifacts / Work binding / 正式设定设计
5. `docs/tasks/C1-B-D-A-work-binding-core.md`
6. 本卡

基线：`6cc787f feat(workflow): 建立 C1-B-D-A 一次性 Work 绑定核心`
已完成本地复审。执行方：Trae。工作区除 `.tmp/` 外必须干净；
未得到用户明确要求，不推送远端。

## 边界

本卡只把一次性绑定 run 的 approved 故事候选投影为**规范化 Story Bible v1**：

```text
binding
→ approved Concept / World / Characters / Plot / Master / Volume / Chapter revisions
→ story_bible v1 manifest
→ normalized story_bible_nodes
→ read-only projection
```

本卡不编辑旧版本、不生成 v2、不接 Coordinator / HTTP API / UI，不写现有
`work_settings` / `entities` / `entity_attributes`，不创建 Chapter / 正文。

## 数据模型

新增三张表：

### 1. `story_bibles`

```text
id uuid primary key
author_id uuid not null
work_id uuid not null unique
binding_id uuid not null unique
current_version integer not null default 1
created_at / updated_at
```

- `(binding_id, work_id, author_id)` 必须与 `novel_run_work_bindings` 一致；
- `current_version >= 1`；
- 一个 Work / binding 只对应一个 Story Bible。

### 2. `story_bible_versions`

```text
id uuid primary key
story_bible_id uuid not null
version_no integer not null
concept_artifact_id / concept_revision_no
world_artifact_id / world_revision_no
characters_artifact_id / characters_revision_no
plot_artifact_id / plot_revision_no
master_outline_artifact_id / master_outline_revision_no
volume_outline_artifact_id / volume_outline_revision_no
chapter_outline_artifact_id / chapter_outline_revision_no
source_digest text not null
created_at
```

- `UNIQUE(story_bible_id, version_no)`；
- 七类 artifact / revision 均使用复合外键钉住同一 run / author / revision；
- 每个 revision 的 artifact type / schema / source agent 必须与该列语义一致；
- v1 初始化时七个来源必须都是 approved 当前 revision；
- 版本 append-only，UPDATE / DELETE 拒绝；
- `current_version = MAX(version_no)` 由延迟约束或既有触发器模式保证。

### 3. `story_bible_nodes`

```text
id uuid primary key
story_bible_id uuid not null
version_no integer not null
node_type text not null
node_key text not null
parent_key text null
ordinal integer not null default 0
title text not null
body text not null
metadata jsonb not null default '{}'
created_at
```

建议 `node_type` 白名单：

```text
concept
world_overview
world_rule
location
faction
world_history
constraint
character
relationship
plot
master_act
volume
chapter
scene
foreshadowing
question
```

约束：

- `UNIQUE(story_bible_id, version_no, node_key)`；
- `ordinal >= 0`；
- `parent_key` 若存在，必须指向同 story_bible / version 的节点；
- nodes append-only；
- `metadata` 只放结构性小字段（role、ordinal、targetKey、characterKeys 等），
  不允许放完整上游 content 副本、prompt 或 raw response。

## 初始投影

新增 `projectStoryBibleV1`：

- 输入只有 `authorId` / `bindingId`；
- 校验 binding 属于作者；
- 从 binding 读取 run / work / approved Chapter Outline revision；
- 沿 Chapter Outline 依赖链读取并校验七类 approved 当前 revision：
  Concept → World → Characters → Plot → Master → Volume → Chapter；
- 只在数据库记录中读取，不接受调用方传 content / revision；
- 规范 JSON + 节点排序生成确定性 `source_digest`；
- 一个事务写 `story_bibles` + `story_bible_versions` + 全部 nodes；
- 同 binding / 同 digest 重试幂等返回现有 v1；
- 任意错误整体回滚，不留下 header / version / node 半成品；
- 本卡不创建 v2；如来源已变化但 Chapter Outline 仍 approved 不可能发生，
  任何不一致按稳定 dependency / conflict 错误处理。

节点映射至少包括：

- Concept：premise / themes / character promise；
- World：overview / coreRules / locations / factions / history / constraints；
- Characters：每个角色一个 character node；每个 relationship 一个 relationship node，
  parent 指向角色；
- Plot：主线、转折、支线、伏笔、结局；
- Master / Volume / Chapter Outline：保留层级与 ordinal，关联 characterKeys；
- openQuestions 统一投影为 question nodes，保留来源类型；
- 所有节点标题和正文只写结构化候选的纯文本字段。

## 读取

新增只读：

```text
readStoryBible
readStoryBibleVersion
readStoryBibleNodes
```

要求：

- 作者隔离，跨作者 / 不存在统一 404；
- manifest 只返回来源 artifact/revision 别名与 digest，不返回 prompt；
- nodes 按 node_type / ordinal / node_key 稳定排序；
- 单次读取使用 RepeatableRead 或等价一致快照；
- 不返回其它 run / work 数据。

## 测试

至少覆盖：

1. 合法 binding → v1 header / version / nodes 全部生成；
2. source_digest 与节点结果确定性；
3. 七类版本引用与 approved current revision 正确；
4. 同 binding 重试幂等，不新增 header / version / node；
5. dependency 断点 / 非 approved / 旧 revision 拒绝且零写入；
6. 跨作者 binding / work 统一 404；
7. `parent_key` 悬空被数据库拒绝；
8. node / version / header 关系与 current_version 约束成立；
9. version / nodes UPDATE / DELETE 被拒绝；
10. 并发初始化同 binding 只产生一套 v1；
11. 失败不留下部分节点；
12. 不修改 Work、binding、novel_artifacts、entities、settings 或章节数据。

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
  1. 去掉任一 approved current revision 门禁 → 对应依赖测试失败；
  2. 去掉 source_digest 幂等或 node parent / append-only 约束 →
     对应重复初始化 / 悬空父子测试失败；
- 恢复后相关测试和全量检查重新全绿。

## 文档

更新：

- `docs/03`：三张 Story Bible 表、版本引用、节点层级与 append-only；
- `docs/04`：初始投影 / 幂等 / 隔离 / 约束验收；
- `docs/08`：Story Bible v1 投影服务与边界；
- `docs/09`：能力、数字、风险、决策与下一步；
- `docs/07`：C1-B-D-B 状态与后续编辑 / Entity 投影边界。

## 不做

- Story Bible 编辑、v2、撤销 / 改判、diff；
- 写入现有 Work settings / Entity / Entity attributes；
- Coordinator / ToolWorkflow / HTTP API / UI；
- Chapter / 正文生成；
- RAG / 图谱；
- 推送远端。

## 交付

本地提交，不推送。汇报：

- 提交号、HEAD、工作区；
- migration / 表 / 约束 / 触发器；
- v1 投影、节点映射、digest、幂等与并发证据；
- 全量单测、E2E 回归、空库计数、静态检查、build；
- 至少两项灵敏度；
- 未做项；
- 等待复审。
