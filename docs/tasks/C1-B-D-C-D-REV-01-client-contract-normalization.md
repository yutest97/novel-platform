# Trae 任务卡：C1-B-D-C-D-REV-01 client 契约边界与 canonical text

## 开始前

读取：

1. `AGENTS.md`
2. `docs/09-project-memory.md`
3. `docs/07-master-roadmap.md`
4. `docs/tasks/C1-B-D-C-D-story-bible-client-parser.md`
5. `apps/web/src/lib/api.ts` Story Bible 段
6. `apps/web/test/novel-story-bible-client.test.ts`
7. `packages/workflow/src/novel/story-bible-service.ts` 的 revision 输入规范化

代码基线：`7938081`（C1-B-D-C-D 首次实现）。执行方：Trae。工作区除 `.tmp/`
外必须干净；未得到用户明确要求，不推送远端。

本卡只修复 client 与服务端契约不一致；无 migration，不接 UI / E2E。

## 复审失败证据

现有 21 条用例通过，但额外边界实验复现：

1. `parseStoryBibleRevisionResult` 接受 `nodeCount = 0`；
2. 同一 parser 也接受 `nodeCount = 1001`，但 service 完整节点集恒为 1..1000；
3. `parseStoryBibleNodes` 接受空 nodes 集合，并会接受超过 1000 个节点；
4. revision request 的 `nodeKey` / `parentKey` 未按 service trim：
   合法 nodeKey `" premise "` + child parentKey `"premise"` 被本地误拒绝；
5. 当前本地请求图校验使用未 trim key，可能把服务端会接受的输入拒绝，
   也可能把 trim 后会重复 / 成环的输入发送出去。

## 修复

### 数量边界

- `STORY_BIBLE_LIMITS.nodeCount` 改为 **1000**；
- revision result `nodeCount` 必须 1..1000；
- nodes response 的 `nodes` 数组必须 1..1000；
- 空 nodes / 1001 nodes → `INTERNAL_ERROR`（响应）或
  `VALIDATION_FAILED`（本地 request），视上下文。

### Canonical text

在 client 内部提取与服务端一致的 helper：

```text
canonicalStoryBibleText(value): CRLF / CR → LF，再 trim
```

revision request 在以下步骤之前先规范化：

- `nodeKey` / `parentKey`：`trim()`；空值按现有规则拒绝；
- `title` / `body`：canonical text；
- 去重 `nodeKey`；
- parent 命中、自指与环检测；
- 序列化请求体。

要求：

- `" premise "` / parent `"premise"` 必须被视为同一节点；
- trim 后重复 key（如 `"a"` + `" a "`）本地拒绝且不发 fetch；
- trim 后 parent 悬空 / 自指 / 环本地拒绝且不发 fetch；
- title / body 的 `CRLF` / 单独 `CR` / 外层空白发送前统一；
- service 的 metadata 校验规则不由本卡复制，仍交由 API 服务；
- 成功请求只发送 canonical 化后的 7 字段。

## 测试

保留原 21 条，新增 5–7 条：

1. revision result `nodeCount=1` / `1000` 接受，`0` / `1001` 拒绝；
2. nodes response `[]` / 1001 个节点拒绝；
3. request `nodeKey=" premise "` + child parent `"premise"` → 发请求且 body key 为
   `"premise"`；
4. trim 后重复 key → 本地 400，fetch 0 次；
5. trim 后悬空 parent / 自指 / 环 → 本地 400，fetch 0 次；
6. title/body 带 CRLF 与外层空白 → 请求体为 canonical text；
7. 现有 exact-field、source / error-code / fetch 用例保持全绿。

## 灵敏度

1. 把 revision result / nodes 的上下限改回 0..1,000,000 → 数量边界用例失败；
2. request 跳过 nodeKey/parentKey trim → 合法空格 key 或碰撞用例失败；

恢复后相关测试与全量检查重新全绿。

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

- 无 migration；空库保持
  **24 migrations / 33 表 / 35 distinct 触发器 / 101 CHECK**；
- web 从 **682** 起，全量从 **1868** 起，不得减少；
- 六段既有浏览器 E2E **227** 回归通过（本卡仍无 UI）；
- 新增边界用例真实通过。

## 状态修订

- `C1-B-D-C-D` 为“首次复审不通过，REV-01 待修复”；
- 当前下一步为 `C1-B-D-C-D-REV-01`；
- Story Bible UI / E2E 暂缓；
- 记录风险 76 与 D-072。

## 不做

- 页面 / 编辑器 / 版本历史 UI / 浏览器 E2E；
- API / service / DB 改动；
- 自动 revision / 自动采纳 / 后台重写；
- decision / Coordinator / Runtime / ToolWorkflow；
- Entity / WorkSetting / Chapter / 正文；
- RAG / 图谱；
- 新 migration / 表 / 列 / 触发器；
- 推送远端。

## 交付

本地提交，不推送。汇报：

- 提交号、HEAD、工作区；
- 数量边界、canonical key/text、请求体证据；
- 全量单测、六段 E2E、空库计数、静态检查、build；
- 两项灵敏度；
- 未做项；
- 等待复审。
