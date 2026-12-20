# CI (Node.js CI workflow, windows-launcher job): starts the CLI compiled from this checkout (npx tsc -b) through the
# launcher built by build.sh, in the client layout the install script makes. The checkout stands in for an installed
# version: a junction named like a version points to it, with node.exe copied next to bin\run.js.
$ErrorActionPreference = 'Stop'

$repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x64' }
$root = Join-Path $env:RUNNER_TEMP 'codify-client'
$launcher = Join-Path $root 'bin\codify.exe'

New-Item -ItemType Directory -Force -Path (Join-Path $root 'bin') | Out-Null
Copy-Item -Force (Join-Path $repo "windows\launcher\dist\codify-$arch.exe") $launcher
Copy-Item -Force (Get-Command node).Source (Join-Path $repo 'bin\node.exe')
New-Item -ItemType Junction -Path (Join-Path $root '9.9.9-smoke') -Target $repo | Out-Null
[IO.File]::WriteAllText((Join-Path $root 'current'), "9.9.9-smoke`r`n")

$env:CODIFY_DISABLE_AUTOUPDATE = '1'
$env:CODIFY_DISABLE_UPDATE_NOTIFIER = '1'
$env:DO_NOT_TRACK = '1'

function Fail($message) {
  Write-Error $message
  exit 1
}

$expected = (Get-Content -Raw (Join-Path $repo 'package.json') | ConvertFrom-Json).version
$version = & $launcher --version
if ($LASTEXITCODE -ne 0) { Fail "codify --version exited with $LASTEXITCODE" }
if ("$version" -notmatch [regex]::Escape($expected)) { Fail "codify --version printed '$version', expected $expected" }
Write-Host "codify --version: $version"

# The exit code comes back through the launcher
& $launcher not-a-command *> $null
if ($LASTEXITCODE -eq 0) { Fail 'An unknown command exited with 0' }
Write-Host "Unknown command exit code: $LASTEXITCODE"

# Arguments reach the CLI as typed, spaces included
$output = (& $launcher completion --shell 'not a shell' 2>&1 | Out-String)
if ($output -notmatch 'not a shell') { Fail "The argument with spaces didn't reach the CLI: $output" }

# Tab completion for PowerShell: the script it writes registers a completer that completes commands
& $launcher completion --install --shell powershell
if ($LASTEXITCODE -ne 0) { Fail "codify completion --install exited with $LASTEXITCODE" }
. (Join-Path $HOME '.codify\completions\codify.ps1')
$commandMatches = (TabExpansion2 -inputScript 'codify ap' -cursorColumn 9).CompletionMatches | ForEach-Object { $_.CompletionText }
if ($commandMatches -notcontains 'apply') { Fail "Completing 'codify ap' gave: $($commandMatches -join ', ')" }
$flags = (TabExpansion2 -inputScript 'codify apply --out' -cursorColumn 18).CompletionMatches | ForEach-Object { $_.CompletionText }
if ($flags -notcontains '--output') { Fail "Completing 'codify apply --out' gave: $($flags -join ', ')" }
Write-Host 'PowerShell completion works'

Write-Host 'The launcher works'
