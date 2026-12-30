# Installs the Codify CLI on Windows, for the current user (no administrator rights needed):
#
#   irm https://releases.codifycli.com/install.ps1 | iex
#
# The PowerShell counterpart of install.sh. Downloads the latest release of the channel (CODIFY_CHANNEL, stable by
# default) for this machine's architecture, checks its SHA-256 against the release's manifest, unpacks it into
# %LOCALAPPDATA%\codify\client\<version> (where `codify update` installs the next ones), installs the launcher
# (bin\codify.exe, see windows/launcher) and adds its folder to the user's PATH. Works in Windows PowerShell 5.1 and
# PowerShell 7. Running it again reinstalls the latest version.

& {
  $ErrorActionPreference = 'Stop'
  # Invoke-WebRequest's progress bar makes downloads many times slower in Windows PowerShell
  $ProgressPreference = 'SilentlyContinue'
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

  $channel = if ($env:CODIFY_CHANNEL) { $env:CODIFY_CHANNEL } else { 'stable' }
  $releases = 'https://releases.codifycli.com'

  # A 32-bit PowerShell on 64-bit Windows reports x86 here and the real one in PROCESSOR_ARCHITEW6432
  $machine = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
  switch ($machine) {
    'AMD64' { $arch = 'x64' }
    'ARM64' { $arch = 'arm64' }
    default { throw "Codify runs on 64-bit Windows (x64 or arm64), not $machine." }
  }

  # Windows' own tar (bsdtar), by its path: an earlier tar on the PATH, like Git's GNU tar (Git for Windows with its
  # Unix tools, or a Git Bash prompt), reads C:\... as a remote host and fails with "Cannot connect to C: resolve failed"
  $tar = Join-Path $env:SystemRoot 'System32\tar.exe'
  if (-not (Test-Path -LiteralPath $tar)) {
    throw 'tar.exe is missing: Codify needs Windows 10 version 1803 or later.'
  }

  $dataDir = Join-Path $env:LOCALAPPDATA 'codify'
  $root = Join-Path $dataDir 'client'
  $bin = Join-Path $root 'bin'
  $temp = Join-Path ([IO.Path]::GetTempPath()) ("codify-install-" + [Guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Force -Path $temp, $bin | Out-Null

  try {
    $manifestUrl = "$releases/channels/$channel/codify-win32-$arch-buildmanifest"
    Write-Host "Looking up the latest $channel release ($manifestUrl)"
    $manifest = Invoke-RestMethod -UseBasicParsing -Uri $manifestUrl
    $version = if ($manifest.sha) { "$($manifest.version)-$($manifest.sha)" } else { $manifest.version }
    $baseDir = if ($manifest.baseDir) { $manifest.baseDir } else { 'codify' }

    $tarball = Join-Path $temp 'codify.tar.gz'
    Write-Host "Downloading Codify $($manifest.version) from $($manifest.gz)"
    Invoke-WebRequest -UseBasicParsing -Uri $manifest.gz -OutFile $tarball

    $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $tarball).Hash.ToLowerInvariant()
    if (-not $manifest.sha256gz -or $hash -ne $manifest.sha256gz.ToLowerInvariant()) {
      throw "The download doesn't match the release's checksum (expected $($manifest.sha256gz), got $hash). Try again."
    }

    $extracted = Join-Path $temp 'extracted'
    New-Item -ItemType Directory -Force -Path $extracted | Out-Null
    # Tarballs before 2.2.0-beta.4 have npm's .bin symlinks, which Windows can't create without Developer Mode
    & $tar -xzf $tarball -C $extracted --exclude 'codify/node_modules/.bin'
    if ($LASTEXITCODE -ne 0) { throw "Couldn't unpack $tarball (tar exited with $LASTEXITCODE)." }

    $versionDir = Join-Path $root $version
    if (Test-Path -LiteralPath $versionDir) { Remove-Item -Recurse -Force -LiteralPath $versionDir }
    Move-Item -LiteralPath (Join-Path $extracted $baseDir) -Destination $versionDir

    # The launcher: a running one can't be overwritten, but it can be renamed out of the way
    $launcher = Join-Path $bin 'codify.exe'
    if (Test-Path -LiteralPath $launcher) {
      $old = "$launcher.old"
      Remove-Item -Force -LiteralPath $old -ErrorAction SilentlyContinue
      Move-Item -Force -LiteralPath $launcher -Destination $old
      Remove-Item -Force -LiteralPath $old -ErrorAction SilentlyContinue
    }
    Copy-Item -LiteralPath (Join-Path $versionDir 'bin\codify.exe') -Destination $launcher

    # The version the launcher runs: written next to it, then renamed over it
    $utf8 = New-Object System.Text.UTF8Encoding($false)
    $current = Join-Path $root 'current'
    [IO.File]::WriteAllText("$current.tmp", $version, $utf8)
    Move-Item -Force -LiteralPath "$current.tmp" -Destination $current
    [IO.File]::WriteAllText((Join-Path $dataDir 'channel'), $channel, $utf8)

    $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    $entries = @($userPath -split ';' | Where-Object { $_ })
    if ($entries -notcontains $bin) {
      [Environment]::SetEnvironmentVariable('Path', (($entries + $bin) -join ';'), 'User')
      Write-Host "Added $bin to your PATH"
    }
    if (@($env:Path -split ';') -notcontains $bin) { $env:Path = "$env:Path;$bin" }

    $installed = & $launcher --version
    if ($LASTEXITCODE -ne 0) { throw "Codify was installed in $versionDir but doesn't start (exit code $LASTEXITCODE)." }

    Write-Host ''
    Write-Host "Installed $installed" -ForegroundColor Cyan
    Write-Host 'Type codify --help for a list of commands, and codify completion --install for Tab completion in PowerShell.' -ForegroundColor Cyan
    Write-Host 'Open a new terminal if codify is not found. Documentation: https://codifycli.com/docs' -ForegroundColor Cyan
  } finally {
    Remove-Item -Recurse -Force -LiteralPath $temp -ErrorAction SilentlyContinue
  }
}
