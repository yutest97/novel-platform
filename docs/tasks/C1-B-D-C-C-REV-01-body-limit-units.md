# Trae 任务卡：C1-B-D-C-C-REV-01 请求体字符与字节上限

## 开始前

读取：

1. `AGENTS.md`
2. `docs/09-project-memory.md`
3. `docs/07-master-roadmap.md`
4. `docs/tasks/C1-B-D-C-C-story-bible-revision-post-api.md`
5. `apps/web/app/api/works/[id]/story-bible/revisions/route.ts`
6. `apps/web/test/story-bible-revision-post-api.test.ts`

代码基线：`43be4bf`（C1-B-D-C-C 首次实现）。执行方：Trae。工作区除 `.tmp/`
外必须干净；未得到用户明确要求，不推送远端。

本卡只修复请求体单位混用并纠正错误的复审状态。无 migration，不接 UI / client。

## 复审失败证据

- `Content-Length` 的单位是 UTF-8 wire bytes；
- `readJsonObject({ maxLength })` 的单位是 `request.text()` 的 UTF-16 字符数；
- 当前 route 把两者都直接与同一个 `32 * 1024 * 1024` 比较；
- 复审构造 620 个合法根节点，每节点 body 18,000 个中文字符：
  - 解码字符数约 11.6M，低于服务 / 字符契约；
  - UTF-8 wire bytes 约 34MB，高于 32MB；
  - route 在进入 revision 服务前返回 400，合法中文大节点集被错误拒绝。
- 提交还把 `docs/07` / `docs/09` 提前写成“本地复审通过”，与“等待复审”事实冲突。

## 修复

在 route 中定义两个明确常量：

```text
MAX_REVISION_TEXT_CHARS = 32 * 1024 * 1024
MAX_REVISION_WIRE_BYTES = 96 * 1024 * 1024
```

要求：

- `readJsonObject` 继续使用 `MAX_REVISION_TEXT_CHARS`；
- `Content-Length` 预检只使用 `MAX_REVISION_WIRE_BYTES`；
- `Content-Length` 存在时严格解析非负十进制整数，畸形值 400；
- `Content-Length > MAX_REVISION_WIRE_BYTES` → 400；
- 没有 `Content-Length` 时仍由 `readJsonObject` 检查字符数；
- 注释与文档明确说明：字符上限与 byte 上限是不同指标，不能互相替代；
- 不改变 201 / 200 / 409、顶层白名单、Origin、鉴权、归属、事务或 service API。

建议把常量与 helper 放在 route 内；不要新增通用基础设施。

## 测试

保留原 11 条，新增 3–4 条：

1. **合法 CJK**：620 个 node、每 node 18k 中文，raw 字符 <32M、
   wire bytes >32MB 且 <96MiB；带真实 Content-Length 提交 → 201，
   且新版本可读；
2. `Content-Length = 96MiB + 1` → 400 `VALIDATION_FAILED`，零事务；
3. `Content-Length` 非数字 / 负数 → 400；
4. 原本无 Content-Length 的 text length 超 32M 用例继续通过。

CJK 用例必须让测试先断言：

```text
rawBody.length < MAX_REVISION_TEXT_CHARS
Buffer.byteLength(rawBody, 'utf8') > 32 * 1024 * 1024
Buffer.byteLength(rawBody, 'utf8') <= MAX_REVISION_WIRE_BYTES
```

否则不能证明单位分离。

## 灵敏度

1. 把 wire-byte 预检改回 32MB → CJK 201 用例失败；
2. 删除 Content-Length 预检 → `96MiB + 1` 用例失败；

恢复后相关测试与全量检查重新全绿。

## 状态修订

评审结论为“首次复审不通过”，提交中提前写成的“C1-B-D-C-C 本地复审通过”必须
改为：

- `C1-B-D-C-C 首次复审不通过，REV-01 待修复`；
- 当前下一步改为 `C1-B-D-C-C-REV-01`；
- UI / client 不得开始；
- 记录风险 74 与 D-070。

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
- web 基线从 **658** 起，全量从 **1844** 起，不得减少；
- 六段既有浏览器 E2E **227** 回归通过；
- 新 CJK 正例和 byte 上限负例真实通过。

## 不做

- client parser / UI / 版本历史 / diff / 撤销 / 恢复；
- 201 / 200 / 409 语义或 service 行为重构；
- 自动 revision / 自动采纳 / 后台重写；
- decision / Coordinator / Runtime / ToolWorkflow；
- Entity / WorkSetting / Chapter / 正文；
- RAG / 图谱；
- 新 migration / 表 / 列 / 触发器；
- 推送远端。

## 交付

本地提交，不推送。汇报：

- 提交号、HEAD、工作区；
- 两个上限常量、Content-Length 解析与 CJK 证据；
- 状态纠正；
- 全量单测、六段 E2E、空库计数、静态检查、build；
- 两项灵敏度；
- 未做项；
- 等待复审。
