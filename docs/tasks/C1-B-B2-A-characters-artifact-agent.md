# Trae 任务卡：C1-B-B2-A Characters Artifact 与 Agent

## 开始前

读取：

1. `AGENTS.md`
2. `docs/09-project-memory.md`
3. `docs/07-master-roadmap.md`
4. `docs/tasks/C1-B-B1-A-worldbuilding-artifact-agent.md`
5. `docs/tasks/C1-B-B1-A-REV-01-artifact-schema-mapping.md`
6. 本卡

基线：`f4205ba C1-B-B1-B2: 新增 Worldbuilding 候选 UI 与浏览器 E2E`。
执行方：Trae。工作区除 `.tmp/` 外必须干净；未得到用户明确要求，不推送远端。

## 边界

本卡只做 Character 候选域、Character Agent、确定性 Mock 与服务层：

```text
已批准 Concept + 已批准 World
→ characters.generate
→ characters revision
→ 作者批准 / 拒绝
```

不接 Coordinator、不做 HTTP / UI、不创建 Work、不写回正式人物实体。

后续拆分：

- **C1-B-B2-B**：Coordinator 1.3、`characters.generate` ToolWorkflow、
  GET / decision API；
- **C1-B-B2-C**：Character 候选 UI 与浏览器 E2E。

## 数据迁移

新增一份 migration，不改已验收历史 migration。

### artifact type

扩展：

```text
concept | world | characters
```

### schema version

扩展为：

```text
concept@1.0.0 | world@1.0.0 | characters@1.0.0
```

继续强制 type ↔ schema 一一对应：

```text
concept    → concept@1.0.0
world      → world@1.0.0
characters → characters@1.0.0
```

### 依赖

复用现有 revision dependency 两列，不重写 generic artifact：

- `world` revision 继续依赖当前 approved Concept；
- `characters` revision 必须依赖同一 run / author 的当前 approved World；
- Character 对 Concept 的间接依赖由 approved World revision 钉住；
- concept revision 必须无依赖；
- world / characters revision 缺少正确依赖一律拒绝；
- 不得允许 Character 直接依赖 draft / rejected / pending World。

现有约束不得放宽：

- `UNIQUE(run_id, artifact_type)`；
- append-only revision / decision；
- approved / rejected 与 decision 延迟一致性；
- `current_revision = MAX(revision_no)`；
- approved 终态；
- run / author 复合外键。

更新 Prisma / `docs/03` / 空库迁移验证。

## Character Agent

新增：

```text
agent:  novel.characters
schema: characters@1.0.0
tool:   characters.generate（本卡不接 Runtime）
```

输入只允许：

```text
requestText
knownFacts[]
authorFocus nullable
approvedConcept
approvedWorld
```

要求：

- `approvedConcept` 只来自当前 approved Concept 的安全结构化内容；
- `approvedWorld` 只来自当前 approved World 的安全结构化内容；
- draft / rejected 内容不进入模型输入；
- 不读取正式 Entity、prompt、原始响应、provider/model 或 Key。

建议严格输出：

```json
{
  "characters": [
    {
      "characterKey": "protagonist",
      "name": "人物名",
      "role": "protagonist | antagonist | supporting",
      "identity": "身份与阵营",
      "appearance": "必要外形特征",
      "personality": ["2..6 条性格特征"],
      "coreGoal": "核心目标",
      "motivation": "深层动机",
      "innerConflict": "内在矛盾",
      "secret": "故事内秘密或 null",
      "growthArc": "成长弧",
      "relationships": [
        {
          "targetKey": "另一个 characterKey",
          "relation": "关系类型",
          "tension": "关系张力"
        }
      ]
    }
  ]
}
```

边界建议：

- characters 2..12；
- protagonist 至少 1 个、至多 3 个，允许群像；role 只能三选一；
- `characterKey` 唯一、ASCII slug、2..32 字符；
- `name` 唯一、trim 后非空；
- personality 2..6 条且去重；
- relationships 0..12 条；
- relationship 的 targetKey 必须指向同一候选中的另一个人物，不能自指、不能重复；
- 所有字符串 trim 后非空，长度受限；
- 拒绝 HTML / Markdown 标题 / 代码围栏 / SQL / Prisma / 路径 / shell /
  工具名 / 写库意图 / 正文或章节大纲；
- 输出只是候选，不创建 Entity。

允许多个 protagonist，但不能没有主角；其它 role 数量由候选语义决定。

## Mock

新增 `createNovelCharactersMockProvider()`：

- 确定性、不联网、不读时钟 / Key；
- 不复制作者原文、knownFacts、focus、approvedConcept 或 approvedWorld；
- 至少包含 protagonist / antagonist / supporting 及一组相互引用关系；
- 输出通过同一严格 Schema + 语义校验；
- 语义失败仍保留 Provider 已返回的安全 usage 元数据。

## 服务层

新增：

```text
prepareCharactersCandidate
commitCharactersCandidate
requestCharactersApproval
decideCharactersArtifact
readCharactersArtifact
readCharactersArtifactByRun
```

要求：

- 生成前必须有 approved Concept 当前 revision 与 approved World 当前 revision；
- World revision 必须依赖同一 Concept；缺失 / stale 返回稳定依赖错误；
- 记录 Character revision 对 World artifact / revision 的依赖；
- run + artifact 双行锁；
- `state_version` + `current_revision` 双 fence；
- 规范 JSON 内容哈希幂等；
- 同内容不新增 revision；
- rejected 后允许 revision N+1；
- approved 是终态；
- 每次实际 Agent 调用写 `call_kind='tool'` 脱敏遥测；
- 旧 Worker 晚返回只留真实遥测，不写 artifact / step / run；
- 跨作者 / 跨 run / 随机 id 统一 404。

## 测试

至少覆盖：

1. 空库 artifact type / schema / 依赖 CHECK；
2. characters revision 依赖 approved World 当前 revision；
3. draft / rejected / pending World 不能生成；
4. World 依赖的 Concept 不 approved / 非当前 → 拒绝；
5. 合法 Agent / Mock 输出；
6. 重复 characterKey / name、自指或悬空 relationship、无 protagonist、
   未知字段、数量 / 长度 / 危险文本越界；
7. 恶意作者原文不回显；
8. revision 1、同内容幂等、rejected → revision 2、approved 后禁止生成；
9. 审批 / decision 与 run 状态迁移；
10. 跨作者 404、旧 Worker fence、遥测 usage / 脱敏；
11. 不写回正式 Entity；
12. 现有 concept / world 全部测试不回归。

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
- 浏览器 E2E 回归现有 **182**；
- 至少两项灵敏度：
  1. 允许 draft / rejected World 进入 Character 生成 → 依赖门禁用例失败；
  2. 移除 approved Character 终态门禁 → 新 revision 用例失败；
- 恢复后全量检查重新全绿。

## 文档

更新：

- `docs/03`：characters artifact / schema / World 依赖；
- `docs/04`：Character 候选域验收项；
- `docs/08`：Character Agent 契约与服务边界；
- `docs/09`：能力、测试 / migration 数字、风险、决策、下一步；
- `docs/07`：B2-A 状态与 B2-B / B2-C 边界。

## 不做

- Coordinator / ToolWorkflow / HTTP API / UI / 新 E2E；
- Work 绑定；
- Plot / Outline；
- 正式 Entity / 人物资料写回；
- RAG / 图谱；
- 推送远端。

## 交付

本地提交，不推送。汇报：

- 提交号、HEAD、工作区；
- migration / Agent / Mock / 服务层；
- 依赖、审批、幂等、旧 Worker fence；
- 空库、全量测试、E2E 回归、静态检查、build；
- 至少两项灵敏度；
- 未做项；
- 等待复审。
