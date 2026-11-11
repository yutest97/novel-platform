# Trae 项目规则：Codex / Trae 接力

当用户说“执行当前任务”时：

1. 读取：
   - `AGENTS.md`
   - `docs/09-project-memory.md`
   - `docs/07-master-roadmap.md`
   - `docs/automation/CURRENT.json`
   - `CURRENT.json` 中 `card` 指向的任务卡
2. 只执行 `CURRENT.json` 指定的任务，不顺手扩大范围。
3. 若 `status` 既不是 `ready_for_trae` 也不是 `trae_working`，停止并说明。
4. 开始实现前确认工作区除 `.tmp/` 外没有其它 Agent 的未提交改动。
5. 严格按任务卡执行实现、测试、至少两项灵敏度、全量验证、必要 E2E、静态检查和 build。
6. 完成后更新 `docs/automation/CURRENT.json`：
   - `status` 改为 `ready_for_review`
   - `traeCommit` 填本次本地提交短哈希
   - `updatedAt` 填实际时间
7. 将源码、测试、文档和 `CURRENT.json` 一起本地提交；不要在完成前把状态写成通过。
8. 本地提交信息必须包含任务 ID（例如 `C1-B-D-C-F-REV-01`），供桥接脚本定位实现提交。
9. 不推送远端。
10. 最终只汇报：提交号、HEAD、工作区、真实验证结果、灵敏度、未做项；完整证据留在仓库和 Git 提交中。

若任务卡要求人工产品决策、危险数据操作、推送或合并，先停止并请求用户确认。
