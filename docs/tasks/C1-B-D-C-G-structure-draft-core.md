# Trae 任务卡：C1-B-D-C-G Story Bible 结构编辑草稿模型

## 开始前

读取：

1. `AGENTS.md`
2. `docs/09-project-memory.md`
3. `docs/07-master-roadmap.md`
4. `docs/tasks/C1-B-D-C-F-story-bible-text-editor.md`
5. `docs/tasks/C1-B-D-C-F-REV-01-save-inflight-lock.md`
6. `apps/web/src/lib/novel-story-bible-editor.ts`
7. `apps/web/src/lib/api.ts` 中 Story Bible node / revision 契约
8. `apps/web/test/novel-story-bible-editor.test.ts`

代码基线：`1aca212`（C1-B-D-C-F-REV-01 保存中编辑锁）。
执行方：Trae。工作区除 `.tmp/` 外必须干净；未得到用户明确要求，不推送远端。

本卡只实现可测试的结构编辑草稿模型与纯策略，不接页面按钮、弹窗或拖拽交互；
无 migration、无 API / service / DB 改动、无新 E2E。

## 目标

在不放宽服务端契约的前提下，为后续结构编辑 UI 提供唯一草稿模型：

```text
current approved story bible nodes
→ structure draft
→ add / delete / move / reparent / change nodeType / edit metadata
→ validate full 7-field node set
→ buildStoryBibleRevisionRequest
```

结构编辑仍通过现有 revision POST 保存完整节点集；不得在浏览器本地生成
digest、versionNo、nodeId、source 或期望版本。

## 草稿模型

可新增 `apps/web/src/lib/novel-story-bible-structure.ts`，或在不混淆文本编辑器
职责的前提下扩展现有 helper。必须保持纯函数、不可变更新，不 fetch、不碰 DOM。

结构草稿继续只包含 revision POST 允许的 7 字段：

```text
nodeType
nodeKey
parentKey
ordinal
title
body
metadata
```

节点顺序在草稿内部必须稳定；UI 展示顺序与请求数组顺序不能依赖 `Map` 偶然插入序。
`nodeKey` 是节点身份，创建后不可改名；本卡不支持 key rename。

## 操作

至少支持以下纯操作：

1. **新增节点**
   - 调用方显式提供 `nodeType / nodeKey / parentKey / ordinal / title / body /
     metadata`；
   - 新 key 先 trim，必须 1..120 且当前草稿内唯一；
   - parent 可空或命中已有节点；
   - 不自动覆盖已有节点。

2. **删除节点**
   - 有子节点时拒绝删除，并返回稳定原因；
   - 后续 UI 必须先移动或删除子节点；
   - 删除后不得留下悬空 parent。

3. **同级前移 / 后移**
   - 只允许同一 `parentKey` 下的兄弟节点交换；
   - 跨父节点移动必须走 `reparent`；
   - 移动后只规范化该父节点的 `ordinal`，不得重排其它父组。

4. **改父**
   - 新 parent 可空或命中已有节点；
   - 禁止挂到自身或自身后代，禁止形成环；
   - 新父组的 ordinal 规范追加到末尾；
   - 原父组剩余节点 ordinal 连续规范化。

5. **修改 nodeType**
   - 只接受 `StoryBibleNodeType` 允许的 16 类；
   - 不隐式修改 title / body / key / parent。

6. **修改 metadata**
   - 只接受 JSON object；
   - 规范 JSON 后 ≤4096 bytes；
   - 与服务端一致，递归拒绝 prompt / provider / model / raw response /
     cookie / authorization / token / password / secret 等敏感键族；
   - 不把 metadata 序列化进 URL / localStorage / 日志。

7. **dirty**
   - 结构、类型、parent、ordinal、metadata 或文本任一变化均判定 dirty；
   - 节点数组顺序变化但逻辑树完全相同时不得产生伪 dirty；
   - 与 `buildStoryBibleRevisionRequest` 使用同一 canonical 规则。

## 校验

新增统一的草稿校验器，至少检查：

- node 数 1..1000；
- 每节点严格 7 字段；
- `nodeType` 为 16 类白名单；
- `nodeKey` trim 后 1..120、无重复；
- `parentKey` 为 `null` 或命中同集合 key，禁止自指与环；
- `ordinal` 为 0..1,000,000 的整数；
- title / body 按现有 canonical text 规则 trim 后 1..200 / 1..20,000；
- metadata 为 object、规范 JSON ≤4096 bytes、无敏感键；
- 所有文本按纯文本处理，拒绝 HTML / `javascript:` 等主动内容时复用现有 helper，
  不复制一套近似正则。

错误返回稳定、可测试的结构化原因：

```text
{
  code: string;
  nodeKey?: string;
  field?: 'nodeType' | 'nodeKey' | 'parentKey' | 'ordinal' |
          'title' | 'body' | 'metadata';
}
```

错误信息不得回显 title / body / metadata 原文。

## 保存请求

- 校验通过后只通过现有 `buildStoryBibleRevisionRequest` 构造请求；
- 请求仍为 `expectedCurrentVersion + nodes[]`；
- 不新增 client fetch，不改变现有保存流程；
- 不处理 201 / 200 / 409 的页面状态；本卡只保证请求前草稿契约。

## 测试

新增 20-28 条纯单测，至少覆盖：

1. 新增根节点 / 子节点，字段原样保存；
2. 重复 key、空 key、超长 key 拒绝；
3. 有子节点删除拒绝；
4. 叶节点删除成功且无悬空 parent；
5. 同级前移 / 后移，ordinal 连续；
6. 首尾节点移动边界；
7. 跨父节点不能直接 move；
8. reparent 成功并更新两组 ordinal；
9. reparent 到自身 / 后代 / 形成环拒绝；
10. 改 nodeType 合法 / 越界；
11. metadata 非 object / 超 4096 bytes / 敏感键递归拒绝；
12. 文本主动内容复用现有 helper 并拒绝；
13. dirty 对结构变化敏感；
14. 仅数组乱序但逻辑树相同时不 dirty；
15. 1 / 1000 节点接受，0 / 1001 拒绝；
16. 完整节点集可交给 `buildStoryBibleRevisionRequest` 且仍只有 7 字段；
17. 任何操作都不修改输入数组 / 对象引用；
18. 错误结果不包含 title / body / metadata 原文。

## 灵敏度

至少两项，必须先复现目标失败再恢复：

1. 去掉 reparent 的后代 / 环检测 → 对应用例失败；
2. 去掉 metadata 敏感键语义族或 ordinal 规范化 → 对应用例失败。

## 验证

```text
pnpm --filter @novel/web test
pnpm test
pnpm format:check
pnpm lint
pnpm typecheck
pnpm build
git diff --check
git show --check
```

必须：

- web 从 **731** 起、全量从 **1917** 起，不得减少；
- 六段既有浏览器 E2E **227** 回归通过；
- 无 migration，空库保持
  **24 migrations / 33 表 / 35 distinct 触发器 / 101 CHECK**；
- 页面代码不变，不使用 `dangerouslySetInnerHTML`。

## 文档

更新：

- `docs/04`：结构草稿模型、树约束、metadata / dirty / request 验收；
- `docs/08`：结构编辑边界与后续 UI 分层；
- `docs/09`：能力、数字、风险、下一步；
- `docs/07`：C1-B-D-C-G 状态与后续结构 UI 边界。

## 不做

- 页面新增 / 删除 / 拖拽 / 改父 / metadata 表单；
- 浏览器 E2E；
- 版本 diff、撤销 / 恢复、自动 revision；
- API / service / DB / migration；
- 正式 Entity / WorkSetting 写回；
- Coordinator / Runtime / ToolWorkflow；
- RAG / 图谱；
- 推送远端。

## 交付

本地提交，不推送。汇报：

- 提交号、HEAD、工作区；
- 草稿模型、六类结构操作、统一校验与 request 接线；
- 全量单测、六段 E2E、空库计数、静态检查、build；
- 两项灵敏度；
- 未做项；
- 等待复审。
