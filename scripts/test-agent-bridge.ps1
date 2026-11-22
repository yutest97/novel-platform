[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'

$sourceScript = Join-Path $PSScriptRoot 'agent-bridge.ps1'
$tempRoots = [System.Collections.Generic.List[string]]::new()
$passed = 0

function Assert-Equal {
  param(
    [object]$Actual,
    [object]$Expected,
    [string]$Message
  )
  if ($Actual -ne $Expected) {
    throw "$Message`nExpected: $Expected`nActual:   $Actual"
  }
}

function Assert-True {
  param(
    [bool]$Condition,
    [string]$Message
  )
  if (-not $Condition) {
    throw $Message
  }
}

function New-TestRepo {
  $root = Join-Path ([IO.Path]::GetTempPath()) "novel-agent-bridge-$([Guid]::NewGuid().ToString('N'))"
  $tempRoots.Add($root)
  New-Item -ItemType Directory -Path (Join-Path $root 'scripts') -Force | Out-Null
  New-Item -ItemType Directory -Path (Join-Path $root 'docs/automation') -Force | Out-Null
  New-Item -ItemType Directory -Path (Join-Path $root 'docs/tasks') -Force | Out-Null
  Copy-Item -LiteralPath $sourceScript -Destination (Join-Path $root 'scripts/agent-bridge.ps1')

  & git -C $root init --quiet
  & git -C $root config user.email 'agent-bridge-test@example.invalid'
  & git -C $root config user.name 'Agent Bridge Test'

  $state = [ordered]@{
    taskId = 'CURRENT-001'
    card = 'docs/tasks/CURRENT-001-current.md'
    status = 'passed'
    baseCommit = 'BASE'
    traeCommit = '1111111111111111111111111111111111111111'
    reviewCommit = '1111111111111111111111111111111111111111'
    attempt = 1
    nextTask = 'NEXT-001'
    nextCard = $null
    updatedAt = '2026-01-01T00:00:00.0000000+08:00'
  }
  Set-Content -LiteralPath (Join-Path $root 'docs/automation/CURRENT.json') `
    -Value ($state | ConvertTo-Json) -Encoding utf8
  Set-Content -LiteralPath (Join-Path $root 'docs/tasks/CURRENT-001-current.md') `
    -Value '# Current' -Encoding utf8
  Set-Content -LiteralPath (Join-Path $root 'docs/tasks/NEXT-001-next.md') `
    -Value '# Next' -Encoding utf8

  $fakeCodex = Join-Path $root 'fake-codex.cmd'
  Set-Content -LiteralPath $fakeCodex -Value '@exit /b 0' -Encoding ascii
  $fakeTrae = Join-Path $root 'fake-trae.ps1'
  $fakeTraeBody = @'
$payload = [ordered]@{
  arguments = @($args)
  workingDirectory = (Get-Location).Path
}
$payload | ConvertTo-Json -Depth 4 | Set-Content `
  -LiteralPath (Join-Path $PSScriptRoot 'trae-invocation.json') -Encoding utf8
'@
  Set-Content -LiteralPath $fakeTrae -Value $fakeTraeBody -Encoding utf8

  & git -C $root add .
  & git -C $root commit --quiet -m 'test fixture'

  return [pscustomobject]@{
    Root = $root
    Script = Join-Path $root 'scripts/agent-bridge.ps1'
    State = Join-Path $root 'docs/automation/CURRENT.json'
    Codex = $fakeCodex
    Trae = $fakeTrae
    TraeCapture = Join-Path $root 'trae-invocation.json'
  }
}

function Read-TestState {
  param([object]$Repo)
  return Get-Content -LiteralPath $Repo.State -Raw -Encoding utf8 | ConvertFrom-Json
}

function Invoke-TestBridge {
  param(
    [object]$Repo,
    [string[]]$Arguments = @()
  )
  $args = @(
    '-NoProfile',
    '-ExecutionPolicy', 'Bypass',
    '-File', $Repo.Script,
    '-CodexCli', $Repo.Codex,
    '-TraeCli', $Repo.Trae
  ) + $Arguments
  $output = & pwsh @args 2>&1
  return [pscustomobject]@{
    ExitCode = $LASTEXITCODE
    Output = ($output -join [Environment]::NewLine)
  }
}

try {
  $repo = New-TestRepo
  $head = (& git -C $repo.Root rev-parse --short HEAD).Trim()
  $result = Invoke-TestBridge $repo -Arguments @('next')
  $state = Read-TestState $repo
  Assert-Equal $result.ExitCode 0 "passed 应自动推进并启动 Trae`nOutput:`n$($result.Output)"
  Assert-Equal $state.taskId 'NEXT-001' 'taskId 应切到 nextTask'
  Assert-Equal $state.card 'docs/tasks/NEXT-001-next.md' 'card 应切到唯一匹配卡'
  Assert-Equal $state.baseCommit $head 'baseCommit 应为推进时 HEAD'
  Assert-Equal $state.status 'trae_working' '自动启动后状态应为 trae_working'
  Assert-Equal $state.traeCommit $null '新卡 traeCommit 应清空'
  Assert-Equal $state.reviewCommit $null '新卡 reviewCommit 应清空'
  Assert-Equal $state.nextTask $null 'nextTask 应已消费'
  Assert-True ($result.Output -match '复审已通过：CURRENT-001 -> NEXT-001') '日志应记录自动推进'
  $invocation = Get-Content -LiteralPath $repo.TraeCapture -Raw -Encoding utf8 |
    ConvertFrom-Json
  $arguments = @($invocation.arguments)
  $prompt = [string]$arguments[-1]
  Assert-Equal $arguments[0] 'chat' 'Trae 命令应以 chat 开始'
  Assert-True ($arguments -contains '-n') 'Trae 应强制新建会话'
  Assert-True ($arguments -contains '--maximize') 'Trae 会话应最大化显示'
  Assert-True ($prompt -notmatch '[\r\n]') 'Trae prompt 必须是单行'
  Assert-True ($prompt -match 'C1-D-D-D-I|NEXT-001') 'Trae prompt 应包含任务 ID'
  Assert-Equal $invocation.workingDirectory $repo.Root 'Trae 应在仓库根目录启动'
  $passed++

  $repo = New-TestRepo
  $statePath = $repo.State
  $state = Read-TestState $repo
  $state.nextCard = 'docs/tasks/NEXT-001-next.md'
  Set-Content -LiteralPath $statePath -Value ($state | ConvertTo-Json) -Encoding utf8
  & git -C $repo.Root add docs/automation/CURRENT.json
  & git -C $repo.Root commit --quiet -m 'record next card'
  $result = Invoke-TestBridge $repo -Arguments @('next')
  $state = Read-TestState $repo
  Assert-Equal $result.ExitCode 0 'nextCard 显式存在时应自动推进'
  Assert-Equal $state.status 'trae_working' 'nextCard 场景应启动 Trae'
  $passed++

  $repo = New-TestRepo
  $result = Invoke-TestBridge $repo -Arguments @('next', '-NoLaunch')
  $state = Read-TestState $repo
  Assert-Equal $result.ExitCode 0 'NoLaunch 应成功完成 dry-run'
  Assert-Equal $state.status 'passed' 'NoLaunch 不得修改状态'
  Assert-True ($result.Output -match 'Promote next task') 'NoLaunch 应显示待推进信息'
  $passed++

  $repo = New-TestRepo
  Remove-Item -LiteralPath (Join-Path $repo.Root 'docs/tasks/NEXT-001-next.md')
  & git -C $repo.Root add -u
  & git -C $repo.Root commit --quiet -m 'remove next card'
  $result = Invoke-TestBridge $repo -Arguments @('next')
  $state = Read-TestState $repo
  Assert-True ($result.ExitCode -ne 0) '缺少下一张卡时应失败'
  Assert-Equal $state.status 'passed' '缺少卡时不得推进状态'
  $passed++

  $repo = New-TestRepo
  Set-Content -LiteralPath (Join-Path $repo.Root 'docs/tasks/NEXT-001-another.md') `
    -Value '# Ambiguous' -Encoding utf8
  & git -C $repo.Root add docs/tasks/NEXT-001-another.md
  & git -C $repo.Root commit --quiet -m 'add ambiguous card'
  $result = Invoke-TestBridge $repo -Arguments @('next')
  $state = Read-TestState $repo
  Assert-True ($result.ExitCode -ne 0) '下一张卡不唯一时应失败'
  Assert-Equal $state.status 'passed' '卡不唯一时不得推进状态'
  $passed++

  $repo = New-TestRepo
  Set-Content -LiteralPath (Join-Path $repo.Root 'dirty.txt') -Value 'dirty' -Encoding utf8
  $result = Invoke-TestBridge $repo -Arguments @('next')
  $state = Read-TestState $repo
  Assert-True ($result.ExitCode -ne 0) '工作区不干净时应拒绝启动下一卡'
  Assert-Equal $state.status 'passed' '脏工作区不得推进状态'
  $passed++

  $repo = New-TestRepo
  $state = Read-TestState $repo
  $state.nextTask = $null
  Set-Content -LiteralPath $repo.State -Value ($state | ConvertTo-Json) -Encoding utf8
  & git -C $repo.Root add docs/automation/CURRENT.json
  & git -C $repo.Root commit --quiet -m 'no next task'
  $result = Invoke-TestBridge $repo -Arguments @('next')
  $state = Read-TestState $repo
  Assert-Equal $result.ExitCode 0 '没有 nextTask 时应正常等待人工发卡'
  Assert-Equal $state.status 'passed' '没有 nextTask 时应保持 passed'
  $passed++

  $repo = New-TestRepo
  $state = Read-TestState $repo
  $state.status = 'trae_working'
  Set-Content -LiteralPath $repo.State -Value ($state | ConvertTo-Json) -Encoding utf8
  & git -C $repo.Root add docs/automation/CURRENT.json
  & git -C $repo.Root commit --quiet -m 'mark trae working'
  $result = Invoke-TestBridge $repo -Arguments @('trae', '-Force')
  $state = Read-TestState $repo
  Assert-Equal $result.ExitCode 0 'Force 应能恢复未启动成功的 Trae'
  Assert-Equal $state.status 'trae_working' 'Force 后应重新进入 trae_working'
  Assert-True ($result.Output -match '强制重新启动 Trae') 'Force 应记录重启动日志'
  Assert-True (Test-Path -LiteralPath $repo.TraeCapture) 'Force 应真正调用 Trae CLI'
  $passed++

  Write-Host "agent-bridge tests passed: $passed"
} finally {
  foreach ($root in $tempRoots) {
    if (Test-Path -LiteralPath $root) {
      Remove-Item -LiteralPath $root -Recurse -Force
    }
  }
}
