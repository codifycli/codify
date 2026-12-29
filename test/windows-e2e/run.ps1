# Windows end-to-end check, run by .github/workflows/windows-e2e.yaml on a disposable runner. It changes the machine:
# never run it on your own computer.
param(
  [Parameter(Mandatory)] [string] $Cli,
  [Parameter(Mandatory)] [string] $Plugin,
  [switch] $Elevated
)

$ErrorActionPreference = 'Stop'
$failures = @()

function Step($name) { Write-Host "`n::group::$name" }
function EndStep { Write-Host '::endgroup::' }
function Check($condition, $message) {
  if ($condition) { Write-Host "ok: $message" } else { Write-Host "::error::$message"; $script:failures += $message }
}

function Codify([string[]] $arguments) {
  Write-Host "> codify $($arguments -join ' ')"
  & node $Cli @arguments 2>&1 | Tee-Object -Variable output | Out-Host
  return @{ Code = $LASTEXITCODE; Output = ($output -join "`n") }
}

function Reload-Path {
  $machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
  $user = [Environment]::GetEnvironmentVariable('Path', 'User')
  $env:Path = "$machine;$user"
}

$work = Join-Path $env:RUNNER_TEMP 'codify-e2e'
New-Item -ItemType Directory -Force $work | Out-Null
$binDir = Join-Path $work 'bin'
New-Item -ItemType Directory -Force $binDir | Out-Null
$file = Join-Path $HOME 'codify-e2e.txt'
$link = Join-Path $HOME 'codify-e2e-link.txt'

# Resources that also run on Linux go to WSL unless they say otherwise. The hosted runners have no WSL 2, so these
# are all applied to Windows itself.
# GitHub's Windows on ARM image has no winget (App Installer): those checks are skipped there
$hasWinget = [bool](Get-Command winget -ErrorAction SilentlyContinue)
if (-not $hasWinget) { Write-Host '::warning::winget is not installed on this runner: the winget resource is skipped' }

$configs = @(
  @{ type = 'project'; plugins = @{ default = $Plugin } },
  @{ type = 'windows-settings'; showFileExtensions = $true; showHiddenFiles = $true },
  @{ type = 'env-var'; variable = 'CODIFY_E2E'; value = 'hello'; target = 'windows' },
  @{ type = 'path'; path = $binDir; target = 'windows' },
  @{ type = 'alias'; alias = 'cgs'; value = 'git status'; target = 'windows' },
  @{ type = 'file'; path = $file; contents = 'written by codify'; target = 'windows' },
  @{ type = 'symlink'; path = $link; source = $file; dependsOn = @('file'); target = 'windows' }
)
if ($hasWinget) {
  $configs += @{ type = 'winget'; packages = @('jqlang.jq') }
}
if ($Elevated) {
  $configs += @{ type = 'windows-features'; features = @('TelnetClient') }
}

$config = Join-Path $work 'codify.jsonc'
$configs | ConvertTo-Json -Depth 5 | Set-Content -Encoding utf8 $config
Get-Content $config | Out-Host

Step 'Apply'
$apply = Codify @('apply', $config, '-y', '-o', 'plain')
Check ($apply.Code -eq 0) "apply exits with 0 (got $($apply.Code))"
EndStep

Step 'Check the machine after the apply'
Reload-Path
if ($hasWinget) {
  Check ((winget list --id jqlang.jq --exact --accept-source-agreements --disable-interactivity | Out-String) -match 'jqlang.jq') 'jq is installed with winget'
}
$advanced = Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\Advanced'
Check ($advanced.HideFileExt -eq 0) 'file extensions are shown'
Check ($advanced.Hidden -eq 1) 'hidden files are shown'
Check ([Environment]::GetEnvironmentVariable('CODIFY_E2E', 'User') -eq 'hello') 'CODIFY_E2E is a user variable'
Check (([Environment]::GetEnvironmentVariable('Path', 'User') -split ';') -contains $binDir) 'the folder is on the user Path'
$profilePath = powershell.exe -NoProfile -Command '$PROFILE.CurrentUserAllHosts'
Check ((Test-Path $profilePath) -and ((Get-Content -Raw $profilePath) -match 'function cgs')) 'the alias is in the PowerShell profile'
Check ((Test-Path $file) -and ((Get-Content -Raw $file).Trim() -eq 'written by codify')) 'the file was written'
$linkItem = Get-Item $link -ErrorAction SilentlyContinue
Check ($linkItem -and $linkItem.LinkType -eq 'SymbolicLink' -and $linkItem.Target -eq $file) 'the symlink points to the file'
if ($Elevated) {
  $feature = Get-WindowsOptionalFeature -Online -FeatureName TelnetClient
  Check ($feature.State -eq 'Enabled') "TelnetClient is enabled (state $($feature.State))"
}
EndStep

Step 'Plan again: nothing may change'
$plan = Codify @('plan', $config, '-o', 'json')
Check ($plan.Code -eq 0) "plan exits with 0 (got $($plan.Code))"
$json = ($plan.Output -split "`n" | Where-Object { $_ -notmatch '^\s*>' }) -join "`n"
$start = $json.IndexOf('[')
if ($start -ge 0) {
  $resources = $json.Substring($start) | ConvertFrom-Json
  $changes = @($resources | Where-Object { $_.operation -and $_.operation -ne 'noop' })
  Check ($changes.Count -eq 0) "the second plan has no changes (got: $(($changes | ForEach-Object { "$($_.resourceType) $($_.operation)" }) -join ', '))"
} else {
  Check $false 'the plan printed JSON'
}
EndStep

Step 'Destroy'
$destroy = Codify @('destroy', $config, '-y', '-o', 'plain')
Check ($destroy.Code -eq 0) "destroy exits with 0 (got $($destroy.Code))"
EndStep

Step 'Check the machine after the destroy'
Reload-Path
if ($hasWinget) {
  Check (-not ((winget list --id jqlang.jq --exact --accept-source-agreements --disable-interactivity | Out-String) -match 'jqlang.jq')) 'jq is uninstalled'
}
if ($Elevated) {
  $feature = Get-WindowsOptionalFeature -Online -FeatureName TelnetClient
  Check ($feature.State -ne 'Enabled') "TelnetClient is disabled again (state $($feature.State))"
}
Check ($null -eq [Environment]::GetEnvironmentVariable('CODIFY_E2E', 'User')) 'CODIFY_E2E is removed'
Check (-not (([Environment]::GetEnvironmentVariable('Path', 'User') -split ';') -contains $binDir)) 'the folder is off the user Path'
Check (-not ((Test-Path $profilePath) -and ((Get-Content -Raw $profilePath) -match 'function cgs'))) 'the alias is removed from the profile'
Check (-not (Test-Path $file)) 'the file is removed'
Check (-not (Test-Path $link)) 'the symlink is removed'
EndStep

if ($failures.Count -gt 0) {
  Write-Host "`n$($failures.Count) check(s) failed:"
  $failures | ForEach-Object { Write-Host "  - $_" }
  exit 1
}
Write-Host "`nAll checks passed."
exit 0
