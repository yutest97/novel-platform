# Trae 任务卡：C1-B-D-C-H-A-REV-01 metadata dirty 与原型安全

## 开始前

读取：

1. `AGENTS.md`
2. `docs/09-project-memory.md`
3. `docs/07-master-roadmap.md`
4. `docs/tasks/C1-B-D-C-H-A-node-type-metadata-ui.md`
5. `apps/web/src/lib/novel-story-bible-structure-editor.ts`
6. `apps/web/test/novel-story-bible-structure-editor.test.ts`
7. `apps/web/app/works/[id]/story-bible/page.tsx`

代码基线：`93f6b85`（C1-B-D-C-H-A 首次实现）。
执行方：Trae。工作区除 `.tmp/` 外必须干净；未得到用户明确要求，不推送远端。
完成后把 `docs/automation/CURRENT.json` 的 `taskId` / `card` 切到本卡，
状态写 `ready_for_review`，`baseCommit` 写 `93f6b85`，`traeCommit` 写真实
实现提交哈希，并随实现一起本地提交。

本卡只修复首次复审发现的两个边界；不实现 H-B 的新增 / 删除 / 移动 / 改父，
不新增 E2E、API、service、DB 或 migration。

## 复审失败证据

### 1. 非法 metadata 文本未计入 dirty

页面当前：

```text
draftDirty = editing && isStoryBibleStructureDraftDirty(draft, nodes)
```

当 author 把原本合法的 metadata 文本改成空文本、语法错误或其它被 G 拒绝的内容：

- `metadataTexts` 保留新文本；
- `metadataErrors` 有错误；
- `draft` 仍是上一次成功解析的旧对象；
- `draftDirty` 因而可能为 `false`；
- “取消编辑”不弹确认，`beforeunload` 也不启用。

作者已输入但无法保存的 metadata 文本会被无提示丢弃，违反“非法文本保留输入”
与现有 dirty / 取消 / 离页保护语义。

### 2. metadata 文本映射不是原型安全的

`buildStoryBibleMetadataTexts` / 页面 state 使用普通
`Record<string, string>`。`nodeKey` 允许任意 1..120 trim 非空字符串，因此：

- `valueOf`
- `__proto__`
- `constructor`
- `toString`
- `hasOwnProperty`

等原型同名 key 会读取继承值、无法稳定写入或绕过 `Object.hasOwn`，导致 textarea
拿到非字符串 fallback，或者保存前复检静默跳过该节点。G 没有禁止这些 nodeKey，
这里不能用普通对象承载动态 key。

## 修复

### 1. dirty 合并 metadata 文本错误

- 保留 G 的 `isStoryBibleStructureDraftDirty` 作为结构 / 文本 / metadata 对象
  semantic dirty；
- 新增可测试 helper，例如：

```text
isStoryBibleStructureEditorDirty(structureDirty, metadataErrors)
```

- 返回 `structureDirty || metadataErrors.length > 0`；
- 页面 `draftDirty` / 取消确认 / `beforeunload` / 保存按钮统一使用合并后的值；
- 仅把 metadata JSON 重新格式化但对象相同且无错误时仍不得 dirty；
- 非法 metadata 文本或 G 拒绝的 metadata 必须 dirty，允许作者取消时收到确认、
  离页时收到浏览器提示。

### 2. metadata 文本集合改原型安全

- `buildStoryBibleMetadataTexts` 改为返回 `ReadonlyMap<string, string>`；
- 页面 state 使用 `ReadonlyMap`，每次更新先复制 `new Map(previous)` 再 `set`；
- 读取使用 `metadataTexts.get(nodeKey)`；
- `validateStoryBibleMetadataTexts` 接收 `ReadonlyMap`；
- map 缺失某个 draft node 时不得 `continue` 静默通过；新增稳定错误码
  `METADATA_TEXT_MISSING` 与固定文案；
- 不把 Map 写入 URL / localStorage / 日志。

## 测试

在原 18 条基础上新增至少 5 条：

1. 初始 metadata 文本 map 为 `Map`，所有节点均通过 `get` 取得字符串；
2. nodeKey 分别为 `__proto__` / `constructor` / `toString` /
   `hasOwnProperty` 时均能 build、更新和复检；
3. 合法 metadata 改成空文本后，结构 semantic dirty 仍为 false，但 editor
   merged dirty 为 true；
4. 合法 metadata 改成语法错误 / G 拒绝内容时同样 merged dirty；
5. 仅 JSON 空白变化且对象相同、无错误时 merged dirty 仍为 false；
6. metadata map 缺项返回 `METADATA_TEXT_MISSING`，不静默跳过；
7. 原有 18 条继续通过。

## 灵敏度

至少两项，必须先复现失败再恢复：

1. merged dirty 忽略 `metadataErrors` → 非法文本取消 / 离页 dirty 用例失败；
2. 恢复普通对象或删除缺项错误 → 原型同名 key / map 缺项用例失败。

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

- 结构编辑器测试从 **18** 起，web 从 **777** 起、全量从 **1963** 起，
  不得减少；
- 六段既有浏览器 E2E **227** 回归通过；
- 无 migration，空库保持
  **24 migrations / 33 表 / 35 distinct 触发器 / 101 CHECK**；
- 保存中 title / body / nodeType / metadata、版本、刷新、返回、退出仍由同一
  `savingRef` 锁保护；
- 不改变服务端 G 规则，不使用 `dangerouslySetInnerHTML`。

## 文档

更新：

- `docs/04`：非法 metadata dirty、原型同名 nodeKey、map 缺项；
- `docs/08`：metadata editor merged dirty 与 Map 契约；
- `docs/09`：复审失败原因、风险关闭 / 下一步；
- `docs/07`：REV-01 状态。

## 不做

- 新增 / 删除 / 同级移动 / 改父；
- 浏览器结构编辑 E2E；
- 历史版本结构编辑；
- API / service / DB / migration；
- 版本 diff、撤销 / 恢复、自动 revision；
- Coordinator / Runtime / ToolWorkflow；
- Entity / WorkSetting / Chapter / 正文；
- RAG / 图谱；
- 推送远端。

## 交付

本地提交，不推送。汇报：

- 提交号、HEAD、工作区；
- merged dirty、Map / 缺项错误、页面接线；
- 全量单测、六段 E2E、空库计数、静态检查、build；
- 两项灵敏度；
- 未做项；
- 等待复审。
