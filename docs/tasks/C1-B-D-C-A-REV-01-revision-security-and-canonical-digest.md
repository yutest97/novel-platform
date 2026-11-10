# Trae 任务卡：C1-B-D-C-A-REV-01 revision 安全与规范 digest

## 开始前

读取：

1. `AGENTS.md`
2. `docs/09-project-memory.md`
3. `docs/07-master-roadmap.md`
4. `docs/tasks/C1-B-D-C-A-story-bible-revision-service.md`
5. `packages/workflow/src/novel/story-bible-service.ts`
6. `packages/workflow/test/novel-story-bible-service.test.ts`

代码基线：`f56241d`（C1-B-D-C-A 首次实现）。执行方：Trae。工作区除 `.tmp/`
外必须干净；未得到用户明确要求，不推送远端。

本卡只修复首次复审发现的三个安全 / 幂等问题，并修正无效测试。不新增 migration，
不接 HTTP API / UI / Entity / 正文。

## 复审失败证据

现有 28 条 Story Bible 测试真实 PostgreSQL 全绿，但额外边界实验复现：

1. `metadata: { accessToken: 'x' }`、`{ clientSecret: 'x' }`、
   `{ authorization: 'x' }` 被接受并创建 revision；
2. body 为 `<svg/onload=alert(1)>` 的有效根节点被接受；
3. 原 XSS 测试只提交一个 parent 悬空的节点，即使主动内容检查失效，也会因
   parent 校验得到同一个 `VALIDATION_FAILED`，测试会产生假阳性；
4. 把已存在 v1 节点 body 设为 `第一行\r\n第二行`，读取后原样重提，
   服务返回 `deduplicated=false` 并创建伪 v2。

## 修复要求

### 1. 敏感 metadata 键

保留现有大小写与分隔符归一化，但不得只做精确匹配。

- 递归覆盖 object / array；
- 至少拒绝以下语义族：

```text
prompt
provider
model
rawResponse
key / apiKey / accessKey / privateKey / secretKey
cookie / authorization
token / accessToken / refreshToken / idToken / apiToken
password
secret / clientSecret
```

- 允许普通创作元数据，如 `source` / `ordinal` / `targetKey` / `role` /
  `characterKeys`；
- 不得用单一 substring 规则误杀常见安全字段之外的解释性内容；
- 错误仍统一 `VALIDATION_FAILED`，不回显值。

### 2. 主动内容扫描

把 title / body / metadata 字符串统一走一个明确的纯文本安全 helper。

- 至少拒绝：

```text
<script>...</script>
<SCRIPT>...</SCRIPT>
<img src=x onerror=...>
<svg/onload=...>
<a/href=...>
<!-- ... -->
javascript:
```

- 大小写、空白和 `/` 分隔属性不得绕过；
- 不把 Markdown 普通标点误判为 HTML；
- 错误只含路径与固定原因，不回显原文。

### 3. 统一 canonical digest

提取同一 canonical text helper，并同时用于：

- 新输入 title / body；
- 从数据库读取的 current nodes 在计算 current digest 前。

至少保证：

- title trim；
- body `CRLF` / 单独 `CR` 统一为 `LF`，再 trim；
- nodeKey / parentKey 的现有 trim 语义一致；
- 节点规范排序和 metadata 规范 JSON 行为不变。

要求：已存在 v1 body 含 CRLF 时，作者原样读取 current nodes 后重提必须
`deduplicated=true`，version / node 行数不变。

## 测试

保留原 28 条，新增 5–7 条针对性用例：

1. `accessToken` / `refreshToken` / `clientSecret` / `authorization` /
   `privateKey` 递归在 object + array 中被拒绝；
2. 普通 `source` / `ordinal` / `targetKey` / `characterKeys` metadata 仍被接受；
3. `<svg/onload=...>`、`<a/href=...>`、大小写 HTML 在有效根节点上被拒绝，
   且零写入；
4. XSS 用例使用 `parentKey=null` 的唯一有效根节点，不能靠 parent 错误碰巧通过；
5. metadata 字符串中的 slash-delimited active content 同样被拒绝；
6. 已存在 v1 body 含 CRLF，读取后原样重提 → `deduplicated=true`，零写入；
7. 真正修改该 body 的文本 → 正常创建 v2，证明 canonicalization 没有吞掉变更。

## 灵敏度

至少三项，均需先复现失败再恢复：

1. 恢复“敏感键精确匹配” → token / secret 变体用例失败；
2. 恢复旧主动内容正则 → `<svg/onload=...>` 用例失败；
3. current nodes 跳过 canonical text → CRLF 幂等用例失败。

## 验证

```text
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

- 无新增 migration；空库保持
  **24 migrations / 33 表 / 35 distinct 触发器 / 101 CHECK**；
- workflow 基线从 **863** 起，全量从 **1819** 起，不得减少；
- 六段既有浏览器 E2E **227** 回归通过；
- 复审补充的有效根节点安全用例和 CRLF 幂等用例真实通过。

## 文档

更新：

- `docs/03`：敏感键语义族、主动内容与 canonical text 契约；
- `docs/04`：把 AT-WF-411 / 415 / 416 的失败状态更新为 REV-01 验收结果，
  并补新编号；
- `docs/08`：REV-01 安全 / canonical digest 说明；
- `docs/09`：关闭风险 69–71、数字、状态和下一步；
- `docs/07`：C1-B-D-C-A-REV-01 状态与变更记录。

## 不做

- HTTP API / DTO / client；
- UI / 版本历史 / diff / 撤销 / 恢复；
- Coordinator / Runtime / ToolWorkflow；
- Entity / WorkSetting / Chapter / 正文；
- RAG / 图谱；
- 新 migration / 表 / 列 / 触发器；
- 推送远端。

## 交付

本地提交，不推送。汇报：

- 提交号、HEAD、工作区；
- 三个修复点与新增测试；
- 全量单测、六段 E2E、空库计数、format / lint / typecheck / build；
- 三项灵敏度；
- 未做项；
- 等待复审。
