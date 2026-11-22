[CmdletBinding()]
param(
  [ValidateSet('status', 'next', 'trae', 'review', 'handoff', 'watch', 'dashboard')]
  [string]$Command = 'status',

  [ValidateRange(10, 3600)]
  [int]$IntervalSeconds = 120,

  [switch]$NoLaunch,

  [switch]$Force,

  [string]$Commit = 'HEAD',

  [string]$TraeCli = 'E:\Trae CN\bin\trae-cn.cmd',

  [string]$CodexCli = '',

  [ValidateRange(1024, 65535)]
  [int]$DashboardPort = 4317
)

$ErrorActionPreference = 'Stop'

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$StatePath = Join-Path $RepoRoot 'docs/automation/CURRENT.json'
$LogDir = Join-Path $RepoRoot '.tmp/agent-bridge'
if ([string]::IsNullOrWhiteSpace($CodexCli)) {
  $CodexCli = (Get-Command codex -ErrorAction Stop).Source
}

New-Item -ItemType Directory -Path $LogDir -Force | Out-Null

function Write-BridgeLog {
  param([string]$Message)
  $line = "[{0}] {1}" -f (Get-Date).ToString('s'), $Message
  Write-Host $line
  Add-Content -LiteralPath (Join-Path $LogDir 'bridge.log') -Value $line -Encoding utf8
}

function Read-State {
  if (-not (Test-Path -LiteralPath $StatePath)) {
    throw "找不到状态文件：$StatePath"
  }
  return Get-Content -LiteralPath $StatePath -Raw -Encoding utf8 | ConvertFrom-Json
}

function Write-State {
  param([object]$State)
  $State.updatedAt = (Get-Date).ToString('o')
  $json = $State | ConvertTo-Json -Depth 8
  $temp = "$StatePath.$PID.tmp"
  Set-Content -LiteralPath $temp -Value $json -Encoding utf8
  Move-Item -LiteralPath $temp -Destination $StatePath -Force
}

function Get-Head {
  return (& git -C $RepoRoot rev-parse --short HEAD).Trim()
}

function Find-TaskCommit {
  param([object]$State)
  $commits = @(
    & git -C $RepoRoot log `
      "$($State.baseCommit)..HEAD" `
      --fixed-strings `
      --grep="$($State.taskId)" `
      --format='%H'
  ) | Where-Object { $_ -match '^[0-9a-f]{40}$' }
  if ($commits.Count -eq 0) {
    return $null
  }
  return $commits[0]
}

function Assert-CleanForTrae {
  param([switch]$AllowStateChange)

  $status = @(& git -C $RepoRoot status --short)
  $unexpected = $status | Where-Object { $_ -notmatch '^\?\? \.tmp/' }
  if ($AllowStateChange) {
    $unexpected = $unexpected | Where-Object {
      $_ -ne ' M docs/automation/CURRENT.json'
    }
  }
  if ($unexpected.Count -gt 0) {
    throw "Trae 启动前工作区不干净：`n$($unexpected -join [Environment]::NewLine)"
  }
}

function Assert-TaskCard {
  param([object]$State)
  $cardPath = Join-Path $RepoRoot $State.card
  if (-not (Test-Path -LiteralPath $cardPath)) {
    throw "任务卡不存在：$cardPath"
  }
  return $cardPath
}

function Resolve-NextTaskCard {
  param([object]$State)

  $nextTask = [string]$State.nextTask
  if ([string]::IsNullOrWhiteSpace($nextTask)) {
    return $null
  }
  if ($nextTask -notmatch '^[A-Za-z0-9][A-Za-z0-9._-]*$') {
    throw "nextTask 含非法字符：$nextTask"
  }

  $tasksRoot = [IO.Path]::GetFullPath((Join-Path $RepoRoot 'docs/tasks'))
  $requestedCard = if ($State.PSObject.Properties.Name -contains 'nextCard') {
    [string]$State.nextCard
  } else {
    ''
  }

  if (-not [string]::IsNullOrWhiteSpace($requestedCard)) {
    $cardPath = [IO.Path]::GetFullPath((Join-Path $RepoRoot $requestedCard))
  } else {
    $matches = @(
      Get-ChildItem -LiteralPath $tasksRoot -Filter "$nextTask-*.md" -File
    )
    if ($matches.Count -ne 1) {
      throw "nextTask $nextTask 必须唯一匹配一张任务卡，实际匹配 $($matches.Count) 张"
    }
    $cardPath = [IO.Path]::GetFullPath($matches[0].FullName)
  }

  $relative = [IO.Path]::GetRelativePath($tasksRoot, $cardPath)
  if (
    [IO.Path]::IsPathRooted($relative) -or
    $relative -eq '..' -or
    $relative.StartsWith("..$([IO.Path]::DirectorySeparatorChar)") -or
    $relative.StartsWith("../")
  ) {
    throw "下一张任务卡必须位于 docs/tasks：$requestedCard"
  }
  if (-not (Test-Path -LiteralPath $cardPath -PathType Leaf)) {
    throw "下一张任务卡不存在：$cardPath"
  }

  $fileName = [IO.Path]::GetFileName($cardPath)
  if (-not $fileName.StartsWith("$nextTask-", [StringComparison]::Ordinal)) {
    throw "任务卡文件名与 nextTask 不匹配：$fileName"
  }

  return "docs/tasks/$($relative.Replace('\', '/'))"
}

function Invoke-PromoteNext {
  $State = Read-State
  if ($State.status -ne 'passed') {
    throw "当前状态 $($State.status) 不能推进下一张任务卡"
  }

  $nextTask = [string]$State.nextTask
  if ([string]::IsNullOrWhiteSpace($nextTask)) {
    Write-BridgeLog '当前卡已通过，但没有 nextTask；等待人工发卡。'
    return $false
  }

  $nextCard = Resolve-NextTaskCard $State
  Assert-CleanForTrae
  $head = Get-Head

  Write-BridgeLog "复审已通过：$($State.taskId) -> $nextTask / $nextCard @ $head"
  if ($NoLaunch) {
    Write-Host "Promote next task:`n$nextTask -> $nextCard (base $head)"
    return $false
  }

  $previousTask = [string]$State.taskId
  $State.taskId = $nextTask
  $State.card = $nextCard
  $State.status = 'ready_for_trae'
  $State.baseCommit = $head
  $State.traeCommit = $null
  $State.reviewCommit = $null
  $State.attempt = 1
  $State.nextTask = $null
  $State | Add-Member -NotePropertyName nextCard -NotePropertyValue $null -Force
  Write-State $State
  Write-BridgeLog "已推进下一张任务卡：$previousTask -> $nextTask / $nextCard"
  return $true
}

function Invoke-Trae {
  param([switch]$AllowStateChange)

  $State = Read-State
  if ($State.status -notin @('ready_for_trae', 'trae_working')) {
    throw "当前状态 $($State.status) 不能启动 Trae"
  }
  if ($State.status -eq 'trae_working') {
    $taskCommit = Find-TaskCommit $State
    if ($null -eq $taskCommit) {
      if (-not $Force) {
        Write-BridgeLog 'Trae 已在执行，尚未发现包含 taskId 的实现提交；等待。'
        return
      }
      Write-BridgeLog "强制重新启动 Trae：$($State.taskId)"
      $State.status = 'ready_for_trae'
      $State.traeCommit = $null
      $State.reviewCommit = $null
      Write-State $State
    } else {
      if ($Force) {
        throw "已发现 Trae 实现提交 $taskCommit，不能再强制重启动"
      }
      $State.status = 'ready_for_review'
      $State.traeCommit = $taskCommit
      Write-State $State
      Write-BridgeLog "检测到 Trae 提交 $taskCommit，转为 ready_for_review。"
      return
    }
  }

  $allowCurrentStateChange = $AllowStateChange -or $Force
  Assert-CleanForTrae -AllowStateChange:$allowCurrentStateChange
  $cardPath = Assert-TaskCard $State
  if (-not (Test-Path -LiteralPath $TraeCli)) {
    throw "找不到 Trae CLI：$TraeCli"
  }

  $State.status = 'trae_working'
  # Trae CLI 通过 .cmd 转发原生参数，多行 prompt 会被拆断，必须压成单行。
  $prompt = (
    "执行当前任务。读取仓库根目录的 AGENTS.md、docs/09-project-memory.md、" +
    "docs/07-master-roadmap.md、docs/automation/CURRENT.json 和任务卡 " +
    "$($State.card)。任务 ID：$($State.taskId)。严格按任务卡完成实现、测试、" +
    "灵敏度、全量验证与必要 E2E。完成后更新 CURRENT.json 为 ready_for_review，" +
    "写入 traeCommit，并把源码、测试、文档和状态一起本地提交。不要推送远端。"
  )

  Write-BridgeLog "启动 Trae：$($State.taskId)"
  if ($NoLaunch) {
    Write-Host "Trae prompt:`n$prompt"
    return
  }
  Write-State $State
  Push-Location $RepoRoot
  try {
    & $TraeCli chat -m agent -n --maximize -a $cardPath $prompt
  } finally {
    Pop-Location
  }
}

function Invoke-Review {
  $State = Read-State
  if ($State.status -notin @('ready_for_review', 'trae_working', 'codex_reviewing')) {
    throw "当前状态 $($State.status) 不能启动 Codex 复审"
  }
  $taskCommit = if ($State.traeCommit) { $State.traeCommit } else { Find-TaskCommit $State }
  if ($null -eq $taskCommit) {
    throw "在 $($State.baseCommit)..HEAD 中找不到包含 taskId $($State.taskId) 的实现提交"
  }

  $prompt = @"
你是 Codex 复审者，不是实现者。
读取 AGENTS.md、docs/09-project-memory.md、docs/07-master-roadmap.md、
docs/automation/CURRENT.json、任务卡 $($State.card)，并复审从
$($State.baseCommit) 到 Trae 实现提交 $taskCommit 的真实提交、测试与文档。
重点检查 `git show $taskCommit`，不要把桥接脚本 / 复审文档提交误算为任务实现。

要求：
1. 独立检查代码、测试、灵敏度、工作区和声明数字；
2. 通过时更新 docs 状态、提交复审记录，并创建下一张足够小的任务卡；
3. 不通过时创建 REV 修复卡，指出可复现问题和必须补的测试；
4. 更新 CURRENT.json：通过写 passed、nextTask 与 nextCard，并保留
   reviewCommit 为本次复审的 Trae 实现提交；失败写 changes_requested 和新的
   fix card，状态回到 ready_for_trae；
5. 本地提交，不推送远端；
6. 若需要产品决策、危险操作、推送或合并，状态写 blocked 并停止。
"@

  Write-BridgeLog "启动 Codex 复审：$($State.taskId) @ $taskCommit"
  if ($NoLaunch) {
    Write-Host "Codex prompt:`n$prompt"
    return
  }
  $State.traeCommit = $taskCommit
  $State.status = 'codex_reviewing'
  $State.reviewCommit = $taskCommit
  Write-State $State
  & $CodexCli exec -C $RepoRoot --approve-for-me $prompt
  $reviewExit = $LASTEXITCODE
  if ($reviewExit -ne 0) {
    $State = Read-State
    if ($State.status -eq 'codex_reviewing') {
      $State.status = 'ready_for_review'
      Write-State $State
    }
    throw "Codex 复审启动失败，exit=$reviewExit"
  }
}

function Invoke-Handoff {
  $State = Read-State
  $resolved = (& git -C $RepoRoot rev-parse --verify "$Commit^{commit}").Trim()
  if ($LASTEXITCODE -ne 0 -or $resolved -notmatch '^[0-9a-f]{40}$') {
    throw "无法解析实现提交：$Commit"
  }
  & git -C $RepoRoot merge-base --is-ancestor $State.baseCommit $resolved
  if ($LASTEXITCODE -ne 0) {
    throw "实现提交 $resolved 不包含当前 baseCommit $($State.baseCommit)"
  }
  $State.status = 'ready_for_review'
  $State.traeCommit = $resolved
  $State.reviewCommit = $null
  Write-State $State
  Write-BridgeLog "已登记实现提交 $resolved，等待 Codex 复审。"
}

function Invoke-Dashboard {
  $dashboardScript = Join-Path $RepoRoot 'scripts/agent-bridge-dashboard.mjs'
  if (-not (Test-Path -LiteralPath $dashboardScript -PathType Leaf)) {
    throw "找不到看板脚本：$dashboardScript"
  }
  $node = (Get-Command node -ErrorAction Stop).Source
  $url = "http://127.0.0.1:$DashboardPort"
  try {
    $health = Invoke-RestMethod -Uri "$url/healthz" -TimeoutSec 2
    if ($health.ok) {
      Write-BridgeLog "看板已运行：$url"
      Write-Host "Agent Bridge 看板：$url"
      return
    }
  } catch {
    # Port is not serving this dashboard; start it below.
  }
  $stdout = Join-Path $LogDir 'dashboard.stdout.log'
  $stderr = Join-Path $LogDir 'dashboard.stderr.log'
  $process = Start-Process `
    -FilePath $node `
    -ArgumentList @($dashboardScript, "$DashboardPort") `
    -WorkingDirectory $RepoRoot `
    -WindowStyle Hidden `
    -RedirectStandardOutput $stdout `
    -RedirectStandardError $stderr `
    -PassThru
  Start-Sleep -Milliseconds 700
  if ($process.HasExited) {
    $errorText = if (Test-Path -LiteralPath $stderr) {
      Get-Content -LiteralPath $stderr -Raw
    } else {
      ''
    }
    throw "看板启动失败：$errorText"
  }
  Write-BridgeLog "看板已启动：$url（PID $($process.Id)）"
  Write-Host "Agent Bridge 看板：$url"
}

function Invoke-Next {
  $State = Read-State
  Write-BridgeLog "当前任务：$($State.taskId) / $($State.status) / HEAD $(Get-Head)"
  switch ($State.status) {
    'ready_for_trae' { Invoke-Trae }
    'trae_working' {
      $taskCommit = Find-TaskCommit $State
      if ($null -eq $taskCommit) {
        Write-BridgeLog '等待 Trae 提交；不重复启动。'
      } else {
        $State.status = 'ready_for_review'
        $State.traeCommit = $taskCommit
        Write-State $State
        Invoke-Review
      }
    }
    'ready_for_review' { Invoke-Review }
    'codex_reviewing' {
      Write-BridgeLog 'Codex 正在复审或上次异常退出；请检查后人工恢复状态。'
    }
    'passed' {
      if (Invoke-PromoteNext) {
        Invoke-Trae -AllowStateChange
      }
    }
    'changes_requested' {
      Write-BridgeLog "当前卡未通过，修复卡=$($State.card)"
    }
    'blocked' {
      Write-BridgeLog '任务被阻塞，等待用户处理。'
    }
    default { throw "未知状态：$($State.status)" }
  }
}

switch ($Command) {
  'status' {
    $State = Read-State
    [pscustomobject]@{
      taskId = $State.taskId
      status = $State.status
      card = $State.card
      baseCommit = $State.baseCommit
      traeCommit = $State.traeCommit
      reviewCommit = $State.reviewCommit
      currentHead = Get-Head
      nextTask = $State.nextTask
      nextCard = $State.nextCard
    } | Format-List
  }
  'next' { Invoke-Next }
  'trae' { Invoke-Trae -Force:$Force }
  'review' { Invoke-Review }
  'handoff' { Invoke-Handoff }
  'dashboard' { Invoke-Dashboard }
  'watch' {
    Write-BridgeLog "开始 watch，间隔 $IntervalSeconds 秒。"
    while ($true) {
      try {
        Invoke-Next
      } catch {
        Write-BridgeLog "本轮失败：$($_.Exception.Message)"
      }
      Start-Sleep -Seconds $IntervalSeconds
    }
  }
}
