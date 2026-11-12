# Trae 任务卡：C1-B-D-C-H-C-A Story Bible 结构编辑 E2E

## 开始前

1. 读取 `AGENTS.md`
2. 读取 `docs/09-project-memory.md`
3. 读取 `docs/07-master-roadmap.md`
4. 读取 `docs/tasks/C1-B-D-C-H-B-B-C-A-sibling-drag-ui.md`
5. 读取 `apps/web/app/works/[id]/story-bible/page.tsx`
6. 读取现有 `apps/web/e2e` Story Bible / Work 测试夹具
7. 读取 `apps/web/playwright.config.*` 与六段 E2E 编排脚本

代码基线：`905bb4a`（H-B-B-C-A 同级拖拽）。
执行方：Trae。工作区除 `.tmp/` 外必须干净；未得到用户明确要求，不推送远端。
完成后把 `docs/automation/CURRENT.json` 的 `taskId` / `card` 切到本卡，
状态写 `ready_for_review`，`baseCommit` 写 `905bb4a`，`traeCommit` 写真实
实现提交哈希，并随实现一起本地提交。

本卡只新增 Story Bible 结构编辑浏览器 E2E 与必要测试夹具；不改服务端契约，
不做正式 Entity / WorkSetting 写回，不做跨父拖拽或触摸手势。

## E2E 范围

新增 `apps/web/e2e/novel-story-bible-structure.spec.ts`，标签
`@story-bible-structure`，至少覆盖：

1. 当前版本进入编辑后修改 title / body / nodeType / metadata；
2. 新增根节点和子节点，确认出现在草稿列表；
3. 删除叶节点成功；有子节点与最后一个节点删除被拒绝；
4. 同级上移 / 下移与边界按钮禁用；
5. 改父成功、后代 / 环拒绝显示固定文案；
6. 同 parent 拖拽成功后 ordinal 变化，metadata 不变；
7. 跨 parent 拖拽只显示固定错误且草稿不变；
8. metadata 非法 JSON 禁用保存，取消编辑触发确认；
9. 只填写新增表单但未提交时，取消 / 返回触发未保存确认；
10. 保存完整 7 字段草稿后版本号增加，重新读取显示的节点与草稿一致；
11. 历史版本只读，不出现结构编辑控件；
12. XSS fixture 只按纯文本显示，`window.__xss` 未赋值；
13. 390×844 视口下拖拽 / 上下移动 / 父节点选择器不撑破页面。

如果现有六段脚本只能容纳固定段数，可以把本 spec 作为一个独立新段，或并入
现有 Story Bible 段；必须明确真实退出码与总用例数，不能用等待、放宽断言或
跳过掩盖失败。

## 测试夹具

- 使用独立 E2E 数据库和现有真实 route / 权限链；
- 通过正式 API 或现有测试种子创建 Work / Story Bible / current nodes；
- 不新增生产测试后门，不写用户口令、Cookie、正文到 URL / storage / 日志；
- 清理 `.e2e-*` 必须等 Playwright 真实退出后执行；
- 截图基线若变化，完成后还原，除非本卡明确要求更新。

## 灵敏度

至少两项：

1. 暂停拖拽 drop handler 或移除跨组错误 → 对应 E2E 失败；
2. 移除新增表单 leaveDirty / metadata submit gate → 取消或保存门禁 E2E 失败。

恢复后全绿。

## 验证

```text
pnpm --filter @novel/web test
pnpm test
pnpm format:check
pnpm lint
pnpm typecheck
pnpm build
pnpm --filter @novel/web test:e2e
git diff --check
git show --check
```

必须：

- 单测数量不得减少：结构编辑器至少 **79**，web 至少 **838**，全量至少 **2024**；
- 既有六段 E2E **227** 全部回归；
- 新增 `@story-bible-structure` E2E 全部通过，总 E2E 数如实增加；
- 无 migration，空库保持
  **24 migrations / 33 表 / 35 distinct 触发器 / 101 CHECK**；
- 不使用 `dangerouslySetInnerHTML`，不新增 skip / fixme。

## 文档

更新：

- `docs/04`：结构编辑浏览器验收与 E2E 计数；
- `docs/08`：E2E 场景、请求隔离与安全边界；
- `docs/09`：能力、数字、风险、下一步；
- `docs/07`：H-C-A 状态与剩余可选增强边界。

## 不做

- 跨父拖拽、触摸手势；
- 历史版本结构编辑；
- API / service / DB / migration 变更；
- 正式 Entity / WorkSetting / Chapter / 正文写回；
- 版本 diff、撤销 / 恢复、自动 revision；
- Coordinator / Runtime / ToolWorkflow；
- RAG / 图谱；
- 推送远端。

## 交付

本地提交，不推送。汇报：

- 提交号、HEAD、工作区；
- E2E 文件、夹具、场景清单与六段 / 新段编排；
- 单测、完整 E2E、空库、静态检查、build；
- 两项灵敏度；
- 未做项；
- 等待复审。
