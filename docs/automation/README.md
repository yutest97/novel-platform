# Agent Bridge

本目录用于 Codex 与 Trae 的项目内接力。Git 提交是唯一可信交接凭证，
`CURRENT.json` 只维护当前状态，聊天窗口中的口头结论不作为最终事实。

## 一次性设置

1. 在 Trae 项目的 Chat / Rules 设置中新增项目规则。
2. 粘贴 `docs/automation/TRAE_PROJECT_RULE.md` 的全部内容。
3. 保持项目根目录为 `E:\小说开发`。

以后在 Trae宝或项目 Chat 中只说：

```text
执行当前任务
```

Trae 会读取 `CURRENT.json` 和对应任务卡，不需要手工转发整张卡。
Trae 的实现提交必须包含当前 `taskId`；桥接脚本以此识别真正完成提交，
不会把文档提交、截图还原或自动化脚本提交误认成任务实现。

## 状态

```text
ready_for_trae   Codex 已发卡，可启动 Trae
trae_working    Trae 正在执行
ready_for_review Trae 已提交，等待 Codex
codex_reviewing  Codex 正在复审
passed           当前卡通过
changes_requested 当前卡失败，等待修复卡
blocked          需要用户决策或环境处理
```

`passed` 不是终点：下一轮 `next` / `watch` 会读取 `nextTask`（以及可选的
`nextCard`），确认下一张卡唯一存在、工作区除 `.tmp/` 外干净后，原子切换为
`ready_for_trae`，更新 `baseCommit` 并立即启动 Trae。缺少卡、匹配不唯一或
工作区不干净时保持 `passed`，日志记录原因，等条件恢复后自动重试。

Trae 启动使用 `chat -m agent -n --maximize`，prompt 会被规范为单行后再交给
`trae-cn.cmd`。这样可以避免 `.cmd` 原生参数转发把多行文本截断，并明确创建
和显示新的 Agent 会话。

## 常用命令

```powershell
# 查看当前状态
.\scripts\agent-bridge.ps1 status

# 根据状态启动 Trae 或 Codex；不会重复启动正在执行的任务
.\scripts\agent-bridge.ps1 next

# 只启动 Trae 当前卡
.\scripts\agent-bridge.ps1 trae

# 只启动 Codex 复审
.\scripts\agent-bridge.ps1 review

# 兼容规则安装前已启动的 Trae：把指定实现提交登记为待复审
.\scripts\agent-bridge.ps1 handoff -Commit <trae提交哈希>

# Trae 未真正建立会话时，安全重启当前 task（必须尚无当前 task 的实现提交）
.\scripts\agent-bridge.ps1 trae -Force

# 每 120 秒检查一次；可最小化窗口长期运行
.\scripts\agent-bridge.ps1 watch -IntervalSeconds 120

# 启动只读实时看板（默认 http://127.0.0.1:4317）
.\scripts\agent-bridge.ps1 dashboard
```

`trae_working` 状态下，脚本只在 `baseCommit..HEAD` 中找到包含当前 `taskId`
的提交后才启动 Codex 复审；其它新提交不会触发。

Codex 复审通过时应同时写入 `nextTask` 和 `nextCard`。为兼容旧状态，
`nextCard` 缺失时会按 `docs/tasks/<nextTask>-*.md` 唯一匹配；若匹配到多张，
脚本拒绝猜测。

## 人工门禁

以下操作仍由用户确认：

- 产品范围或设计方向变化
- 推送远端、合并分支、发布
- 删除数据、回滚历史或危险数据库操作
- 最终产品验收

脚本禁止推送远端。所有日志写入 `.tmp/agent-bridge/`，不会进入 Git。

## 失败恢复

如果 Trae 或 Codex 异常退出，`CURRENT.json` 可能停在 `trae_working` 或
`codex_reviewing`。先检查：

```powershell
git status --short --branch
git log -3 --oneline
```

再由用户确认是重试、回退状态或人工处理。不要在未确认时删除提交或覆盖工作区。
