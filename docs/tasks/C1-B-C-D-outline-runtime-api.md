# Trae 任务卡：C1-B-C-D 三级大纲 Runtime 与 API

## 开始前

读取：

1. `AGENTS.md`
2. `docs/09-project-memory.md`
3. `docs/07-master-roadmap.md`
4. `docs/tasks/C1-B-C-A-master-outline-artifact-agent.md`
5. `docs/tasks/C1-B-C-B-volume-outline-artifact-agent.md`
6. `docs/tasks/C1-B-C-C-chapter-outline-artifact-agent.md`
7. 本卡

基线：`d95c735 C1-B-C-C: Chapter Outline artifact、Agent 与服务层`
已完成本地复审。执行方：Trae。工作区除 `.tmp/` 外必须干净；
未得到用户明确要求，不推送远端。

## 边界

本卡把已完成的三个 direct outline service 接入单 Coordinator：

```text
approved Plot
→ outline.master.generate
→ Master approval
→ outline.volume.generate
→ Volume approval
→ outline.chapter.generate
→ Chapter approval
→ finish
```

本卡交付 Coordinator / Runtime / generic approval / 只读 API / 确定性 Mock 全链。
不做大纲 UI、新浏览器 E2E、Work 绑定、Story Bible / Entity 投影或正文生成。

## Coordinator

新增 `novel.coordinator@1.5.0`，保留 1.0–1.4。

先冻结 1.4：

```text
NOVEL_COORDINATOR_V1_4_TOOL_NAMES
NOVEL_COORDINATOR_ACTION_TOOL_SETS_V1_4
```

1.4 工具集合只能是既有七项：

```text
ask_user
concept.generate
world.generate
characters.generate
plot.generate
artifact.request_approval
finish
```

1.5 新增三个严格配对工具：

```text
outline.master.generate
outline.volume.generate
outline.chapter.generate
```

要求：

- `call_tool` 仍只使用 `focus`；
- 最终工具必须同时存在于 Runtime 从数据库计算的 `allowedTools`；
- `request_approval` 仍只接受 artifactId / revisionNo，类型由数据库识别；
- 顶层 / 嵌套未知字段、action-tool 错配、危险文本、请求体 artifactType 继续拒绝；
- Prompt 明确 Master → Volume → Chapter 依赖、每阶段 draft 先送审、approved
  终态、未 approved 的上一阶段不能进入下一阶段；
- 历史 1.0–1.4 Schema 必须独立冻结，不能随全局工具数组扩宽。

## Runtime / allowedTools

`NovelRunStateSummary` 增加：

```text
masterOutlineArtifact
volumeOutlineArtifact
chapterOutlineArtifact
```

每项为 `{ artifactId, status, revisionNo } | null`，并同步
`artifactVersions.master_outline / volume_outline / chapter_outline`。

Runtime 每次从数据库读取 concept / world / characters / plot / master_outline /
volume_outline / chapter_outline 真实状态，不信任 stateSummary。

allowedTools 至少覆盖：

| DB 状态 | allowedTools 核心语义 |
| --- | --- |
| Plot approved，Master 缺失 / rejected | `outline.master.generate` |
| Master draft | `artifact.request_approval` |
| Master pending / approved | 前者停跑；approved 后进入 Volume |
| Volume 缺失 / rejected | `outline.volume.generate` |
| Volume draft | `artifact.request_approval` |
| Volume pending / approved | 前者停跑；approved 后进入 Chapter |
| Chapter 缺失 / rejected | `outline.chapter.generate` |
| Chapter draft | `artifact.request_approval` |
| Chapter approved | 只允许 `ask_user` / `finish` |

所有阶段保留既有 `ask_user` / `finish` 安全出口；任何上一阶段未 approved
时，下一阶段生成工具不得进入白名单。

## ToolWorkflow

新增三个工具：

```text
outline.master.generate
outline.volume.generate
outline.chapter.generate
```

每个工具必须：

- 事务外调用对应 `prepare*Candidate`；
- 完成后立即写 `call_kind='tool'` 脱敏遥测；
- 单步事务内调用对应 `commit*Candidate`，并让 artifact / revision / step / run
  同事务提交；
- 提交时复核 run 行锁、`state_version`、artifact `current_revision`、数据库时钟
  租约、取消优先和上游 approved dependency id / revision；
- 旧 Worker 晚返回只保留真实调用遥测，不覆盖 artifact / step / run；
- 失败整体回滚，无半成品；
- 同内容幂等、rejected 后 N+1、approved 后拒绝；
- 成功写对应 state summary 与 artifactVersions。

## 通用审批 / decision

扩展 `artifact-approval.ts`：

- approval 与 decision 按数据库 `artifact_type` 支持
  concept / world / characters / plot / master_outline / volume_outline /
  chapter_outline；
- 请求体仍只允许 `{ expectedVersion, revisionNo, decision }`；
- 不接受 artifactType；
- 锁顺序 run → artifact；
- 同决定幂等、不同决定冲突、旧 version / revision / 非 waiting 状态 409；
- 跨作者 / 错 run / 随机 id / 数据库未知类型统一 404；
- approval 成功后只更新对应 outline 的 state summary，不修改其它阶段。

## API

新增三个只读接口：

```text
GET /api/novel-runs/:runId/artifacts/master-outline
GET /api/novel-runs/:runId/artifacts/volume-outline
GET /api/novel-runs/:runId/artifacts/chapter-outline
```

要求：

- 作者会话；跨作者 / 错 run / 不存在 / 畸形 id 统一 404；
- `Cache-Control: no-store`；
- 只返回 direct reader view 的白名单字段；
- 不返回 prompt、provider / model、stateSummary、step decision、租约、原始响应、
  正文或其它内部字段；
- decision 继续走既有通用
  `POST /api/novel-runs/:runId/artifacts/:artifactId/decision`；
- 本卡不新增 UI client，也不新增浏览器 E2E。

## Mock

`NOVEL_COORDINATOR_MODE` 新增显式 `mock-outlines`。

确定性顺序：

1. Concept → approve；
2. World → approve；
3. Characters → approve；
4. Plot → approve；
5. 无 Master → `outline.master.generate` → approve；
6. 无 Volume → `outline.volume.generate` → approve；
7. 无 Chapter → `outline.chapter.generate` → approve；
8. Chapter approved → `finish`。

任一 rejected 只能重做对应层；Mock 不联网、不读时钟 / Key、不回显作者原文。

## 测试

至少覆盖：

1. 1.4 输入 / 输出 / 语义工具集合冻结，1.5 才出现三个 outline 工具；
2. allowedTools 全状态表：缺前一层时伪造后一层工具 →
   `NOVEL_RUN_TOOL_NOT_ALLOWED`；
3. 三层生成各自同事务写 artifact / revision / step / run；
4. 三个 draft 分别送审，pending 不运行 Worker；
5. 通用 approval / decision 正确路由三类 outline；
6. 各层 approved 后下一次运行进入下一层；Chapter approved 后 finish；
7. 任一 rejected 只重做对应层，前序 approved artifact / revision 不变；
8. `mock-outlines` 确定性全链、Agent 分派、非法配置；
9. 三层 GET API 的白名单、`no-store`、401 / 403 / 404；
10. 跨 run / 跨作者 / 伪造型 / 旧 revision / 旧 runVersion 全部隔离；
11. 旧 Worker、同内容幂等、失败回滚与脱敏遥测；
12. 三层大纲均在 approved 前不能驱动下一层或正文；
13. Concept / World / Characters / Plot 既有链路不回归。

## 验证

```bash
pnpm --filter @novel/workflow test
pnpm --filter @novel/web test
pnpm --filter @novel/worker test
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
- 五段既有浏览器 E2E **210** 回归通过（本卡不含新 UI / E2E）；
- 至少两项灵敏度：
  1. 删除 Master / Volume / Chapter 任一 approved 依赖门禁 →
     对应越权 / 旧依赖用例失败；
  2. 删除通用 outline decision 的 revision / run version fence →
     对应 stale / 冲突用例失败；
- 恢复后相关测试和全量检查重新全绿。

## 文档

更新：

- `docs/03`：三个 outline state summary 引用；不新增表 / migration；
- `docs/04`：Coordinator / Runtime / approval / API 验收项；
- `docs/08`：Coordinator 1.5、七阶段 allowedTools、三个 ToolWorkflow、
  通用审批与三个 GET API；
- `docs/09`：能力、测试、灵敏度、风险、决策与下一步；
- `docs/07`：C1-B-C-D 状态与 C1-B-C-E UI/E2E 边界。

## 不做

- 大纲 UI / 决策按钮 / 浏览器 E2E；
- Work 绑定；
- Story Bible / 正式 Entity 投影；
- 正文生成；
- 新 migration / 新表 / 新列；
- RAG / 图谱；
- 推送远端。

## 交付

本地提交，不推送。汇报：

- 提交号、HEAD、工作区；
- Coordinator / Runtime / ToolWorkflow / approval / API / Mock；
- 动态门禁、类型路由、旧 Worker 与隔离证据；
- 全量单测、E2E 回归、空库计数、静态检查、build；
- 至少两项灵敏度；
- 未做项；
- 等待复审。
