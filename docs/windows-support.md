# Windows support: architecture and changes

Status: being implemented. Targets, the CLI on Windows, the relay, the distro selection, the optimistic plan, the
elevated helper and reboot requests are in; retry and resume, distribution and the host resources are not.

Codify runs on macOS and Linux. This document describes how it runs on Windows: the CLI runs natively on Windows,
Linux resources are applied inside WSL, and a small set of resources are applied to Windows itself. It ends with the
list of changes per repository and the order to make them in.

## Decisions so far

- The CLI is a native Windows program. Most resources are applied inside WSL; only resources that have to live on
  Windows (winget, WSL itself, GUI apps, Windows settings) are ported to Windows.
- Each resource has an optional `target`: `windows`, `wsl` or `wsl:<distro>`. Config files stay flat (no nested blocks).
- On a Windows machine, a resource without `target` goes to WSL unless it only runs on Windows.
- Codify is installed inside the WSL distro too, as a regular Linux install the user can run there. The host starts it
  as a relay (`codify relay`, a hidden command): it forks the plugins inside WSL and passes their messages to the CLI on
  Windows. Plugin-core and the Linux resources don't change for it.
- WSL uses the user's default distro when it is a full Linux distribution (not `docker-desktop`), else another one that
  is, else Codify installs Ubuntu LTS.
- When the distro doesn't exist yet, its resources are planned as creates (an optimistic plan), because to the user
  that part is an install.
- A reboot pauses the apply. Resuming is the same command as retrying a failed apply.
- The plan is grouped by environment, Windows first.
- Host commands run in Windows PowerShell 5.1.
- Builds for x64 and arm64, signed with Azure Trusted Signing.
- `codify test` is out of scope.

## Terms

- Host: Windows itself.
- Target: where a resource is applied. `windows` (the host) or a WSL distro.
- Relay: the Codify process running inside a distro on behalf of the CLI on the host.
- Host plugin: the default plugin running on Windows, for resources that support Windows.

## 1. Targets

### Config

`target` is a core field of every resource and template declaration, like `os` and `dependsOn`, and is never sent to a
plugin.

```jsonc
[
  { "type": "project", "windows": { "distro": "Ubuntu-24.04" } }, // optional, see "Choosing the distro"
  { "type": "vscode" },                                          // Windows only, goes to the host
  { "type": "nvm", "nodeVersions": ["lts"] },                    // Linux only, goes to WSL
  { "type": "git", "name": "host", "target": "windows" },        // runs on both, pinned to the host
  { "type": "template", "source": "@codify/python", "target": "wsl" }
]
```

Values: `windows`, `wsl` (the distro Codify picked, see section 4) or `wsl:<distro name>`.

### Resolving a resource's target

In order, the first rule that applies wins:

1. `target` on the resource.
2. The target of what brought it in. Resources added by `requires` go to the same target as the resource that required
   them (curl for an `nvm` in WSL goes to WSL). Resources from a template declared with a `target` get that target,
   through `origins` like `os` does today.
3. A resource whose definition supports Windows only goes to the host.
4. Everything else goes to WSL.

This only applies when the CLI runs on Windows. On macOS and Linux:

- `target: windows` resources are left out, like a resource whose `os` doesn't match.
- `target: wsl` means "this machine" on Linux and is left out on macOS.

So a config written for a Windows machine with WSL also applies on a Linux laptop, and a Mac user's config applies in
WSL without edits.

Later, if needed: a `preferredTarget` on resource definitions that run on both (to send VS Code-like resources to the
host by default), and a `defaultTarget` in the project block. Neither is part of the first version.

### Identity across targets

The same type can be declared once per target (git on the host and git in WSL). Internally a resource is identified by
its target and its id. In `dependsOn`, a plain id (`"git"`) matches the resource in the same target first, then any
target; `"windows:git"` and `"wsl:git"` are explicit. Two blocks of the same type in the same target need names, as
today.

`TemplateResourceMerger` only merges resources of the same target.

### Where the target is used

- `os` filters and `when` are evaluated per target: a resource going to WSL sees `os` = `linux` and the distro's
  os-release, a resource on the host sees `windows`.
- The dependency graph is one graph across targets. Each resource going to WSL gets an implicit dependency on the
  `wsl` resource that creates its distro.
- Plugins are keyed by target: the host plugin answers for `windows`, the relay's plugin for each distro.

## 2. Processes and the relay

```
Windows                                         WSL distro
codify (CLI, UI, plan, prompts)                 codify relay (the distro's own Codify install)
 ├─ host plugin   (fork + IPC, as today)   ◄──stdin/stdout via wsl.exe──►  ├─ default plugin (fork + IPC, as today)
 └─ elevated helper (one UAC prompt per run)                               └─ sudo commands (spawn.ts, as today)
```

### Why a relay

`fork()`'s IPC channel only connects two Node processes on the same OS and can't pass through `wsl.exe`. A Windows Node
process can't run the Linux plugin either: the plugin uses `fs`, `os.homedir()` and `process.platform` everywhere, and
on Windows those point at the Windows filesystem. The relay is a Linux Node process at the other end of a stdio
connection, and from there it starts plugins the way the Linux CLI does today.

### What the relay is

A hidden command of the regular Linux CLI installed in the distro:

```
wsl.exe -d <distro> --cd ~ -- codify relay
```

The relay is a mode, not a separate build. The Linux CLI already has Node and the code the WSL side needs: starting
plugins (`plugin-process.ts`), the plugin cache and download (`plugin-cache.ts`, `resolver.ts`), running commands as
root with node-pty (`spawn.ts`, `sudo.ts`) and the startup output filter (`startup-output.ts`). `codify relay` reads
the protocol below on stdin instead of drawing a UI. The same install is a normal `codify` the user can run inside WSL.

A user who installs Codify on Windows and has WSL resources gets Codify in WSL as well. Running it there works like on
any Linux machine: resources with `target: windows` are left out (section 1).

### Installing Codify in the distro

Installing Codify is part of starting the relay, not only of the `wsl` resource, because a user's distro can already
exist (then the `wsl` resource never runs). When the host needs a relay:

1. It looks for `codify` in the distro (`wsl -d <distro> -- sh -lc 'command -v codify && codify --version'`). An
   install the user made themselves (apt, the install script) is used as it is.
2. None found: the host downloads the Linux tarball (linux-x64 or linux-arm64, from the host's channel) itself into the
   user's home through `\\wsl.localhost\<distro>\` and unpacks it there with the distro's `tar`, into
   `~/.local/lib/codify`, links `~/.local/bin/codify` and adds `~/.local/bin` to the PATH in `~/.bashrc` (and `~/.zshrc`
   when it exists). The install script uses `/usr/local`, which needs sudo; this needs no sudo and no curl in the distro.
3. Older than the host: the host runs `codify update` inside the distro first. An install managed by apt or Homebrew
   (`notUpdatable`) can't update itself: the host tells the user the command (`sudo apt-get install --only-upgrade
   codify`) and offers to run it. apt's runs as root through `wsl.exe -u root`, so no sudo password is needed.
   If the newest version on the distro's own channel is still older (a beta host, a stable distro), the host's channel is
   used: `codify update <channel>`, or an install in `~/.local` next to apt's or Homebrew's.

The `wsl` resource runs the same install right after creating a distro. Nothing is installed in WSL for configs
without WSL resources.

### Versions

The two installs update separately (the WSL one can update itself, or through apt), so their versions can differ. The
relay protocol has its own version number (`protocol` in `ready`), separate from the CLI's:

- The host requires the WSL install to be at least its own version, and updates it when it's older (above).
- A newer WSL install is fine as long as it still speaks the host's protocol version. A change to the protocol is
  backward compatible, or bumps the number; the host then asks to update itself.

### Protocol between the CLI and the relay

Newline delimited JSON on the relay's stdin and stdout. Its stderr is passed to the host as plugin stderr.

- Host to relay: `start { id, plugin, path|version, secureMode }`, `send { plugin, message }` (any plugin IPC message),
  `run { id, command, options, password?, columns, rows }` (a command the CLI runs for a plugin: root or stdin
  commands), `input { id, data }`, `stop { id }`, `validateSudo { id, password }`, `shutdown`.
- Relay to host: `ready { protocol, version, os, distro, arch, osRelease, passwordlessSudo }`, `started { id, plugin }`,
  `message { plugin, message }` (everything a plugin sends, including `command_started`, `output` and
  `COMMAND_REQUEST`), `stdout` / `stderr { plugin, data }` (the plugin's pipes), `exit { plugin, code }`,
  `runOutput { id, data }`, `runExit { id, result }`, `sudoValid { id, valid }`, `error { id?, message }`.
- The protocol is version 1 (`RELAY_PROTOCOL_VERSION` in `src/wsl/relay-protocol.ts`). Lines that aren't JSON messages
  (a login shell's greeting) are ignored.

Prompts stay on the host. When a plugin in WSL asks for root, its `COMMAND_REQUEST` comes up to the host, the CLI asks
for the sudo password in its usual UI, and sends `run` back with it. The relay runs `sudo` inside WSL with the existing
`spawn.ts` code and streams the output back, so previews, `[i]` and `[x]` work as today. The password is held in the
host's memory only, as today.

The relay exits when its stdin closes, so it never outlives the CLI. Both ends are the CLI, so the protocol lives in the
CLI's code with its version number, not in `@codifycli/schemas`.

### On the host

`PluginManager` gets a second kind of plugin process, `RelayedPluginProcess`, with the same interface as
`PluginProcess` (send a message, receive messages, kill). Plan and apply code keep addressing plugins through
`PluginManager`, which routes by target.

### Elevation on the host

Windows has UAC instead of sudo. On the first `requiresRoot` command for the host in a run, the CLI starts an elevated
helper (`codify elevated-helper`, started with `Start-Process -Verb RunAs`, so one UAC prompt per run). It connects back
over a named pipe with a random secret given on its command line, accepts only that connection, runs the commands it is
sent and exits with the CLI. The Sudo password setting on "Ask every time" means a UAC prompt for every root command.

The pipe carries newline delimited JSON: the helper says `hello { secret }`, then the CLI sends `run { id, command,
cwd, env }`, `input { id, data }` and `stop { id }`, and the helper answers `output { id, data }` and `exit { id, code }`.
Commands run in Windows PowerShell 5.1 like the CLI's own.

## 3. The host plugin (plugin-core on Windows)

The default plugin runs on Windows too, for the resources whose `operatingSystems` include `OS.Windows`. Plugin-core
needs:

- A Windows `SequentialPty`: node-pty (ConPTY) running `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy
  Bypass -Command ...`. Bypass applies to that process only.
- A Windows `BackgroundPty`: it can't use `mkfifo`. Each refresh command runs as its own process writing to a temporary
  file (or a pipe), which keeps the parallel refreshes.
- `interactive: true` on Windows reloads PATH and the other user and machine variables from the registry
  (`HKCU\Environment`, `HKLM\...\Session Manager\Environment`) before the command, so a tool installed in a previous
  step is found. Profiles are never loaded for Codify's own commands.
- `Utils.installViaPkgMgr` / `uninstallViaPkgMgr` on Windows use winget (`PackageManager.WINGET`): `--id <id> --exact
  --silent --accept-package-agreements --accept-source-agreements`, user scope when the package supports it.
  `packageName` per manager keeps working (winget ids look like `Git.Git`).
- `FileUtils.addToShellRc` and friends write to the profile of each installed PowerShell (`$PROFILE` of 5.1, and of 7
  when `pwsh` exists), found with PowerShell itself, never built by hand (OneDrive moves Documents).
- `FileUtils.addPathToPrimaryShellRc` on Windows edits the user's `Path` in the registry and broadcasts
  `WM_SETTINGCHANGE`. Resources that change PATH add an apply notice that new terminals pick it up.
- `Utils.isWindows()`, `getShell()` returning PowerShell, os-release equivalents (Windows version and build).
- `requiresRoot` commands go to the CLI as today (`COMMAND_REQUEST`), which sends them to the elevated helper.

Why 5.1 and not PowerShell 7: 5.1 ships with every Windows 10 and 11 and doesn't change underneath us. 7 is optional and
behaves differently in places, so resources would act differently from machine to machine. Users' own PowerShell 7
setup is still handled through the profiles above.

## 4. WSL and the distro

### Choosing the distro

1. `project.windows.distro` when set.
2. The default distro from `wsl --list --verbose`, if it passes the check below.
3. The first other distro that passes.
4. None: Codify adds a `wsl` resource that installs Ubuntu LTS.

The check runs `wsl -d <name> -e sh -c 'cat /etc/os-release; command -v bash'` and needs WSL 2, bash, and an `ID` or
`ID_LIKE` in a supported family (debian, rpm or arch based). This rules out `docker-desktop`, Rancher Desktop and podman
machines without a list of names. WSL 1 distros are refused with a message (no systemd, no Docker). The plan says which
distro was picked and why when it isn't the default.

### The `wsl` resource (default plugin, host)

Installs WSL (`wsl --install --no-distribution`, enables the optional features) and a distro (`wsl --install -d <distro>
--no-launch`), creates the Linux user as root (`useradd`, `chpasswd`) with the username and password from the values
form, and sets it as the distro's default user. It then installs Codify in the distro (section 2). Codify knows the
sudo password for the relay's first run.

When WSL isn't installed and a config has resources going to WSL, the CLI adds a `wsl` resource itself, like it adds
`xcode-tools` on macOS (AUTO-ADDED badge, "required by nvm, pyenv, ...").

`destroy` of the `wsl` resource unregisters the distro, which removes everything in it, so the resources inside aren't
planned separately.

### Optimistic plan

When the distro doesn't exist at plan time, the relay can't start, so nothing in it can be refreshed. Its resources
are planned as creates and shown under "Ubuntu (new)". Parameters are checked against the resource's JSON schema on
the host; the plugin's own validation runs once the relay is up.

The host plugin needs the Linux definitions for this. Its `initialize` also returns the definitions of resources that
don't run on Windows (from `describeResources()`, which already has `requires` per OS), marked unsupported here, so
the CLI can resolve targets, add required resources and validate without WSL.

During the apply, once the `wsl` resource is applied, the CLI starts the relay and plans the distro's resources for real.
If the result is still all creates (the usual case) the apply continues without asking again. If something differs
(the distro existed after all), the CLI shows the differences and asks.

### Paths

- `~` in a parameter is the home of the target the resource is applied to.
- The config file can live on `C:\` or in the distro. Relative paths are resolved against the config's directory as
  seen from the target (`/mnt/c/...` from WSL, `\\wsl.localhost\<distro>\...` from the host).
- `git-repository` and `project-install` going to WSL warn when their directory is under `/mnt/` (slow, and CRLF line
  endings).

## 5. Plan and apply output

- The plan is grouped by environment: Windows first, then each distro ("Ubuntu (WSL)", or "Ubuntu (new)"). Each group
  has its own counts under the same `◆ Plan` step, and the confirmation counts everything.
- The apply runs in dependency order across environments. Order is mostly host, then WSL, but integrations go back and
  forth (Docker Desktop on the host, then the distro, then Docker's WSL integration for that distro on the host).
- The progress view keeps the same groups; rows tick off in the order they run.
- JSON output and the agent's `codify_plan` / `codify_apply` results include each resource's `target`.

## 6. Retry and resume

A run that stops at a resource, because it failed or because a reboot is needed, can be continued with one command.
This extends the retry-on-error work in progress.

- Run state in `~/.codify/runs/<id>.json`: config source and its hash, resources done, the resource it stopped at and
  why (`failed` or `paused: reboot`), targets and the distro, variable answers (never sensitive answers, secrets or
  passwords).
- Continuing plans the remaining resources again instead of replaying the saved plan, and skips the ones already done.
  If the config's hash changed, it refuses and suggests a normal apply.
- A resource asks for a reboot with a plugin message, `reboot_request { resourceType, reason }` (no reply). The CLI
  stops after that resource, marks the rest as not applied and tells the user to restart and run the same command
  again. On Windows, when the user agrees, it adds a `HKCU\Software\Microsoft\Windows\CurrentVersion\RunOnce` value
  that opens PowerShell in the same directory with the same command at the next login; running Codify by hand first
  removes the value. The next run plans everything again, so the resource that asked (the `wsl` resource, whose distro
  doesn't exist yet) is planned again too. Until saved runs exist, that is the whole hand-off: later, the value will run
  `codify retry --run <id>`.
- `codify retry` without an id continues the most recent unfinished run. Runs expire after a few days.

## 7. The CLI on Windows

Things in the CLI that assume macOS or Linux today:

- `src/utils/spawn.ts`: builds `sudo -S <<<` command lines and uses `ShellUtils.getDefaultShell()`. On Windows, root
  commands go to the elevated helper and others run in PowerShell. WSL commands go to the relay.
- `src/utils/shell.ts` / `ShellUtils.checkShell`: the shell check on Windows checks PowerShell starts and doesn't
  prompt.
- `src/utils/os-utils.ts`: Windows version and build, WSL status, default distro.
- `src/utils/open.ts`: `start` on Windows (it already handles WSL).
- `src/utils/sleep-inhibitor.ts`: `SetThreadExecutionState` through PowerShell.
- `src/utils/clock-check.ts`: offer `w32tm /resync` on Windows.
- `src/utils/register-kill-listeners.ts`: no POSIX signals for children on Windows; kill the process tree
  (`taskkill /T /F`), close the relay's stdin.
- `src/utils/startup-output.ts`, `src/utils/shell-env.ts`: Unix only, skip on the host.
- `src/completion/`: a PowerShell completion script (`Register-ArgumentCompleter`) added to the user's profile; the
  zsh, bash and fish ones keep working inside WSL.
- `src/prompt/machine-info.ts`: `os: 'windows'`, the Windows version, WSL installed, the distro Codify would use.
- `src/prompt/tools/command-policy.ts`, `path-guard.ts`: PowerShell read-only commands and Windows secret paths
  (`%USERPROFILE%\.ssh`, credential stores).
- `src/connect/headless.ts`: runs natively for the desktop app; `--parent-pid` works again on the host.
- Path handling throughout: `path.join` instead of `/` concatenation, `~/.codify` through `os.homedir()`, no hard
  coded `/tmp`.

## 8. Distribution and updates

- `scripts/pkg.ts`: add `win32-x64,win32-arm64` to the oclif targets. Node publishes official Windows arm64 builds,
  and node-pty 1.2.0-beta.15 ships `win32-x64` and `win32-arm64` prebuilds (checked in the package).
- Launcher: a small, signed `codify.exe` that never changes. It reads `current` (a file holding the version, replaced
  atomically) and starts `node.exe` from that version's folder with the CLI's entry script. A `.cmd` shim can't be
  rewritten while it runs: `cmd` reads a running batch file by offset.
- Install location: `%LOCALAPPDATA%\codify` (per user, no admin), the launcher's folder added to the user's PATH.
- Updater (`src/update/updater.ts`): `win32` platform and the launcher instead of the shell script and the `current`
  symlink. Pruning skips folders with locked files (a running `node.exe`, node-pty's `.node` files) and tries again on
  the next daily check (`pruneLeftovers`).
- Install script: `irm https://releases.codifycli.com/install.ps1 | iex`, the PowerShell counterpart of the current one.
- winget: a manifest published to `microsoft/winget-pkgs` when promoting to stable (a Release workflow job, like the
  Homebrew one). winget installs turn off autoupdate and say `winget upgrade codify` (`notUpdatable`).
- Signing: Azure Trusted Signing in the Release workflow on a Windows runner, for the launcher, the bundled `node.exe`
  if we rebuild it, the installer, and the desktop app. Start early: SmartScreen reputation grows with downloads.
- Release workflow: a Windows job (x64 and arm64 runners) that packs, signs and uploads next to the macOS job.

## 9. Changes per repository

### codify-schemas

- `resource-schema.json`, `template-schema.json`: `target` (string, pattern `^(windows|wsl(:[\w.-]+)?)$`).
- `project-schema.json`: `windows: { distro?: string }`.
- `ResourceDefinition` (initialize response): `supported` (or similar) for definitions returned for other OSes.
- Message for a resource asking for a reboot (or a field on the apply response).
- `PackageManager`-related types are in plugin-core, nothing here.
- The schemastore file picks up `target` through `ResourceSchema`.
- Tests for each schema change.

### codify-plugin-core

- `src/pty/seqeuntial-pty.ts`, `src/pty/background-pty.ts`: Windows implementations (section 3).
- `src/pty/running-commands.ts`, `stopPtyCommand`: stopping a command on Windows (Ctrl+C through ConPTY, then kill the
  tree).
- `src/utils/index.ts`: `PackageManager.WINGET`, `isWindows()`, winget install and uninstall, PATH reload from the
  registry.
- `src/utils/file-utils.ts`: PowerShell profiles, user PATH in the registry with the broadcast.
- `src/plugin/plugin.ts`, `src/plugin/describe.ts`: return definitions for other OSes in `initialize`.
- `src/resource/requires.ts`: already handles `windows`; nothing to change.
- Reboot request from a resource (`ctx.requestReboot()` or a return value of `create` / `modify`).
- CI: run the unit tests on `windows-latest` as well.
- `minSupportedCliVersion` for plugins built with it.

### codify (CLI)

- `src/entities/resource-config.ts`, `template-config.ts`, `project-config.ts`: parse `target` and `windows.distro`.
- `src/entities/project.ts`: target resolution (section 1), per-target `os` / `distro` filtering in place of the single
  `os.type()` check, implicit `wsl` dependency, `addRequiredResources` keeping the requirer's target, auto-adding `wsl`.
- `src/utils/dependency-graph-resolver.ts` and `dependsOn` resolution: identity by target and id, `windows:` / `wsl:`
  references.
- `src/templates/template-resource-merger.ts`, `template-expander.ts`: merge only within a target, pass `target`
  through origins.
- `src/plugins/plugin-manager.ts`: plugins per target, definitions per target, routing plan and apply by target.
- New `src/plugins/relayed-plugin-process.ts` and `src/wsl/` (distro selection, finding, installing and updating Codify
  in the distro, starting the relay, the stdio protocol and its version).
- New `src/commands/relay.ts` (hidden) and `src/commands/elevated-helper.ts` (hidden).
- `src/utils/spawn.ts`, `src/utils/sudo.ts`: route root commands to the relay or the elevated helper.
- `src/orchestrators/plan.ts`, `apply.ts`: optimistic plan for missing distros, plan again after the `wsl` resource,
  pause on reboot.
- `src/entities/plan.ts`, `src/ui/components/plan/plan.tsx`, `src/ui/reporters/*`, `src/ui/plan-pretty-printer.ts`:
  plan grouped by target; progress view grouped; `target` in JSON output.
- Retry and resume (section 6), on top of the retry work.
- The Windows items of section 7.
- `src/orchestrators/import.ts`, `refresh`, `uninstall-scan.ts`: scan the host and the distro, write `target` only when
  it differs from the default.
- `src/browse/`: resources of both targets, grouped.
- `src/ui/components/prompt/...` / `AGENT_FEATURES`: add `targets`.
- `scripts/pkg.ts`, `scripts/pretarball.sh`, `.github/workflows/release.yaml`, launcher, install script, winget job,
  signing (section 8).
- CI: unit tests on `windows-latest`.
- `CLAUDE.md`: document targets, the relay and the Windows pieces.

### default-plugin

New resources (host):

- `wsl`: WSL and distros (section 4).
- `wsl-config`: `.wslconfig` on the host. Inside the distro, `/etc/wsl.conf` is a Linux resource (`wsl-conf`).
- `winget`: packages, `destroy: { mode: 'itemsOnly' }`, completions from the winget index.
- `chocolatey`, `scoop`: the package managers and their packages.
- `windows-settings`: registry backed settings (dark mode, file extensions, taskbar, ...), like `macos-settings`.
- `windows-features`: optional features (Hyper-V, VirtualMachinePlatform, ...); may ask for a reboot.
- `windows-terminal`: its `settings.json`.

Ports to Windows (add `OS.Windows`, Windows code paths): `vscode`, `cursor`, the JetBrains IDEs, `docker` (Docker
Desktop), the browsers, `nerd-fonts`, `git`, `ssh-key` / `ssh-config`, `env-var(s)`, `path`, `file`, `remote-file`,
`symlink`, `action`. Each one gets a Windows section in its README.

Integrations between the host and WSL, later: Docker Desktop's WSL integration, Git Credential Manager as the
credential helper inside WSL, an SSH agent bridge, VS Code's WSL extension.

Also:

- `src/utils/requires.test.ts` and the build: `requires` for `windows` (ex: `winget`).
- `src/utils/download.ts`: works as is (Node's fetch); `runInstallScript` on Windows runs PowerShell scripts.
- A Windows integration test workflow on `windows-latest` for host resources, and a WSL workflow on a runner that
  supports WSL 2 (standard hosted runners don't reliably; a larger or self-hosted runner).
- Templates: Windows variants where useful (a "Windows dev machine" template: WSL, Windows Terminal, VS Code, Docker
  Desktop, git).

### codify-dashboard (and the desktop app)

- Editor: a target chip on each card, a target picker in the property panel, `target` in the JSON schema completions.
- Raise `MIN_CLI_VERSION` before the target picker ships.
- Template OS (`private.template_os`, migration `2026.12.12T00.00.00.template-os-from-registry.ts`): a template is
  listed for Windows when its resources run on Windows or Linux (Linux runs through WSL).
- `viewerOs()` and the platform filters: Windows becomes a platform instead of "show everything".
- Install CLI dialog and the about page: the Windows install command.
- Desktop app: today it runs the CLI inside WSL (`codify connect --headless` from the Linux build). It switches to the
  native Windows CLI and keeps the WSL route as a fallback for one release. Signing with Azure Trusted Signing. (The
  desktop app's repository isn't attached to this session; the details go in its own pull request.)

### codify-infrastructure

- Agent (`mastra/src/mastra/context/machine-context.ts`, agent instructions): Windows machines, `target`, WSL, which
  resources go where; only use `target` when `features` includes `targets`.
- API: `os=windows` in the template and resource lists; telemetry schema accepts `windows` and the target counts.
- Deploy secrets: Azure Trusted Signing credentials for the CLI and desktop release workflows.

### main-site

- Install instructions for Windows (PowerShell script, winget) on the CLI page and in the docs.
- A docs page on Windows: targets, WSL, the distro choice, what runs where.
- Platform filters: Windows as a platform for resources and templates.

## 10. Order of work

1. Foundation. Schemas (`target`, `windows.distro`). Plugin-core on Windows (PTYs, winget, profiles, PATH). The CLI
   building and running on Windows (section 7). Targets in the project model and the plan grouped by environment. The
   relay. Distro selection. The `wsl` and `winget` resources. Optimistic plan. Retry and resume with reboots.
   Result: a config of Linux resources applies on a fresh Windows machine.
2. Distribution. Launcher, installer, self-update, signing, install script, winget manifest, Windows release jobs.
   Desktop app on the native CLI. Dashboard minimum version, target chip and picker.
3. Host resources. `wsl-config`, `chocolatey`, `scoop`, `windows-settings`, `windows-features`, `windows-terminal`, and
   the ports (VS Code, Docker Desktop, browsers, fonts, git, ssh, env vars, path, files). Windows integration tests.
4. Integrations and the rest. Docker Desktop's WSL integration, Git Credential Manager, the SSH agent bridge. Import,
   refresh, the uninstall scan and the browser across targets. Marketplace and docs for Windows. Agent support.

## Open questions

- The syntax for references across targets in `dependsOn` (`windows:git` here). Same question for the plan's ids in
  JSON output.
- Whether a Debian based distro should get Codify from the apt repository instead of the tarball. apt keeps it updated
  with the system, but installing needs sudo and updating needs the user's (or the host's) `apt upgrade`.
- Whether `windows.distro` should allow several distros in one config (`wsl:<name>` already allows it per resource).
- WSL 1: refused for now, with a message.
- One sudo password is cached for the run. With several distros whose passwords differ, the user is asked again for
  each command in the other ones.
- Virtual resources (`node`) in a distro that doesn't exist yet are resolved by the host plugin, which looks at what is
  installed on Windows.
- How the integration tests get a WSL 2 capable Windows runner.
