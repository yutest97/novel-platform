# Trae 任务卡：C1-B-B1-B1-REV-01 冻结 Coordinator 1.1 工具 Schema

## 开始前

读取：

1. `AGENTS.md`
2. `docs/09-project-memory.md`
3. `docs/07-master-roadmap.md`
4. `docs/tasks/C1-B-B1-B1-worldbuilding-runtime-api.md`
5. 本卡

基线：`83ed186 C1-B-B1-B1: 更新路线图灵敏度验证状态`。
执行方：Trae。工作区除 `.tmp/` 外必须干净；未得到用户明确要求，不推送远端。

## 复审结论

`0604a76 + 83ed186` 首次复审不通过。World Runtime、动态 allowedTools、通用审批、
World API、Mock 与全量测试主体均通过，但 Coordinator 1.1 的导出契约被意外扩宽：

```text
NOVEL_COORDINATOR_OUTPUT_SCHEMA_V1_1.properties.tool.enum
使用的是全局 NOVEL_ALLOWED_TOOLS
```

`NOVEL_ALLOWED_TOOLS` 本卡新增 `world.generate` 后，1.1 的输出 Schema 也随之允许
`world.generate`。虽然 `validateNovelCoordinatorActionV1_1` 会拒绝它，但
`AgentRunner` 是独立的 Schema 边界；直接运行 `NOVEL_COORDINATOR_AGENT_V1_1` 时，
下面错误输出已被真实接受：

```json
{
  "action": "call_tool",
  "tool": "world.generate",
  "objective": "越界",
  "input": {
    "question": null,
    "options": [],
    "finishReason": null,
    "focus": null,
    "artifactId": null,
    "revisionNo": null
  },
  "decisionSummary": "world 不属于 1.1"
}
```

这违反了：

- Coordinator 1.1 的历史工具集合 `concept.generate` only for `call_tool`；
- “严格 Schema + 语义校验”双层边界中的 Schema 层必须独立成立；
- 本卡“保留 1.1 契约给历史测试 / 回放”的要求。

代码中已经新增 `NOVEL_COORDINATOR_V1_1_TOOL_NAMES`，但 1.1 输出 Schema 没有使用它。

## 目标

只修复 Coordinator 1.1 的冻结契约，不改变生产 Runtime：

1. `NOVEL_COORDINATOR_OUTPUT_SCHEMA_V1_1` 的 `tool` 枚举固定使用
   `NOVEL_COORDINATOR_V1_1_TOOL_NAMES`；
2. 1.1 的 `call_tool` 只能在 Schema 层接受 `concept.generate`；
3. 1.2 继续使用包含 `world.generate` 的新工具集合；
4. 生产 Runtime 继续固定使用 `NOVEL_COORDINATOR_AGENT_V1_2`；
5. 不通过“只在语义校验里拒绝”代替 Schema 修复。

## 测试要求

必须新增 Schema 层回归，不能只调用语义 validator：

1. 使用 `AgentRunner` + `NOVEL_COORDINATOR_AGENT_V1_1`，Provider 返回
   `call_tool + world.generate` → 必须抛 `AgentOutputInvalidError`；
2. 同一路径返回合法的 `call_tool + concept.generate` → 仍通过；
3. `NOVEL_COORDINATOR_AGENT_V1_2` 返回 `call_tool + world.generate` → 继续通过；
4. 断言 1.1 输出 Schema 的 tool 枚举不包含 `world.generate`；
5. 原有 Coordinator 1.0 / 1.1 / 1.2 与 World Runtime 测试全部通过；
6. 不使用 `skip` / `fixme`，不降低现有用例数量。

## 灵敏度

至少做一次：

- 临时把 1.1 Schema 恢复为全局 `NOVEL_ALLOWED_TOOLS` →
  `AgentRunner` 的 1.1 `world.generate` 拒绝用例必须失败；
- 恢复修复后全绿。

## 文档

更新：

- `docs/08`：明确 1.1 输出 Schema 冻结为旧工具集合，1.2 才包含 World；
- `docs/09`：更新 B1-B1 复审状态、下一步、测试数与风险；
- `docs/07`：更新 B1-B1 状态和历史行。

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

- 浏览器 E2E 回归现有 **170**；
- 空库保持 **17 migrations / 29 表 / 27 distinct 触发器 / 87 CHECK**；
- 全量检查重新全绿。

## 不做

- World UI / 新浏览器 E2E（仍留给 B1-B2）；
- 修改 Runtime allowedTools 逻辑；
- 修改 World 服务、API 或数据库；
- Work 绑定、Character / Plot / Outline；
- 新 migration；
- 推送远端。

## 交付

本地提交，不推送。汇报：

- 提交号、HEAD、工作区；
- 1.1 / 1.2 Schema 差异；
- AgentRunner 正反用例；
- 灵敏度、全量测试、E2E 回归、静态检查与 build；
- 未做项；
- 等待复审。
