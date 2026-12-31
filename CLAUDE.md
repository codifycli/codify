# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Codify is a configuration-as-code CLI tool that brings Infrastructure-as-Code principles to local development environments. It allows developers to declaratively define their development setup (packages, tools, system settings) in configuration files and apply them in a reproducible way. Think "Terraform for your local machine."

## Development Commands

### Building
```bash
npm run build              # Build TypeScript to dist/
npm run lint               # Type-check with tsc
npm run lint:eslint        # ESLint (flat config in eslint.config.js). Not enforced in CI yet: existing violations
```

### Testing
```bash
npm test                   # Run all tests with Vitest
npm test -- path/to/test   # Run specific test file
npm run posttest           # Runs lint after tests
```

### Running Locally
```bash
./bin/dev.js <command>     # Run CLI in development mode
./bin/dev.js apply         # Example: run apply command
CODIFY_BETA=1 ./bin/dev.js destroy alias   # Use the latest beta plugins instead of the latest stable
npm run start:dev:beta -- destroy alias   # Same as above
```

### Test Command (VM Testing)
The `test` command spins up a Tart VM to test Codify configs in isolation:
```bash
./bin/dev.js test --vm-os darwin   # Test on macOS VM
./bin/dev.js test --vm-os linux    # Test on Linux VM
```

## High-Level Architecture

### Core Architectural Patterns

1. **Command-Orchestrator Pattern**: Commands (`src/commands/`) are thin oclif wrappers. Orchestrators (`src/orchestrators/`) contain all business logic and workflow coordination. This separation enables reusability.

2. **Multi-Process Plugin System**: The most unique architectural decision is running plugins as separate Node.js child processes communicating via IPC:
   - **Why**: Isolation (crashes don't crash CLI), security (parent controls sudo), flexibility
   - **Plugin Process** (`src/plugins/plugin-process.ts`): Spawns plugins using `fork()`
   - **IPC Protocol** (`src/plugins/plugin-message.ts`): Type-safe message passing
   - **Security**: Plugins run isolated; parent process controls all sudo operations
   - When plugins need sudo, they send `COMMAND_REQUEST` events back to parent

3. **Event-Driven Architecture**: Central event bus (`src/events/context.ts`) using EventEmitter:
   - Tracks process/subprocess lifecycle (PLAN, APPLY, INITIALIZE_PLUGINS, etc.)
   - Enables plugin-to-CLI communication (sudo prompts, login credentials, etc.)
   - Powers progress tracking for UI

4. **Reporter Pattern**: Abstract `Reporter` interface with multiple implementations selected via `--output` flag:
   - `DefaultReporter`: Rich Ink-based TUI with React components
   - `PlainReporter`: Simple text output
   - `JsonReporter`: Machine-readable JSON
   - `DebugReporter`: Verbose logging
   - `StubReporter`: No-op for testing

5. **Resource Lifecycle State Machine**:
   ```
   Parse Config → Validate → Resolve Dependencies → Plan → Apply
   ```
   - **ResourceConfig**: Desired state from config file
   - **Plan**: Computed difference between desired and current state
   - **ResourcePlan**: Per-resource operations (CREATE, UPDATE, DELETE, NOOP)
   - **Project**: Container with dependency graph

6. **Dependency Resolution**:
   - Explicit: `dependsOn` field in config
   - Implicit: Extracted from parameter references (e.g., `${other-resource.param}`)
   - Plugin-level: Plugins declare type dependencies (soft: only order resources that are present)
   - Required: `requires` in a resource definition (ex: `homebrew`, `xcode-tools` on macOS). `Project.addRequiredResources()` adds a default config for missing required types, transitively, before missing parameters are prompted and the config is validated (so added resources are asked and validated like declared ones; `codify test` doesn't add them on the host, the VM's plan does). Added resources keep `ResourceConfig.requiredBy` and get an `AUTO-ADDED` badge plus "required by ..." in the plan, and a footer explaining it after a violet `*` (`src/ui/required-by.ts`, `requiredBy` in JSON output and in the agent's `codify_plan` result)
   - Topological sort ensures correct evaluation order (`src/utils/dependency-graph-resolver.ts`)

### Key Directory Structure

- **`/src/orchestrators/`**: Business logic layer - each file implements one CLI command's workflow
  - `plan.ts`: Parse → Validate → Resolve deps → Generate plan
  - `apply.ts`: Execute plan after user confirmation
  - `import.ts`: Import existing resources into config
  - `test.ts`: VM-based testing with live config sync via file watcher

- **`/src/plugins/`**: Plugin infrastructure
  - `plugin-manager.ts`: Registry routing operations to plugins
  - `plugin-process.ts`: Child process lifecycle and IPC
  - `plugin.ts`: High-level plugin API

- **`/src/entities/`**: Domain models with rich behavior
  - `Project`: Container with dependency resolution
  - `ResourceConfig`: Mutable config with dependency tracking
  - `Plan`: Immutable plan with sorting/filtering

- **`/src/parser/`**: Multi-format config parsing (JSON, JSONC, JSON5, YAML)
  - All parsers maintain source maps for error messages
  - Cloud parser fetches from Dashboard API via UUID

- **`/src/ui/`**: User interface layer
  - `/reporters/`: Output strategy implementations
  - `/components/`: React components for Ink TUI
  - `/store/`: `Atom` values (`useAtomValue`, `useSyncExternalStore`) shared by the reporters and the UI
  - `palette.ts`: the colors (`ACCENT`, `HEADING`, `WARNING`, `SUCCESS`, `MUTED` props instead of `dimColor`, `MUTED_BORDER` instead of `borderDimColor`, `BADGE`/`BADGE_MUTED` for badges, `BUTTON`/`BUTTON_FOCUSED` for buttons, `BOX_BORDER` for box borders) and a `chalk` to import instead of the package's. On a light background (`isLightBackground`: `CODIFY_THEME`, the Theme setting, `COLORFGBG`, else the terminal's answer to an OSC 11 query sent by the init hook before anything is drawn: `detectTerminalTheme`, `src/ui/terminal-background.ts`, for Terminal.app and others that don't set `COLORFGBG`; the colors are live bindings that `applyPalette` switches) they are darker shades (at least 5:1 on white), muted text is gray instead of faint, badges are a pale teal tint with dark teal text instead of a solid block, box borders are light gray and `chalk.white` is the terminal's text color. Terminals with 256 colors (Terminal.app) get chalk's nearest entry, which can be much paler than the hex: `palette.test.ts` checks the contrast there, and grays should be exact grays (they map to the gray ramp); on dark ones they are the terminal's own colors. Don't use `dimColor`, `color="cyan"`/`"yellow"`/`"green"` or `import chalk from 'chalk'` in UI code
  - `theme.tsx`: the one accent (`ACCENT`, terminal cyan, the logo's teal) for pointers, selection, focused rows, badges (`Badge`: the browser's active tab, the apply form's resource headers) and steps (`Step`: the diamond and gutter of the plan and confirmations). Hierarchy: bold for titles, magenta bold (`HEADING`) for section headings in lists, normal text for names, labels and values, dim only for metadata (descriptions, sources, durations); don't dim content. Key hints (`KeyHints`, every prompt's hints use it): keys in normal text, actions dim. Green, yellow and red keep their meaning (create or success, modify or warning, destroy or error); violet is for auto-added resources

- **`/src/connect/`**: Dashboard integration
  - WebSocket server for persistent connection
  - Commands run in a real pty (node-pty) shown by the dashboard's xterm.js, as `xterm-256color` with `COLORTERM=truecolor` (`src/connect/terminal.ts`), so the palette's exact colors show. The dashboard's terminal is white and answers the background query, so the light palette is used
  - OAuth flow handling
  - JWT credential management

- **`/src/generators/`**: Config file writers
  - Computes diffs for updating existing configs
  - Writes to local files or cloud (via Dashboard API)

### Important Data Flows

**Apply Command Flow:**
```
ApplyOrchestrator.run()
  → PlanOrchestrator.run()
    → PluginInitOrchestrator.run()
      → Parse configs → Project
      → PluginManager.initialize() → ResourceDefinitions
    → Project.resolveDependencies()
    → PluginManager.plan() → Plan
  → Reporter.promptConfirmation()
  → PluginManager.apply()
    → For each resource (topologically sorted):
      → Plugin.apply() [IPC to child process]
```

**Plugin Communication Flow:**
```
Parent Process              Plugin Process
    |-- initialize() -------->|
    |<-- resourceDefinitions -|
    |-- plan(resource) ------>|
    |          [Plugin needs sudo]
    |<-- COMMAND_REQUEST -----|
    |-- prompt user           |
    |-- COMMAND_GRANTED ----->|
    |<-- PlanResponse --------|
```

**Plugin protocol** (`@codifycli/schemas` 2.0, plugin-core 3.0): `ResourceDefinition` (initialize) has `requires`, `primaryParameters`, `import { disabled, supersededBy }` and `destroy { mode, itemParameters }`. `getResourceInfo` has the schema, `refreshInput { requiredParameters }` (asked before import and destroy) and `registry` (category, examples, ...; only for plugin builds). `PluginManager` attaches each type's definition to its `ResourceInfo` (`canImport`). Plugins built with an older plugin-core send the 1.x format and must not be served to this CLI (their `minSupportedCliVersion` is older, and the default plugin's is raised with 3.0).

### Key Architectural Decisions

1. **Single file Projects**: Projects only currently support one file
2. **Cloud-First**: UUIDs are valid "file paths" - enables seamless local/cloud switching
3. **Required resources instead of always installing Xcode Command Line Tools**: `xcode-tools` (and `homebrew`) are only added when a resource `requires` them. Definitions without `requires` (plugins built before plugin-core 2.1) require `xcode-tools` on macOS, like before
4. **Test VM Strategy**: Uses Tart VMs with bind mounts (not copying) + file watcher for live config editing
5. **OS Filtering**: Resources specify `os: ["Darwin", "Linux"]` for conditional inclusion. `distro` takes distro ids and the families `debian-based`, `rpm-based` and `arch-based` (Arch, Manjaro, EndeavourOS, CachyOS, Garuda); `OsUtils.distroMatches` also puts a distro in a family through its os-release `ID_LIKE`, so derivatives the schemas don't list match too (Artix, Zorin, Rocky). Resource definitions' `linuxDistros` use the same matching through `OsUtils.supportsDistro` (project validation, `init`, the uninstall scan, `codify_inspect` and the browser): nothing declared, or a distribution whose os-release can't be read, counts as supported. `plan` (so apply, install, destroy and cloud tests) leaves out resources whose type doesn't run on this OS or distribution with a plan warning (`Project.removeUnsupportedResources`, before the required resources are added), except those named on the command line; `codify validate` still fails on them
6. **Secure Mode**: the Sudo password setting on "Ask every time" forces a sudo prompt for every command (no password caching). The `--secure` flag was removed; `BaseCommand` still reads `flags.secure`, but no command declares it

### Common Implementation Patterns

1. **Plugin Resolution**: Local plugins use file paths (`.ts`/`.js`), network plugins use semver versions
2. **Source Maps**: Preserved through entire parse → validate → plan flow for accurate error messages
3. **Event Timing**: Events fire synchronously; use `ctx.once()` carefully to avoid race conditions
4. **Process Cleanup**: Plugins must be killed on exit via `registerKillListeners`
5. **Reporter Lifecycle**: Call `reporter.hide()` before synchronous output to prevent UI corruption
6. **Alternate screen**: full screen prompts (the browser, the values and variable forms, the destroy items list) are shown on the terminal's alternate screen, like less, fzf or tmux, so they leave nothing in the scrollback (`DefaultReporter.showOnAlternateScreen`: hide, then Ink's `suspendTerminal` around the `?1049h` / `?1049l` switch so its frame is erased and redrawn on the right screen; never embedded in the chat; an `exit` listener leaves it if the process dies on it). The settings page is its own Ink app with `alternateScreen: true` and prints what changed once closed. Anything a prompt shows is gone after it: what matters must be shown again on the normal screen (the plan, the settings summary)

### Testing Patterns

- **Ink Component Tests**: Must polyfill `console.Console` for test environment:
  ```typescript
  import { Console } from 'node:console';
  if (!console.Console) {
    console.Console = Console;
  }
  ```
- **Plugin Tests**: Use `StubReporter` to avoid UI initialization
- **VM Tests**: `test` command uses Tart VMs with bind mounts for integration testing

## `codify connect --headless` (the desktop app)

The desktop app runs the connect server instead of keeping its own copy: `codify connect --headless --port <port>
[--parent-pid <pid>]` with the secret in `CODIFY_CONNECT_SECRET` (never on the command line). No browser, no prompts,
no takeover of a port in use (`src/connect/headless.ts`). Once listening it prints `{"event":"ready","port":...}` on its
own line on stdout (`--port 0` picks a free port), or `{"event":"error","message":...}` and exits 1. Other stdout lines
can come before it, so read lines until one parses with an `event`. It exits when the parent process exits or closes
its stdin (inside WSL, where the Windows parent isn't visible). `--detached` keeps it running without a parent, for a service manager
(cloud test machines, which also set `CODIFY_CLOUD_MACHINE=1` so `GET /capabilities` reports `cloud: true`). The routes are the same as `codify connect`, so every
connection change lands in the desktop app with the CLI.

## Cloud test machines (`codify cloud ssh`, `src/cloud/ssh.ts`)

"Test in the cloud" on the dashboard runs a setup on a Fly.io Sprite (codify-infrastructure `cloud-tests/`,
`workers/api/src/cloud-tests`). `codify cloud ssh <test id>` logs in as its `codify` user: it makes a key in
`~/.codify/cloud-ssh` (ssh-keygen), asks `POST /v1/cloud-tests/:id/ssh-key` (login needed) for the machine's URL and a
token for its `/ssh`, and runs the user's ssh with the hidden `codify cloud ssh-proxy <url>` as ProxyCommand (the same
node and entry script; the token in `CODIFY_CLOUD_SSH_TOKEN`, never on a command line). The proxy carries the
connection over the URL's websocket (undici's WebSocket, so `HTTPS_PROXY` applies) and prints nothing on stdout.

## Runs shown by the dashboard (`src/run/`)

A page can show a run with its own UI instead of the terminal. It sends `nativeRun: 1` in the start request's body, for
the commands `GET /capabilities` lists in `nativeRuns` (`NATIVE_RUN_COMMANDS`: every command the
dashboard starts except `test`). Pages that don't send it get the terminal like before.

- **Protocol**: `src/run` of `@codifycli/schemas` (2.8+): `RunEvent`, `RunMessage`, `RunMessageSchema`. The
  session's websocket carries it in text frames, one JSON object each (`RunEvent` to the page, `RunMessage` from it).
  Binary frames are the run's terminal. Version 1 only grows. `exit` is the last event, sent by the connect server.
- **Channel**: the connect server opens a local socket per run (`RunServer`, `src/connect/run-server.ts`; a named pipe on
  Windows) and gives its path and a token to the run in its environment. The init hook takes both out of `process.env`
  before anything is started, so plugins and commands never see them. One connection, then it stops listening.
- **`DashboardReporter`** (`src/ui/reporters/dashboard-reporter.ts`): `BaseCommand.init` uses it whenever there is a
  channel, whatever `--output` says. Prompts are `request` events. The page only shows and asks: answers are checked here
  (`checkAnswer`, `VariableForm.validate`, `SudoUtils.validate`), and a bad one is `rejected` while the request stays open.
  Events go through `SecretRedactor`, and sensitive values are left out. A new prompt on `Reporter` needs a request kind in
  the protocol, or must be optional.
- **Files** (refresh, import, init): the `files` event has the file before (`previousFile`) and after, with the values the
  user is about to save, then a `confirm` about `files`. The file goes back to the page as before, in the `finish` message
  of the main websocket, unchanged when nothing was saved. The orchestrators return a `CommandOutcome` for the `end` event.
- **Terminal**: only used while a command needs one (`setRawMode`, or the page's `interact`), between two `terminal` events.
- Use the optional `Reporter` methods (`finish`, `displayError`, `setSleepPrevented`...) instead of checking for a class.
- **Tests**: `test/run/run-e2e.test.ts` runs the real `codify connect --headless` and real runs with a fake page.

## Suggestions from the plugin

Prompts for top level parameters (`MissingParametersResolver`) get suggestions from two places, merged by
`ParameterSuggestions`: the plugin (`PluginManager.suggest`, the `suggest` message of `@codifycli/schemas` 2.2: versions
installed, folders and files under a path, and what depends on the other values entered, which the parameter list
passes as `parameters`), first and never cached, then the stored completions from the API, cached for the run. Plugins
without the message just give none. `current` is left out of version lists. The connect server answers the same for the
dashboard's editor: `POST /suggest { type, parameter, query, parameters }` (`suggest-handler.ts`, capability
`suggestions`), with one plugin manager started on the first request.

## Agent Chat (`codify prompt`)

`codify` with no arguments (or `codify prompt [message]`, `--resume`) starts a chat with the Codify agent (`codify-cli-agent`, a Mastra agent in `codify-infrastructure`). Code lives in `src/prompt/`, `src/orchestrators/prompt.tsx` and `src/commands/prompt.ts`.

- **Runtime**: `@assistant-ui/react-ink` primitives + `useChatRuntime` from `@assistant-ui/ai-sdk`, posting to `${config.agentUrl}/chat/codify-cli-agent`. Only the newest message is sent; Mastra memory holds the history. Threads are tagged `metadata.namespace = 'cli'` (separate from the dashboard's lists). Every request also sends `machine` (`src/prompt/machine-info.ts`: `os` macOS/linux, `version` from `sw_vers` or os-release's `PRETTY_NAME`, `distro`, `arch`, `shell`; read once per process); the server cleans it and adds a "The user's machine" section to the agent's instructions (`mastra/src/mastra/context/machine-context.ts`), so the agent never asks which OS the user runs. It also sends `features` (`AGENT_FEATURES` in `ui/chat-app.tsx`: config features this CLI supports that older ones don't, ex: `template-exclude`); the agent only uses a feature that is listed, so add one there when the CLI learns a new config feature the agent should use.
- **Client tools** (`read_file`, `list_directory`, `search_files`, `run_command`, `codify_plan`, `codify_apply`, `scan_project` and the document tools below) are defined on the server without `execute` and run locally via the toolkit in `ui/chat-app.tsx`. `shouldSendToolResults` resubmits only when a step with client tools is complete (never for `ask_question`).
- **Safety**: `tools/command-policy.ts` is a deny-by-default allowlist of read-only commands (not `cat .e*` or `grep -r`: they can print files blocked by name); everything else needs the user's approval, and `sudo` always does. `tools/path-guard.ts` blocks secret paths (SSH keys, credentials, `.env`, ...) for every tool.
- **Documents** (`tools/document-tools.ts`, `tools/project-scan.ts`; the `documents` feature): `scan_project` describes a project folder (git remotes without credentials, tree, setup files, env files), `list_documents`, `read_document`, `save_document` and `delete_document` work on dashboard documents (login needed) or, with `path`, on codify files on the machine. Every change is approved in the CLI (`ToolHost.askApproval`, one question at a time) with the whole config or the changed lines printed above it (`ui/change-preview.tsx`). An edit needs the text the agent last read (`lastSeen`), also after the question, so it never overwrites someone else's. Deleting moves to the dashboard's trash (30 days) and starts on "No".
- **Env files as secrets**: the agent only gets the names of the variables (`tools/env-files.ts`; `path-guard.ts` blocks the files for the other tools). `save_document`'s `env_files` stores each whole file as one secret (`secrets.file.X` of the document, `secrets.user.X` for a local file), written back with a `file` resource: `env-file` drops empty and multi-line values. Its contents are never in a tool result, an error or the approval. `codify_plan` / `codify_apply` still refuse saved values, so a captured document is applied with `codify apply <id>`.
- **Plan/apply**: the command supplies an *embedded* `DefaultReporter` (`createReporter` hook in `BaseCommand`) whose UI is rendered inside the chat's Ink app. Ink renders only one `<Static>` per app, so in embedded mode the reporter's permanent output goes through `StaticOutput` → `StaticSinkContext` and the chat places it in the `codify_apply` tool card. `ApplyOrchestrator` returns an outcome instead of exiting, and `PluginManager.dispose()` must be called after each plan/apply in long-lived processes.
- **Auth**: logged-in users use their CLI token; otherwise a Supabase anonymous session (`~/.codify/anonymous-session.json`, refreshed automatically) gets a few free prompts.
- **Expired logins** (`src/prompt/relogin.ts`, `ui/login-prompt.tsx`): `AgentApi.fetch` (also the chat transport's `fetch`) answers a 401 by renewing the credentials and sending the request once more. A guest session is refreshed; a login that was replaced by `codify login` in another terminal is read again; otherwise the user is asked to log in again in the chat and `LoginOrchestrator.waitForBrowserLogin` does it (never exits the process, esc goes back). Logging in as another user starts a new thread with the whole conversation, since threads belong to one user. A token past its date (`LoginHelper.isExpired`) is asked about before the chat starts, instead of silently becoming a guest.
- **Keep the live area small** (`ui/transcript.ts`): Ink redraws the non-`<Static>` area every frame, and once it is taller than the terminal it redraws the whole screen, leaving a copy of every frame in the scrollback. Finished parts of the running message are moved into the `<Static>` transcript as soon as they are final; only the part in progress renders live, and streaming text is cut to the last lines that fit. Don't render whole messages (or the plan) in the live area.
- **Markdown**: the agent's text is rendered by `src/ui/markdown.ts` (no dependency): headings, lists, quotes, rules, fenced code (shell blocks through `shell-highlight.ts`), tables (records when too wide) and inline styles. It wraps the text itself (hanging indents) and keeps single line breaks. Unclosed markers stay plain text and an unclosed fence runs to the end, so streaming text renders too. `tailLines` measures lines without escape codes.
- **Mixed steps**: when the model calls a client tool and a server tool in the same step, Mastra ends the run without running the server tool. `shouldSendToolResults` (`ui/client-tools.ts`) only waits for the client tools' results; the skipped server call is shown as "(skipped)".
- **Ephemeral configs** are written to `~/.codify/sessions/<threadId>/NNN.codify.jsonc`, never into project files (only `save_document` with a `path` writes one, once approved).
- **Usage limits**: the server checks the allowance before each run (`AiUsageProcessor`) and sends a refusal as an `error` part (it used to be a `data-tripwire` part, which the clients ignored, so the message was lost). Prompts: 5 for life for anonymous users, 20 a week on the free plan. Diagnoses have their own allowance: 5 for life anonymous, 5 a month on the free plan, up to 10 messages each.
- **Diagnose with AI** (`src/diagnose/`): after an apply or destroy with failures, `DiagnoseOffer.run` (called by `ApplyCommand` and `DestroyOrchestrator` with `offerDiagnosis`), and when the shell check stops any command (`ShellValidationError`, `DiagnoseOffer.runForShellError` from `BaseCommand.catch`: `buildShellDiagnoseMessage` with the shell, the check, the rc files and the output; the shell output isn't redacted, so the prompt doesn't say secrets are hidden), asks `Diagnose <type> with AI?` (`Reporter.promptDiagnose`, Default reporter only, not embedded, needs a TTY, never in `CI`) with what is left (`GET /usage` of the agent, 3s timeout, only with an existing login or anonymous session) and what is sent. Yes / No / No, don't ask again (turns off the Offer AI diagnosis setting; `~/.codify/diagnose.json` is still read until it is saved; `CODIFY_DISABLE_DIAGNOSE=1` too). None left: a hint instead of the question. Yes disposes the plugins, `Reporter.release()` unmounts the command's Ink app, and `PromptOrchestrator` starts the chat with `mode: 'diagnose'` (sent in every request body: the agent's diagnose instructions and allowance) and `buildDiagnoseMessage` as the first message (each failure's plan parameters, error and `PluginError.logs`, already redacted), shown as a one line summary. The module is loaded with `import()` only when needed (it pulls in the chat). Telemetry: `diagnose_offered` (kind, command, answer, count) and `prompt_session_completed` with `diagnose: true`.
- **Tests**: `test/prompt/prompt-e2e.test.ts` runs the real CLI in a pty against a fake agent (`test/prompt/fixtures/`). `CODIFY_AGENT_URL`, `CODIFY_SUPABASE_URL` and `CODIFY_SUPABASE_PUBLISHABLE_KEY` override the endpoints.

## Build & Distribution

- **Framework**: oclif CLI framework with manifest generation
- **Module System**: ES modules with NodeNext resolution
- **Packaging**: `oclif pack tarballs` for multi-platform binaries (`scripts/pkg.ts`: darwin and linux by default, `PKG_TARGETS=win32-x64,win32-arm64` for Windows, which needs 7z and the launcher; each Windows target is packed on its own so `scripts/pretarball.sh` keeps only its node-pty prebuilds and copies its launcher in as `bin\codify.exe`)
- **Bundling**: `esbuild.ts` bundles every dependency into `dist/` (split chunks, one entry per command, hook and the help class). Only `RUNTIME_DEPENDENCIES` (`scripts/bundle-config.ts`: `@oclif/*`, found by oclif on disk, and `node-pty`, a native addon that plugins load through `NODE_PATH`) stay in `node_modules`; `pkg.ts` rewrites `.build/package.json` to those. oclif installs them again in its packing workspace (`.build/tmp/codify`), so changes to `node_modules` (removing node-pty's Windows files, codesigning) go in `scripts/pretarball.sh`. `bin/run.js` enables Node's compile cache before importing the CLI. To run the e2e suite against a bundle: `CODIFY_E2E_CLI=.build/bin/run.js npm test -- test/prompt`.
- **Updates**: Self-updating via S3. `src/update/` + `src/commands/update.ts` + `src/hooks/init.ts` are a port of `@oclif/plugin-update` (MIT). The init hook also routes `fetch` through `HTTP(S)_PROXY` (`src/utils/proxy.ts`, undici's `EnvHttpProxyAgent`).
- **Pruning**: after each update `Updater.prune` removes every other version directory of the client root (each ~200 MB), keeping the installed version, the one current before (to go back to, and it may still be running) and the one the process runs from; `.partial.*` downloads older than an hour go too. The daily background `codify update --check` also runs `Updater.pruneLeftovers` (keeps the bin's version, the running one and the newest other one) and `PluginCache.prune`, so versions left by updaters from before pruning are freed without waiting for the next update. Then `PluginCache.prune` (`src/plugins/plugin-cache.ts`), also run after a plugin download, removes old versions in `~/.codify/plugins/<name>/<version>`: keeps the 2 newest, the latest release and versions used (`markUsed`, directory mtime) in the last 7 days.
- **Update notice**: the init hook starts `codify update --check` (hidden flag) in the background at most once a day; it stores the latest version of the user's channel in `<cacheDir>/version-check.json`. When that version is newer than the running one and the one autoupdate installed, the notice ("Update available: x → y. Run `codify update`") is printed on exit, at most once a day, also with autoupdate disabled (`src/update/update-notice.ts`). Only for installed CLIs (`CODIFY_BINPATH`), on a TTY, outside `CI`, without `--output json`; `CODIFY_DISABLE_UPDATE_NOTIFIER=1` turns it off. Output that must come after everything else uses `onFinalExit` (`src/utils/on-final-exit.ts`): commands end with `process.exit()` (no oclif `postrun`), and a plain `exit` listener is erased by Ink's final render (signal-exit runs Ink's unmount after the `exit` listeners).
- **Homebrew**: `brew install codifycli/tap/codify` installs the stable tarballs from releases.codifycli.com. `scripts/homebrew-formula.ts` writes the formula (sha256 from the release's buildmanifests) and the Release workflow's `homebrew` job pushes it to `codifycli/homebrew-tap` when promoting to stable (`HOMEBREW_TAP_TOKEN` deploy secret). The formula's wrapper sets `CODIFY_DISABLE_AUTOUPDATE`, `CODIFY_REDIRECTED`, `CODIFY_UPDATE_INSTRUCTIONS` (`notUpdatable` in `src/update/updater.ts`: `codify update` prints it and does nothing, even with a bin path) and `CODIFY_UPDATE_COMMAND` (the update notice says `brew upgrade codify`).
- **apt**: releases.codifycli.com/apt is a signed apt repository (`deb [signed-by=/etc/apt/keyrings/codify.gpg] https://releases.codifycli.com/apt stable main`). `scripts/apt-repo.ts` builds the `.deb`s (amd64, arm64) from the stable Linux tarballs and the index (Acquire-By-Hash, so a cached index never mismatches its Release), and the Release workflow's `apt` job signs it with its own key (`APT_GPG_*` deploy secrets, not the AppImage key: users install what it signs as root) and uploads it under `apt/` of the releases bucket when promoting to stable. The package's `/usr/bin/codify` wrapper sets the same update variables as the Homebrew formula.
- **Old plugins**: plugins built before the switch to node-pty `require('@homebridge/node-pty-prebuilt-multiarch')`; `shims/` re-exports node-pty under that name and is on the plugins' `NODE_PATH`.
- **Code Signing**: macOS notarization via `scripts/notarize.sh`; on Windows the launcher is signed with Azure Trusted Signing (`AZURE_*` deploy secrets) in the Release workflow
- **Windows**: `windows/launcher/` is `codify.exe`, a small Go program (`build.sh` cross-compiles x64 and arm64, `go test ./...`; README explains why a `.cmd` shim can't work: cmd reads a running batch file by offset). It runs `<client root>\<version>\bin\node.exe run.js` for the version named in the `current` file and sets `CODIFY_BINPATH`, `CODIFY_REDIRECTED`, `CODIFY_OCLIF_CLIENT_HOME` and the lines of an optional `launcher.env`. The updater (`Updater.createWindowsBin`) writes `current` atomically instead of the symlink and shell script, and `removeVersion` renames a version before deleting it, so one in use (EBUSY/EPERM) is left whole for the next daily `pruneLeftovers`. `scripts/install.ps1` (`irm https://releases.codifycli.com/install.ps1 | iex`, uploaded by the Release workflow when it promotes Windows) installs per user into `%LOCALAPPDATA%\codify\client` from the channel's buildmanifest (SHA-256 checked) and adds `bin` to the user's PATH. The Release workflow's `windows` input (off by default) builds and signs the launcher on a Windows runner, packs, uploads and promotes the Windows tarballs, and when promoting to stable uploads the winget zips (`scripts/winget-package.sh`: a `launcher.env` that turns off the self-update and says `winget upgrade`) and submits them to microsoft/winget-pkgs with wingetcreate (`WINGET_GITHUB_TOKEN`). The Node.js CI workflow runs the unit tests on `windows-latest` and starts the CLI through the launcher (`windows/launcher/smoke-test.ps1`). Commands run in Windows PowerShell 5.1 (`POWERSHELL_ARGS` in `src/utils/shell.ts`); root commands go to `spawnElevated` (`src/utils/windows-elevation.ts`, the elevated helper, see "WSL relay and elevation")
- **Releases**: the Release workflow (`.github/workflows/release.yaml`, manual, macOS runner) runs `npm run pkg`, `notarize` and `upload` with credentials from the deploy secrets (`codify-infrastructure/scripts/deploy-secrets`), then `oclif promote` to the chosen channel (`channels/<beta|stable>`, read by `codify update` and the install scripts). A version input overrides `package.json`'s; stable releases from main also tag the commit `v<version>` and draft a GitHub release with the installers and tarballs attached (`github_release`: draft, tag or none; a separate job with `contents: write`, after the release succeeds; the draft is published by hand). Promoting also publishes to npm (`npm` input, on by default): stable under the dist-tag `latest`, beta under `beta`, through npm trusted publishing (workflow `release.yaml`, environment `npm`); a version already on npm only has its dist-tag moved, which needs the optional `NPM_TOKEN` deploy secret. A `/release <version> [none|beta|stable]` comment on a pull request runs it on the pull request's branch (`release-comment.yaml`: write access and same-repo branches only; it runs from the default branch, so changes to it take effect once merged)

### Dependencies

Keep dependencies few: they add risk and size. Prefer Node built-ins and the small helpers already in the repo over new packages: `src/utils/` (`semver`, `uuid`, `open`, `kill-port`, `debug`, `detect-indent`, `json`), `src/connect/http-app.ts` (instead of express/cors), `src/ui/components/widgets/SelectInput.tsx`, the `Atom` store in `src/ui/store`, `util.stripVTControlCharacters` (instead of strip-ansi), `crypto.randomUUID()`.

## Common Gotchas

1. **Import Paths**: Use `.js` extensions in imports even though files are `.ts` (ES module resolution)
2. **Schema Validation**: Config changes require updating schemas in `@codifycli/schemas` package
3. **Plugin IPC**: Plugins cannot directly read stdin (security isolation)
4. **Sudo Caching**: Password cached in memory during session unless the Sudo password setting is "Ask every time"
5. **File Watcher**: Use `persistent: false` option to prevent hanging processes
6. **Linting**: ESLint (`eslint.config.js`, flat config based on `eslint-config-oclif` v7) enforces single quotes, specific import ordering, and strict type safety. Formatting rules live under `@stylistic/` (ex: `@stylistic/quotes`)
7. **Reporter display methods are async**: All `Reporter` interface display methods (`displayPlan`, `displayImportResult`, `displayFileModifications`, `displayMessage`, `displayPluginError`) return `Promise<void>`. Always `await` them at call sites — `DefaultReporter.updateRenderState()` has a 50ms sleep, so unawaited calls cause `process.exit(1)` to fire before the UI renders.
8. **Mock reporter async assertions**: Assertions inside `MockReporter` config callbacks (e.g. `displayFileModifications`) will silently pass if the call isn't awaited. Making display methods async surfaced latent bugs where expected file paths were wrong.
9. **Sudo prompt vs. progress view**: plugins continue as soon as a command request is answered, so the CLI takes the terminal back (`disableRawMode`) before it answers, and `DefaultReporter.displayProgress()` shows a sudo prompt still waiting for its password (`pendingSudoPrompt`) instead of the progress view. Otherwise a redraw that comes in later hides the prompt and the apply waits forever.

## Tab completion (`src/completion/`, `codify completion`)

zsh, bash, fish and PowerShell complete commands, flags, and resource types and template names after `install`, `uninstall` and
`run`. Pressing Tab must stay instant, so the scripts only read local files: never run `codify` or the network there.

- `scripts.ts`: `completionModel()` turns oclif's commands (visible ones and their aliases) into a small model, and
  `zshScript` / `bashScript` / `fishScript` generate the scripts from it. The first line names the CLI version.
- `lists.ts`: the resource types (for this OS) and listed templates (`v1/templates`, limit 100) cached in
  `~/.cache/codify/completions/{resources,templates}.txt`, one `name<TAB>description` per line (first sentence, at most
  60 characters), plus `meta.json`. Written atomically.
- `setup.ts`: where each shell loads a script from (zsh `~/.codify/completions/_codify`, bash
  `~/.local/share/bash-completion/completions/codify`, fish `~/.config/fish/completions/codify.fish`, PowerShell
  `~/.codify/completions/codify.ps1`, a `Register-ArgumentCompleter -Native` script dot-sourced from the Windows PowerShell
  and, when installed, PowerShell 7 profiles; not written when the execution policy doesn't run scripts). zsh gets a
  marked block in `~/.zshrc` (`fpath` + `compdef`, or `compinit` when no completion system runs yet); bash only when
  bash-completion isn't installed; fish never. `currentShellName()` is the shell codify runs from (parent processes),
  falling back to `$SHELL` for shells Codify can't complete in.
- The init hook (`keepCompletionCurrent`) rewrites scripts written by another version and refreshes lists older than a
  day in a detached `completion --refresh --quiet` (same node and entry script, so it works from source too).
- `codify settings` shows a Tab completion section (Install/Reinstall, Refresh, Uninstall buttons; ⏎ runs the
  focused one) through `CompletionControls` (`completion-section.tsx`).
- The installer asks at the end: `codify completion --install --ask </dev/tty` (login shell, `[Y/n]`, Enter is yes);
  without a terminal it only prints how to turn it on.
- `@oclif/plugin-autocomplete` was removed: this replaces it.

## Clock check (`src/utils/clock-check.ts`)

`ApplyOrchestrator.run` and `DestroyOrchestrator.run` call `checkClock()` first (once per process): it compares this
machine's clock with the `Date` header of a `HEAD` request to `config.apiUrl`. More than 5 minutes off makes apt reject
package lists ("not valid yet") and can break HTTPS, so the user is told. On Linux in an interactive terminal it offers to
make the running time service set the clock now: chrony (Ubuntu 25.10+, Fedora) `chronyc burst 4/4` + `chronyc makestep`,
systemd-timesyncd a restart, none `timedatectl set-ntp true` first. `set-ntp` alone isn't enough: chrony only jumps the
clock in its first updates after it starts (`makestep 1 3`) and otherwise slews at most 1/12 faster, days for a VM resumed
10 hours behind. It shows progress, waits up to 30 seconds, and if the clock is still off (NTP blocked) offers to set it
from the server's time (`date -u -s @<time>`). With `-y`, on macOS, on Windows (`clockFix`: the Date & time settings or `w32tm /resync` as administrator, which Codify can't run yet) or with the JSON reporter it only warns. It never changes anything without asking, and an unreachable server skips it. Tests that
run the orchestrators mock it (it calls the network).

## Virtual resources (`src/common/virtual-resource-resolver.ts`)

A virtual resource (`ResourceDefinition.virtual`, plugin-core `VirtualResource`, ex: `node`) states a need (Node 22 or
newer) instead of an installer. It is never planned: `PlanOrchestrator` calls `VirtualResourceResolver.resolve` right
after `MissingParametersResolver`, which sends each one a `resolve` request (`@codifycli/schemas` 2.5) with the
project's resources of its `providers` types. The plugin answers what is already `satisfied` (nothing to do), the
`resources` to plan instead (ex: fnm with Node 22 added) and `notes` (plan warnings).

- A returned resource that matches a resource of the project (`TemplateResourceMerger.findMatch`, or the name it
  returns) is merged into it (`mergeInto`, the project's values win, conflicts become warnings). Otherwise it is added
  where the virtual resource was, with its `dependsOn`, `os`, `distro`, origins and `requiredBy`, and named after it if
  its id is taken (`mise-tool.node`).
- The virtual resource leaves the project; `Project.virtualResolutions` keeps what it resolved to. `dependsOn: ["node"]`
  and `requires: ['node']` (pnpm) point to those resources (`getMatchingResourceIds`, `resolveResourceDependencies`),
  to nothing when it was satisfied, and `addRequiredResources` doesn't add it again.
- Required resources are added after each round, so only the chosen installer's prerequisites come in (fnm's homebrew),
  and a virtual resource another one requires is resolved in the next round.
- Plan output: `ResourceConfig.resolvedFor` is shown as `↳ for node: fnm is installed` (`ui/required-by.ts`), satisfied
  ones under "Already installed". `-o json` adds `resolvedFor` to the resources, `codify_plan` adds `resolvedFor` and
  `alreadyInstalled`.
- Destroy (`DestroyOrchestrator`) resolves with `intent: 'destroy'`: the plugin answers the resources holding what it
  matches (Node 22 in nvm and in mise) and `choices` (every version installed in every provider, schemas 2.6) and
  `unmanaged` (a Node on PATH no provider has). `chooseVirtualDestroy` (`src/orchestrators/virtual-destroy-choices.ts`)
  lists the choices with `promptDestroyItems` (what the config matches selected, unmanaged ones as notes); `-y` and
  reporters that can't ask take what the config matches and fail when that is nothing. Resources added that way only
  lose those items (`toItemRemovals`, an item removal with `destroy.itemParameters` emptied); the installers are never
  removed.
- `codify refresh` and `codify import node` report what is on the machine (plugin-core's `VirtualResource.current`: for
  node the version on PATH, `20` becomes `24`). Automatic imports (init, import all, `codify_inspect`) and the uninstall
  scan skip virtual types (`removeSupersededTypes`): their providers already import that state.

## Targets (Windows)

`target` (`windows`, `wsl`, `wsl:<distro>`) on resource and template declarations says where a resource is applied
when the CLI runs on Windows (`docs/windows-support.md`, sections 1 and 5); `windows.distro` on the project block is
kept in `ProjectConfig.windows` for the distro selection. Like `os` it is a core property: never in `core()` (never sent
to plugins), kept by import/refresh write-back (`CORE_PROPERTY_KEYS`) and carried by templates through
`TemplateRef.target` in `origins`. The CLI doesn't run on Windows yet: `Host` (`src/targets/host.ts`) is the
injectable host (`Host.simulate(ResourceOs.WINDOWS)` in tests).

- **Resolution** (`src/targets/target-resolver.ts`, pure): `Project.resolveTargets(definitions)` runs in
  `PluginInitOrchestrator` before the os/distro filters. On Windows: the resource's `target`, else the innermost
  template target of its first origin, else `windows` for definitions whose `operatingSystems` is Windows only, else
  `wsl` (the default distro, unresolved: a later step names it `wsl:<distro>`). Required resources take the target of
  what requires them. Off Windows nothing gets a target: `windows` resources (and template origins, notices) are left
  out like an `os` mismatch, `wsl` means this machine on Linux and is left out on macOS, qualified `dependsOn` entries
  are unqualified or dropped.
- **Identity**: `ResourceConfig.declaredTarget` (as written) and `target` (resolved). `ResourceConfig.key` /
  `ResourcePlan.key` are the id prefixed with the target (`windows:git`, `wsl:Ubuntu:git`), so the same type can be
  declared once per target; off Windows the key is the id. The dependency graph, `evaluationOrder`, plan requests,
  `Plan.getResourcePlan`, apply result entries, notices and `VirtualResolution.resourceIds` use keys. Duplicates are
  named within a target. `dependsOn` takes `windows:<ref>`, `wsl:<ref>` (any WSL target) and `wsl:<distro>:<ref>`; a
  plain reference prefers the same target, then any. Plugin `dependencies` and `requires` only order resources of the
  same target. Every WSL resource depends on the `wsl` resources of the project. `TemplateResourceMerger` and the
  virtual resource resolver only merge within a target.
- **Required resources** on Windows use `ResourceDefinition.requiresByOs[linux|windows]` (`@codifycli/schemas` 2.7,
  falls back to `requires`). When a resource goes to WSL and no `wsl` resource is declared, one is added on `windows`
  (`requiredBy` those resources, AUTO-ADDED), only when a plugin defines the `wsl` type.
- **Filters per target** (Windows): `os` filters see `linux` for WSL resources and `windows` for Windows ones (notices:
  their template's target, else both); `validateOsAndDistro` checks a definition's `operatingSystems` against the
  target. Distro filters and `linuxDistros` for WSL resources use `Host.osReleaseOf(target)`: the os-release the WSL
  session read when it picked the distro (`Host.provideWslOsRelease`), none for a distro the apply creates (skipped).
- **Plugins per target**: `PluginManager.pluginFor(type, target)` routes validate, match, plan and apply. No target or
  `windows` (on Windows) uses the local plugins; other targets go through `TargetPlugins` (`src/plugins/target-plugins.ts`,
  `setTargetPluginsFactory`), which the WSL relay implements. Without a factory a WSL resource throws
  `TargetNotAvailableError`. Import, suggest, findInstances, resolve and getResourceInfo take the target too (without
  one they go to the local plugins, which describe every type: schemas are read locally).
- **Output**: `ResourcePlan.target` (set by the PluginManager). With more than one target (`Plan.hasMultipleTargets`)
  the plan screen, the plain plan and the progress view group resources by environment (`Plan.groupByTarget`,
  `src/ui/target-groups.ts`: Windows, then "WSL" / "Ubuntu (WSL)", each with its counts; the title counts everything).
  Single target plans look like before. `-o json`, apply results and `codify_plan` / `codify_apply` include `target`.
  `targets` is in `AGENT_FEATURES`.

## WSL relay and elevation (Windows hosts)

`docs/windows-support.md`, sections 2, 4 and 6. Nothing here runs off Windows except `codify relay` itself (Linux code).

- **Distro** (`src/wsl/distro-selection.ts`, `wsl-exe.ts`): `WslSession.prepare` (`src/wsl/wsl-session.ts`, called by
  `PluginInitOrchestrator` right after `resolveTargets`, only with WSL resources) picks `windows.distro` (or the
  `distribution` of a declared `wsl` resource), else the default distro of `wsl --list --verbose`, else the first that
  passes, else a new `Ubuntu`. The check (`wsl -d X -e sh -c 'cat /etc/os-release; command -v bash'`): WSL 2, bash, a
  Debian, Red Hat or Arch based os-release (`OsUtils.distroMatches`). WSL 1 is refused. wsl.exe output is decoded from
  UTF-16LE or UTF-8 (`decodeWslOutput`, `WSL_UTF8=1`). `Project.useWslDistro` turns `wsl` into `wsl:<distro>`; the
  reason it isn't the default is a plan warning (`project.wslDistro.reason`). The `wsl` resource is only auto-added when
  the picked distro doesn't exist, with `distribution` set. `WslExe.use` fakes wsl.exe in tests.
- **Codify in the distro** (`src/wsl/codify-in-distro.ts`, `ensureCodifyInDistro`): `sh -lc` finds `codify` (ours,
  `~/.local/bin/codify`, first) and its version. Missing: the host downloads the Linux tarball of its channel
  (`channels/<channel>/codify-linux-<arch>-buildmanifest`, sha256 checked) into the user's home through
  `\\wsl.localhost\<distro>\` (`\\wsl$\` fallback) and unpacks it in the distro into `~/.local/lib/codify` (per user, no
  sudo; the install script uses /usr/local), links `~/.local/bin/codify` and adds a PATH line to `~/.bashrc` (and an
  existing `~/.zshrc`). Older than the host: `codify update` inside; apt and Homebrew installs are updated after asking
  (`wsl -u root`, so no sudo password). Still older after that (a beta host, a stable distro): the host's
  channel (`codify update <channel>`, or our own install next to apt's or Homebrew's). A step of the progress view ("Setting up Codify in Ubuntu").
- **Relay** (`codify relay`, hidden, `src/commands/relay.ts` + `src/wsl/relay-server.ts`): started once per distro per
  run (`wsl.exe -d <distro> --cd ~ -e <codify> relay`, `startRelayProcess`). Protocol (`src/wsl/relay-protocol.ts`,
  `RELAY_PROTOCOL_VERSION`, newline delimited JSON): host → relay `start`, `send`, `run`, `input`, `stop`,
  `validateSudo`, `shutdown`; relay → host `ready { protocol, version, os, arch, distro, osRelease, passwordlessSudo }`,
  `started`, `message`, `stdout`/`stderr`, `exit`, `runOutput`, `runExit`, `sudoValid`, `error`. A change stays backward
  compatible or bumps the version (the host refuses another version). The relay forks plugins with `forkPlugin` (shared
  with `PluginProcess`), runs `run` with `spawnSafe` and a `CommandTerminal` (output and keystrokes over the relay
  instead of its own stdio), and exits when stdin closes; `console.log` goes to stderr there and the init hook does
  nothing for it.
- **Host side** (`src/wsl/relay-client.ts`, `wsl-target-plugins.ts`): `WslTargetPlugins` (the `TargetPlugins` of a
  distro) creates `Plugin`s whose process is a `RelayPluginChannel` (`PluginChannel`: what `PluginProcess` and
  `sendIpcMessageForResult` need from a child process) attached with `PluginProcess.attach` and a label
  (`default (Ubuntu)`, used in events and prompts). Their COMMAND_REQUESTs carry a `CommandRunner`
  (`relayCommandRunner`): `BaseCommand` asks the sudo password on the host as usual (checked in the distro through
  `SudoUtils.useRemoteValidator`) and the relay runs the command, previewed, typed into and stopped like a local one.
  Plugins declared as files are passed as `/mnt/<drive>/...`.
- **Optimistic plan** (`src/wsl/optimistic-plugins.ts`): for a distro that doesn't exist, `OptimisticPlugin` plans
  every resource as a create, validates parameters against the host plugin's schema (non-strict Ajv) and imports
  nothing; the plan shows it as "Ubuntu (new)" (`markNewDistro`). `PluginManager.onResourceApplied`: after the `wsl`
  resource creating it, the session resets the target (`resetTarget`), the relay starts and the distro's remaining
  resources are planned again; all creates replace the plan silently, otherwise the differences are shown and asked
  (`-y` continues, declining skips them). Virtual resources there are resolved by the host plugin (known gap).
- **Elevation** (`src/utils/windows-elevation.ts`, `elevation-protocol.ts`, `codify elevated-helper`): the first root
  command of a run starts the helper with `Start-Process -Verb RunAs -WindowStyle Hidden` (one UAC prompt), the same node
  and entry script with `--pipe \\.\pipe\codify-<random> --secret <random>`. The CLI listens on the pipe, accepts only
  the first connection whose `hello` has the secret, then stops listening. Commands (`run`, `input`, `stop`) run in
  PowerShell 5.1 in the helper with output streamed back (`output`, `exit`). The helper exits when the pipe closes
  (kill listeners close it). Sudo password "Ask every time": one helper (and UAC prompt) per command. The protocol is
  tested on Linux over a Unix socket.
- **Reboots**: `reboot_request { resourceType, reason }` from a plugin (`REBOOT_REQUEST_MESSAGE_CMD`, plugin-core 3.9,
  schemas 2.7; `ctx.rebootRequested`) stops `PluginManager.apply` after that resource: the rest are skipped and listed in
  `ApplyResult.reboot`, shown as an apply note. On Windows, after asking (never with `-y`), `RebootResume.schedule`
  adds `HKCU\...\RunOnce\CodifyResume` (`src/utils/reboot-resume.ts`: PowerShell in the same directory with the same
  arguments, encoded); every apply on Windows removes it first. The next run plans everything again (the `wsl` resource
  too, its distro doesn't exist yet). The RunOnce entry runs `codify resume` (see Retry and resume).
- Kill listeners: relays (stdin closed, then wsl.exe killed) and the helper (pipe closed) end with the CLI.

## Retry and resume (`codify retry`, alias `resume`)

Every apply, install, browse, uninstall and destroy saves its run in `~/.codify/last-run.json` (`src/runs/last-run.ts`,
`RunRecorder`, passed as `recorder` to `ApplyOrchestrator` / `DestroyOrchestrator`; the chat passes none): the
arguments without a sudo password (`withoutSecrets`), the folder, `CODIFY_BETA` / `CODIFY_API_URL` (`CARRIED_ENV`), and
what failed, was skipped or wasn't applied because a resource asked for a restart. It's written as `running` right
before the apply (a run cut short can be resumed) and again when it ends; declined and no-change runs don't replace it.
`codify retry` (`src/commands/retry.ts`) prints what it runs again and spawns the same node and entry script with those
arguments in that folder, plus the flags given after `retry`. Everything is planned again, so applied resources are
no-ops. Not saved under Vitest unless a test calls `LastRunStore.useFile`. When the browser picked what to apply
(`codify browse`, `install` without a target or with one it couldn't find, `apply` without a codify file),
`CodifyResolver.browse` records the pick as its command (`commandOfSource`: `install <templates and types>` or
`apply <setup id>`, `pickedCommand`) and the run is saved as that, with the original flags (`flagsOf`, without the
browse-only ones), so a retry applies it again instead of opening the browser.

Runs from the dashboard: `commandEnv` sets `CODIFY_DASHBOARD_RUN` (`DASHBOARD_RUN_ENV`), since their codify file is a
temporary one that is removed when they end. `RunRecorder` then keeps a copy (`~/.codify/last-run.codify.jsonc`, mode 600,
removed once another run is saved) and saves the document's id, which `retry` passes on in a values file so that
`secrets.file.*` resolve. Values sent by the dashboard and secrets approved there aren't saved: the retry asks again.
`retry` doesn't parse its arguments: oclif refuses flags a command doesn't declare, even with `strict = false`. Its flags
are for that retry only (`CODIFY_RETRY_FLAGS` counts them, `RunRecorder` drops them): a saved `-y` would skip the next approval.

## Template Resource Architecture

`{ "type": "template", "source": "nvm" | "@profile/name" | "<dashboard document uuid>" | "./api" }` is a core config block (like `project`). It lives in the CLI, is never sent to a plugin, and is replaced by the resources of the template.

**Flow** (only for `plan`, `apply` and `destroy`: `PluginInitOrchestrator` with `expandTemplates: true`):
```
Parse → TemplateExpander.expand() → PluginManager.initialize() → os/distro filters
      → TemplateResourceMerger.merge() → validate → resolve dependencies
      → TemplateCommandApproval.ensureApproved() → plan → apply
```

- **`src/entities/template-config.ts`**: `TemplateConfig` (`ConfigType.TEMPLATE`), validated against `TemplateSchema` from `@codifycli/schemas`. `Project.templateConfigs` holds the declarations and `Project.declarations` keeps the declaration order.
- **`src/templates/template-loader.ts`**: `ApiTemplateLoader` loads registry templates (`DashboardApiClient.getTemplate`, no login) or dashboard documents (uuid, login required). A bare name means `@codify/<name>` (the API only resolves the official scope; other publishers need `@publisher/name`). `version` pins a published version (`GET /v1/templates/:name?version=X.Y.Z`); targets can pin with `@scope/name@1.2.0` (`src/templates/template-ref.ts`). Dashboard documents have no versions.
- **`src/templates/template-expander.ts`**: expands templates recursively, in place. Templates can't declare plugins. Each resource records `origins` (the template chains it was included through). Cycles are skipped; a template included twice is added once and gains an extra origin.
- **Local files** (`src/templates/local-template.ts`): a source starting with `./`, `../`, `~/` or `/` is a codify file of this machine, or a folder holding one (`./api` means `./api/codify.jsonc`; more than one codify file in it is an error). Use case: a main file that clones repositories and includes the codify file each repository keeps. Relative paths start at the folder of the including file (the project file, or the cwd for dashboard documents and inline configs). Only the config that is run and other local files can include them (`IncludeBase`): a registry template or dashboard document included as a template that names a local path throws. No `version`. The label (variable scope) is the folder name (`./api/codify.jsonc` -> `api`), the sourceKey `file:<absolute path>`, remembered answers are keyed by the file. The project file is on the expansion stack, so a local file that includes it back adds nothing. Like other templates, import and refresh leave the block alone: nothing is ever written into the included file.
- **Rounds** (`ApplyOrchestrator.run`): a local file that doesn't exist yet (ex: in a repository the same apply clones) is skipped and listed in `Project.deferredTemplates`; the plan warns about it (`PlanOrchestrator.deferredTemplateWarnings`). After an apply without errors (and without a reboot request), the files that exist now are planned again with the whole config (`source` reuses the resolved source, the variables and missing parameters asked in the round are passed as presets so nothing is asked twice) and confirmed again. Includes still missing after a round get a message. At most 5 rounds. `codify plan` and `destroy` only skip them.
- **Template constraints**: `dependsOn` on a template declaration is stored in `ResourceConfig.inheritedDependsOn` (never written to files or sent to plugins). `os`/`distro` on a template are applied through `origins` in the Project filters. `dependsOn: ["template.<name>"]` / `"template"` / `"<name>"` resolve to the resources of that template.
- **`src/templates/template-exclusions.ts`**: `exclude` on a template declaration (`["ssh-config", "ssh-add.macos", "notice.ready"]`: a type, `type.name` or `notice.<name>`) leaves those blocks of the template out, also in the templates it includes. It runs on a file's declarations before its variables are asked (`applyExclusions`), so variables only they used aren't asked (`VariableScope.excludedVariables`: values passed to those are ignored). After the expansion, a remaining resource whose `dependsOn` points at an excluded one throws a `TemplateError` listing the dependents to exclude too (transitively), unless another resource satisfies it (the user declared their own); excluded ids then go through `removedResourceIds` like `when`. An entry that matches nothing throws, unless part of the template wasn't expanded (a `when` or a cycle). Exclusions are part of the instance key, so the same template with other exclusions is expanded again.
- **`src/templates/template-resource-merger.ts`**: after plugin init, template resources that the owning plugin `match`es with an earlier resource are merged into it (project resources win, then earlier templates). Arrays are combined, objects merged, scalar conflicts keep the winner and become `Plan.warnings`. Unmatched unnamed duplicates get numeric names in declaration order.
- **Ordering**: `DependencyGraphResolver` is a stable Kahn sort (declaration order unless a dependency requires a move), so template resources stay at the template's position.
- **`src/templates/template-command-approval.ts`**: resources only declared in templates that can run code must be approved before planning: `action` (runs a command; its `condition` runs during the plan) and, via `approvalReason()`, resources that make code run later or take over files: `aur` (builds unreviewed community packages), `alias(es)`, `github-cli-alias`, `ssh-config`, `file`, `remote-file`, `symlink(s)`, `path`, and `env-var(s)` that set variables like `PATH`, `LD_PRELOAD`, `DYLD_*` or `NODE_OPTIONS`. The prompt shows the reason for each. Approvals are stored in `~/.codify/approved-template-commands.json` keyed by a hash of the template sources and the full config. Declining throws `TemplateCommandsDeclinedError` (whole run stops). `-y` does not approve them; `--auto-approve-all` / `-yy` does. `Reporter.promptTemplateCommandApproval` must never auto approve (Json reporter throws, Stub declines).
- **Approval prompt** (`src/ui/template-command-formatter.ts`, also the secrets approval): a step like the plan (`RenderStatus.PROMPT_APPROVAL`, an `ApprovalMessage` of title, lines and question): each resource bold with its templates dim, why it needs approval (yellow, red for sudo), then `Label  value` lines (an action's `condition` is "Skip if", `action` "Runs"). Commands go through `src/ui/shell-highlight.ts`: a tokenizer (joining the tokens always gives back the command, tested) colored like VS Code's Dark+ or, for light terminals (`COLORFGBG`, or `CODIFY_THEME=light|dark`), Light+; a command too wide is split before `&&`, `||`, `|` and after `;` (indent 2), then before arguments (indent 4). Only colors and line breaks are added.
- `codify install <template>` is a project with a single template declaration (the resolver's fetched template is seeded into the loader, keyed by `sourceKey`).
- **Apply results** (`src/templates/template-usage.ts`): the loader records the registry templates of a run and `ApplyOrchestrator` reports `apply_started` and `apply_succeeded` / `apply_failed` per template (`POST /v1/registry/templates/:id/events` of the Codify API, the user's token when logged in; CLIs before it call Supabase's `record_template_event`, which the registry sync copies to D1). Only the template id, version and result are sent; `DO_NOT_TRACK=1` or `CODIFY_DISABLE_TEMPLATE_STATS=1` turn it off, and tests never send. They feed the Marketplace ranking, success rates and verified reviews.
- `import`/`refresh`/`edit` do not expand templates: template blocks are left untouched in files.
- **`codify uninstall <template> [<type>...]`**: `DestroyOrchestrator.isTemplateName` picks the arguments that are templates (`@profile/name`, or a bare name that isn't a resource type, wildcard or `type.name`) through `InitializeArgs.templateTargets`, called with the resource types once the file's plugins are initialized. The project is then made of those templates only (the file still declares the plugins), expanded with the same (remembered) variable values, and every resource of the templates is planned for destroy, plus the resource types also passed. Naive: nothing tracks what an apply installed.

## Destroy

- **Order**: `Project.toDestroyProject()` moves the configs to `stateConfigs` (`isDestroyProject`). Dependencies are resolved on them (`Project.dependencyConfigs`) and the evaluation order is reversed: a resource is destroyed before the resources it depends on (uv before homebrew before xcode-tools). When a destroy fails, `Plan.computeTransitiveDependents` skips the resources it depends on (they are still needed) instead of the ones that depend on it.
- **Never removed**: resources whose definition has `destroy.mode: 'never'` (curl, git-repository) are left out of a destroy by `keepNeverDestroyed` (`src/orchestrators/destroy-items.ts`, before the item selection, also with `-y`) with a plan warning ("<id> is kept"). Planning their destroy only failed: the check after the destroy found them still there, and the failure skipped the resources they depend on.
- **Items** (`src/orchestrators/destroy-items.ts`): resources whose definition has `destroy.itemParameters` (plugin-core `destroyItems: true` on a parameter: package managers, version managers) take every item with them when destroyed. `DestroyItemSelector.select` runs after the destroy plan: `Reporter.promptDestroyItems` (optional; Default and Plain with a TTY) lists the items in the config (selected; from the plan, so only installed ones) or, when the config declares none, the installed items (an import of the item parameters, none selected), plus "<type> itself" with the number of other installed items. Selected items become a stateful modify (`Project.setItemRemoval`: state = the listed items, desired = without the selected ones; plugin-core removes only those), nothing selected leaves the resource out (`Project.removeFromDestroy`), the resource itself keeps the destroy. Resources that can't be removed themselves (`destroy.mode: 'itemsOnly'`: apt, dnf, yum, npm, pip) have no "itself" row and are offered even when their plan isn't a destroy (plugin-core plans their destroy as a removal of the declared items). `-y`, `--auto-approve-all`, Json / Stub reporters and plugins without the field destroy the resource as before.

## Commands: codify files vs installing

Two kinds of commands, grouped like this in the help (`src/help.ts`: INSTALL, CODIFY FILES, CLOUD):
- **Codify files**: `init`, `import`, `refresh`, `validate`, `plan`, `apply`, `destroy`. `plan`, `apply` and `destroy` take one optional file argument (a file, a directory or a dashboard document id; `fileArgument` in `src/common/target-flags.ts`, the same as `--path`, not both) and never resource types or templates. A name that isn't on disk fails with `NoCodifyFilesError.notFound`, which suggests `codify install <name>` when it doesn't look like a path. `destroy` removes every resource of the file; without a file it fails (`allowEmptyProject` only for uninstall).
- **Installing**: `prompt`, `browse`, `install`, `uninstall`. They take resource types and templates, never files (`CodifyResolver.looksLikeFile`: a document id or anything path-like is an `InvalidTargetsError` pointing to `codify apply`).

`codify install [targets...]` (alias `codify run`, for templates and resources that are actions; telemetry still reports `install`) (`static strict = false`, `parseTargets` in `src/common/target-flags.ts`, `--path` is rejected) resolves its targets with `CodifyResolver.resolveTargets()` (`src/parser/resolver.ts`):
1. **Resource type** of the default plugins (`nvm`) → `CodifySourceType.RESOURCES`, a project of bare `ResourceConfig`s; required values are asked by `MissingParametersResolver`.
2. **Template**: `@profile/name` always, a bare name only when it isn't a resource type.

- **Combining**: any number of resource types and templates become one project in argument order (`TemplateSourceTarget`, `CodifySourceType.TEMPLATE` when there is at least one template), so later templates are merged into earlier resources by `TemplateResourceMerger`; `Project.templateName` lists the templates. Unknown names get `NoCodifyFilesError.targetNotFound` (`isInstallTarget`: its own short usage) with a `closestMatch` suggestion (`src/utils/levenshtein.ts`).
- **OS warning** (`src/templates/template-os-check.ts`): a template whose `os` (from `GET /v1/templates/:name`: where the marketplace lists it, worked out from the registry or chosen by the publisher) doesn't include this machine's OS is warned about once its targets are resolved (`PluginInitOrchestrator.parseProject`, also for browser picks): `Reporter.promptOsMismatch` (optional; Default and Plain with a TTY) asks `Continue anyway?`, No cancels quietly (`NothingSelectedError('Cancelled.')`). Reporters that can't ask continue. An empty `os` means every OS.
- `--resource` / `-r` and `--template` / `-t` skip the detection. A resource type that is also a template name is installed as the resource and adds a plan warning (`templateNameClashes`). The template lookups run in parallel with plugin initialization and their errors are ignored for resource types.
- Resource types need the plugins before the project exists: `PluginInitOrchestrator.run` initializes them once, lazily, through the `getResourceTypes` callback (with a null project; only files can declare plugins).
- No targets opens the browser (like `codify browse`).
- `codify uninstall <targets...>` (`DestroyOrchestrator` with `command: 'uninstall'`) takes resource types (and wildcards, `type.name`) and templates; a codify file in the current directory (or `--path`) still gives the values that identify the resources. Without targets it asks to scan the machine (`Reporter.promptUninstallScan`, a step like the approvals), imports every type whose `destroy.mode` isn't `never` and that is supported here (`UninstallScan`, `src/orchestrators/uninstall-scan.ts`; `findInstances` for types that can't be imported; commands previewed under the spinner), lists what exists with checkboxes, none ticked (`promptUninstallSelection`, on the alternate screen; the description counts the items of `destroy.itemParameters` or the instances, never values), and continues like `codify uninstall <ticked types>`. Reporters without these methods, or without a TTY, keep the error asking for targets. `codify test` takes a single path.

### Help text (`codify <command> --help`)

- Every command has a one line `summary` (the command list in `codify --help`) and a `description`. oclif prints the
  summary above the description, so the description starts with new information instead of repeating it.
- Write each paragraph of a description on one line: oclif wraps to the terminal width, and a hard line break makes
  it wrap mid sentence. End with `For more information, visit: https://codifycli.com/docs/commands/<command>`.
- `--path` is not a base flag. Commands that read a codify file declare `pathFlag(description)`
  (`src/common/base-command.ts`) with what it means there (`init`: where to save). `install` and `browse` declare the
  hidden `rejectedPathFlag` to explain that it's for codify files.
- A command missing from `HelpOrganization` (`src/help.ts`) doesn't show in `codify --help`.

## Missing Values Prompt (`codify install <type>` parameters)

`MissingParametersResolver` (`src/common/resolve-missing-parameters.ts`) asks for required values, dashboard placeholders and, for resources named on the command line (`ResourceConfig.namedOnCommandLine`), the optional parameters of `ResourceDefinition.primaryParameters` (plugin-core `primary: true` on a parameter: `codify install homebrew` asks for formulae and casks). Optional values are only asked when `reporter.asksUserInTerminal()`, may be left empty (nothing is set), and are skipped when the resource already has a value (ex: merged from a template).

- **Form** (`ui/components/parameter-list/parameter-list.tsx`): each resource shows its values as `Label  value` lines (no JSON) and the missing ones as fields. ↑/↓ move between fields, ←/→ (Home/End, Ctrl+A/E) in the text, Enter goes to the next field, and from the last one to the `Submit` row at the end, where Enter submits (errors jump to the first field that has one). Esc only steps back: it closes the object group or More options the focus is in and focuses its row. Ctrl+C cancels (`NothingSelectedError('Cancelled.')`: every command prints it plainly and exits 0, `BaseCommand.catch`). The variable form (a template's configure screen) cancels the same way with Ctrl+C or Esc. The reporter's Ink app renders with `exitOnCtrlC: false` so the form and the browser receive Ctrl+C; elsewhere `DefaultComponent` exits on it like before (130). Labels come from `parameterLabel` (`src/ui/parameter-label.ts`: the schema's `title`, else the name split into words with known capitals like SSH/URL/ID, units in parentheses); values from `readableValue` (`src/ui/readable-value.ts`). Each resource starts with a badge (`BADGE` for the one being filled, `BADGE_MUTED` for the others) and "N values needed" when it has required fields, followed by a dim `* required` legend when any field or key of it is required. Required fields (and the required keys of objects and list items) have a red `*` after their label, in the form and the panel; an empty required value shows the dim `·` like an optional one, and submitting it empty shows the red "A value is required". The variable form marks variables without a default (the ones `VariableForm.validate` requires) the same way, with the legend in its header. From 100 columns (`PANEL_MIN_COLUMNS`) the focused field's label, description and how to type it are in a panel on the right (wrapped with `wrapWords`); narrower terminals show descriptions as dim placeholders in empty fields and the typing hint in the footer.
- **More options**: for resources named on the command line (or picked in the browser), the other optional top level parameters (`MissingParametersResolver.moreParameters`: not required, primary, set, core keys or untypeable) are fields with `more: true` under a collapsed `▸ More options (N)` row at the end of the resource (`FormState.more`); → (or space, or Enter) on the row shows them and focuses the first, ← (or Esc from inside) hides them, Enter from a field skips the row, and a closed row says how many were set. Defaults (`MissingParameter.default`) show in empty values as `yes (default)`. Also for resources with nothing else to ask (docker: the form opens on Submit under the row, Enter applies). The plain reporter asks `Set more options for "<id>" (N)? (y/N)` first. Not for templates (only `namedOnCommandLine` resources).
- **Lists** are typed with spaces between items, quotes for items with spaces (`splitListInput`, commas also separate; `[...]` JSON still works). The plain reporter asks the same way.
- **Objects** (`MissingParameter.form`, from `describeForm` in `src/utils/missing-parameters.ts`): a list of objects (aliases, symlinks) shows each item as a group of fields and a "+ Add alias" row; an item left empty is removed, so Enter on the first field of an empty item ends the list. An object with known keys (macOS dock settings) is a collapsed group that Enter opens, showing what was set when closed. An object of free keys with text, number or yes/no values is typed as `KEY=value KEY2="a b"`. Only keys that fit on one line are shown. Optional parameters that can't be typed in a terminal are not asked: free-form settings objects, objects without such keys and documents (`contentMediaType`, ex: CLAUDE.md). Groups are returned as JSON (one answer per field). Allowed values (`enum`, and yes/no) are suggestions too. The plain reporter asks object keys one by one and list items until an empty first key.
- **Suggestions**: fields of top level parameters get `completions`; the form shows them on one row under the focused field, a page at a time (moving the mark past the last one shown moves to the next page, dim `‹ N` and `N more ›` count the ones before and after; `pageSuggestions`), and a spinner ("Looking up suggestions…") in their place while they are looked up, also after each keystroke (the item being typed is the query and stays in the results when it is one, items already in the list are left out; up to 30). The service orders them by match, then popularity (`resource_parameter_completions.popularity`, filled by the default plugin's completions cron), so an empty field starts with the most used values. One suggestion is always marked (the first, again after each edit) and Tab puts it in the field. → and ← at the end of the value move the mark (elsewhere the cursor); once it was moved, Enter takes it and stays, otherwise Enter keeps what was typed and moves on (`Tab complete · ←→ choose`, then `· Enter pick`, under the row). A folder (ending with /) that was taken shows its contents, anything else closes the row until the next edit (`useSuggestions`, `src/ui/components/suggestions/suggestions.tsx`, shared with the variable form). Path fields (`ParameterListField.isPath`, Folder/File variables) drop a trailing / when left and on submit (`/` stays, `~/` becomes `~`). The CLI doesn't know which plugin parameters are directory/file yet, so nothing sets `isPath` in the parameter prompts. They come from `GET /v1/resources/:type/completions` (API worker, `search_parameter_completions`) through `ParameterSuggestions` (`src/common/parameter-suggestions.ts`, cached per run, failures mean no suggestions).

## Plan Output

The plan screen is a step (`Step` in `theme.tsx`): a teal `◆`, **Plan** (bold) and `2 to create, 1 to modify, 1 to destroy` (each count in its operation's color, no path, then the template names dim), then the resources behind a dim line down the left that continues into the confirmation (`◇ Apply N changes?`, closed with `└`; every `promptConfirmation` uses this step style). The Default reporter prints the progress steps ("Parsing configs started" etc.) only in verbose runs, since the spinners already show them. Each resource on a bar of its operation's color (` homebrew will be created ` in white, no symbol: the color says it). Values line up after the longest label of the resource (labels over 40 characters go on their own line); the confirmation asks `Apply N changes?`. The summary after an apply uses the same `+ ~ -` symbols. `src/ui/plan-pretty-printer.ts` prints each resource's parameters as `Label  value` lines, without JSON syntax (used by the plan screen, the plain reporter, apply validation errors and the `details` of the agent's `codify_plan` result). New resources are green and destroyed ones red; in a change `+` is added, `-` removed and `~` changed (`old → new`, lists mark `+ added` / `- removed` items, objects show only their changed keys). Lists wrap under their label. Parameter names become labels (`parameterLabel`); keys inside values (settings, env vars) are shown as written. `-o json` is unchanged.

## Browser (`codify browse`)

`codify browse [query]` browses the marketplace's templates and the plugins' resources in the terminal (an **All** tab, then Templates and Resources; tab / shift+tab switch; `--templates` / `--resources` show only one kind) and installs what is picked. `codify install` opens it without arguments and when its (single) target isn't found. `codify apply` / `codify plan` without a codify file show only the user's setups (`kinds: ['setup']`, titled "Apply one of your setups"); not logged in, there are none, so the browser isn't shown and the usage error says what to do.

- **One component**: `ui/components/browser/browser.tsx` (`BrowserPrompt`, `RenderStatus.PROMPT_BROWSER`), sections from `Browser.view` (`src/browse/browser.ts`). Templates tab: Popular, then every template (or the results). Resources tab: by registry category (or the results). All tab: the 3 most recent setups (the default one first, so it is selected), then the popular templates and resources; when searching, the matching setups first, then the matches of the other kinds; the kind with an item named exactly like the search goes first, and that item first in its section. Type to search (debounced), arrows / page keys move, enter picks, esc clears the search, ctrl+c cancels (esc was too easy to press by accident to close it). The list is windowed to the terminal's height. Picking a resource continues like `codify install <type>` (the values form asks for its primary parameters).
- **Select mode** (ctrl+t, `SELECT_KEY`): picks several templates and resources. Enter ticks or unticks the highlighted item (space still types in the search), ctrl+t applies the picks, esc leaves the mode and keeps them (ctrl+t goes back to them). Picks are kept through searches and tabs (`itemKey`) and shown on a `Selected (N): ...` line. Setups are left out of the mode (a run takes one setup). `promptBrowse` resolves the picks in the order they were made; `CodifyResolver.sourceOfPicks` turns several into one project like `codify install <a> <b>` (`CodifySourceType.TEMPLATE` with ordered targets, or `RESOURCES`).
- **Setups**: the dashboard documents the user can open (their own, then "Shared with you": shared with them or their organizations; not documents only shared by link), from `GET /v1/documents` of the API worker (`DashboardApiClient.listDocuments`: name, last edit, default flag, the resource types and template sources declared). Loaded once and searched locally (`SetupCatalog`, `src/browse/setup-catalog.ts`: name prefix, name, then what they install). Only listed when logged in (`BrowseRequest.loginHint` when setups were asked for but the user isn't). Picking one applies it like `codify apply <document id>`; if it declares plugins, the default plugins the browser started are disposed and its plugins initialized (`PluginInitOrchestrator.run`).
- **Templates**: `GET /v1/templates?q=&sort=&os=&limit=` of the API worker (`codify-infrastructure`, wraps the marketplace's `search_marketplace_templates`), through `DashboardApiClient.listTemplates`. Summaries only; the picked template is fetched with `getTemplate`. `TemplateBrowser.search` (`src/templates/template-browser.ts`): without a query the 5 most applied templates (with at least one apply) are `popular` and the rest are alphabetical; with a query the matches by relevance, or every template when nothing matches (`searched: false`, ex: a misspelled name). Filtered by the machine's OS.
- **Resources**: the definitions of the initialized plugins (what can be applied on this OS and, on Linux, this distribution: `linuxDistros`, families like `debian-based` and `ID_LIKE` included, `OsUtils.supportsDistro`; primary parameters as "Asks for"), with the registry's metadata from `GET /v1/resources` (`DashboardApiClient.listResources`: description, category, keywords, number of templates for this OS using it (`os=`, so homebrew isn't popular on Linux; on a server error the request is repeated without `os`); loaded once, offline means no descriptions or categories). `ResourceCatalog` (`src/browse/resource-catalog.ts`) builds and searches it locally: the type itself, its start, anywhere in it, then keywords (prefixes), description and category; popular = most used by templates. The plugins are started before the browser opens (so their progress doesn't draw over it).
- **Reporter**: `Reporter.promptBrowse` is optional. Only `DefaultReporter` has it, and it resolves null when embedded in the chat or without a TTY, so Plain / Json / the agent's tools keep the error. `codify browse` without a TTY (or `-o json` / `-o plain`) lists instead (`Browse.list`: resources from the registry only, without starting the plugins; JSON is `{ templates, resources }`, or one of them with `--templates` / `--resources`).
- **Flow**: `codify browse` and `codify install` without arguments run an apply with `browse: { kinds, query }` (`InitializeArgs.browse` → `CodifyResolver.browse`); cancelling throws `NothingSelectedError`, which `ApplyCommand` prints ("Nothing selected.") and exits 0. The fallback (`offerBrowser`, `CodifyResolver.offerBrowser`) runs for a single `codify install` target that isn't a resource type or template (`--template` names offer templates only, `--resource` names resources only), with the name as the search and the error above the browser. For `codify apply` / `codify plan` in a directory without codify files it offers the setups (no message). These never apply the default dashboard document without asking; without a TTY they fail. Other commands (destroy, import, refresh) still fall back to the default document. Never for `--path`: it is most likely a mistyped path. Cancelling throws the original error. The pick continues the same run (the plugins are already initialized).
- `ApplyCommand` (`src/common/apply-command.ts`) holds the apply step and flags (`applyFlags`) shared by `apply`, `install` and `browse`. `CODIFY_API_URL` overrides the API (tests, local workers).

### Checking values before the form is submitted

Rules that a resource's schema states (`pattern`, `minLength`/`maxLength`, `minimum`/`maximum`; a Zod `.regex()` becomes
`pattern`) are checked by the forms, so a value that breaks one is fixed where it was typed instead of failing at the
validate step (`src/utils/value-rules.ts`: `valueRules(schema)`, `checkValue`; the message is the sentence of the
schema's description that says what is allowed, else the pattern).
- Values form: `describePath` adds `rules` to each `MissingParameter`, and `validateInput` checks them.
- Variable form: `VariableResolver` gets a `ParameterRulesLookup` (`PluginInitOrchestrator.rulesLookup`, the schema
  of the resource type at the parameter's path). Before the form is shown, the parameters of the resources that
  reference variables (`${{ name }}`) are looked up; an answer is checked against every one that is kept with the
  current answers (their `when`), with the other variables substituted. It can start the plugins early:
  `initializePlugins` shares a start that is already running.
- A template passing a variable to a nested template isn't checked against the nested template's resources.

## Variables and Conditions Architecture

`{ "type": "variable", "name": "siteType", "valueType": "enum", "options": [...], "default"?, "label"?, "description"?, "sensitive"?, "when"? }` is a core config block (`ConfigType.VARIABLE`, `src/entities/variable-config.ts`, validated against `VariableSchema`). It is never sent to a plugin. `valueType` is `text` (default), `number`, `boolean`, `enum` or `multiEnum`. Values are asked on every run; interactive runs offer the answers of the last 3 days as defaults (see Remembered answers). `name` is the identifier (`[\w-]+`) used by references, conditions and `--var`; `label` (any text, defaults to the name) is the question shown when asking and `description` the help text under it, so wording can change without breaking references.

- **References**: `${{ name }}` in resource parameters, in variable defaults and in the `variables` passed to templates (`src/variables/substitution.ts`). A string that is exactly one reference gets the typed value (number, boolean, list); otherwise the value is interpolated as text. `$${{ name }}` is an escaped literal. Not allowed in `template.source`. A reference without a variable block is an implicit `text` variable: it is asked as well and shown as a plan warning (`Project.implicitVariables`).
- **Conditions** (`when` on resources, templates and variables, `src/variables/condition.ts`): keys are variable names and must all match. A value means equals (multiEnum: includes), a list means one of, `{ "not": ... }` the opposite, `any` is a list of alternatives. A variable without a value (its own `when` didn't match) never matches. Conditions may only reference declared variables (`VariableError` otherwise). `os`/`distro` stay separate fields.
- **`VariableResolver.resolveScope()`** (`src/variables/variable-resolver.ts`) handles one file: validates, orders the variables (stable sort on `when`/`default` dependencies, cycles are errors), asks for each one (`Reporter.promptVariable`, asked again with `error` until valid), removes declarations whose `when` doesn't match, asks for implicit variables, then replaces the references (`ResourceConfig.setParameter`, `TemplateConfig.resolvedVariables`). Parameters that use a `sensitive` variable go into `ResourceConfig.sensitiveParameterKeys` and are masked in the plan.
- **Scopes**: variables are scoped to their file. `TemplateExpander.flatten()` resolves a file's scope before expanding its templates, so the questions come in rounds and templates whose `when` doesn't match are never loaded. A template's scope is labelled by its declaration name or the last part of its source (`astro-blog`, repeated labels get `-2`). Qualified names (`astro-blog.projectName`) are used by `--var` and in prompts. A template included again with different `resolvedVariables` is expanded again (`instanceKey`).
- **Values instead of asking**: values passed by the template declaration > `--var name=value` / `--var template.name=value` (`src/common/variable-flags.ts`) > the values file (`CODIFY_PARAMETER_VALUES_FILE`, now `{ parameters, variables }`, the old list format is still read). `codify test` expands templates on the host and forwards every value to the VM. `codify connect` writes the `variables` of the request body to the values file (`src/connect/variable-values.ts`), never on the command line or in logs. `GET /capabilities` tells the dashboard that the CLI supports variables (and the machine's `os`, for template OS checks).
- **Pipeline**: `PluginInitOrchestrator` resolves variables right after parsing, before plugin initialization: `expandTemplates` (plan, apply, destroy, test) uses the expander, `resolveVariables` (import, refresh) uses `TemplateExpander.resolveProjectVariables()` for the project file only. Resources removed by a condition prune `dependsOn` like the os filter (`Project.removeConditionalDeclarations`).
- **Import / refresh write-back**: refresh imports only the resources whose `when` matches, with their values. `ImportOrchestrator.updateExistingFiles` passes the resolved project to `FileModificationCalculator` for its own file, so matching uses values while the file is written from its contents: `${{ }}` references and core properties (`name`, `dependsOn`, `os`, `distro`, `when`) are kept (`src/generators/preserve-existing-values.ts`). Block positions are counted from the file, so variable blocks count.
- `validate` and `init` do not resolve variables.
- **Remembered answers** (`src/variables/remembered-answers.ts`): `apply`, `install`, `browse`, `plan`, `destroy` and `uninstall` pass `rememberAnswers`; when the reporter `asksUserInTerminal()` (Default not embedded, Plain, with a TTY; never Json/Stub, the chat or scripts) `RememberedAnswers` (`~/.codify/variable-answers.json`, mode 600, entries expire after the Remember answers setting: 3 days by default, off skips them) gives the answers of previous runs: the variable form starts with them filled in (`VariableForm.initialAnswers`, `VariableFormField.remembered`, marked "last used"), so Enter keeps them and they can be edited or deleted (Backspace, Ctrl+U); an answer deleted on the form uses the variable's own default and is forgotten. The one-by-one prompt (plain reporter) offers them as the default (`VariablePromptRequest.remembered`, "last used"). Keyed by `VariableScope.rememberKey`: `template:<source>` (no version) or `file:<absolute path | document id>`. Answers equal to the variable's default are not stored; sensitive variables, secrets, passed-sensitive values, `--var` and template-passed values never are; a remembered value that no longer coerces (ex: removed option) is dropped. Blank answers (whitespace, a line break) mean the default and are never remembered. Text inputs read a lone line feed as Enter (`withEnter`, `ui/components/widgets/enter-key.ts`): between two prompts the terminal is briefly out of raw mode and an Enter pressed then arrives as `\n`. So `codify uninstall <template>` right after `codify install <template>` gets the same values.

## Saved Variables and Secrets

`${{ vars.user.NAME }}`, `${{ vars.org.NAME }}`, `${{ secrets.user.NAME }}`, `${{ secrets.org.NAME }}` and `${{ secrets.file.NAME }}` reference values saved in the dashboard (Settings › Variables & Secrets; table `public.variables`, secret values in Supabase Vault). The CLI resolves them itself with its login, so secret values never go through the browser or the config sent by the dashboard.

- **Parsing**: `src/variables/saved-references.ts`. The keys are also names in the `${{ }}` reference pattern (`substitution.ts`), so saved references go through the VariableResolver like variables: found values are preset values of the project file, missing ones are asked (masked for secrets) with a hint.
- **Loading**: `SavedValuesLoader.load()` (`src/variables/saved-values.ts`), called by `PluginInitOrchestrator.resolveVariables` before the resolver is created. Calls `resolve_variables` through Supabase REST (`src/api/saved-values/`) with the publishable key and the CLI's token: the database only returns what the user may use. `p_document_id` is the dashboard document being run (`documentId` from `codify connect`, or the document of a remote project); local files only resolve personal and organization entries. Values already known (`--var secrets.user.X=...`, values forwarded to the `codify test` VM) are not fetched. Missing references get a hint: not logged in, an admin must add organization entries, or a likely typo (`closestKey`: same kind, case-insensitive or Levenshtein ≤ 2, from a names-only listing of `public.variables`).
- **Only the config being run**: saved references in a template (any scope with labels) are a `VariableError`. Templates get them through `variables`: `{ "type": "template", "variables": { "token": "${{ secrets.org.DEPLOY }}" } }`. Configs written by the `codify prompt` agent can't use them (`allowSavedValues: false`).
- **Approval**: `SecretsApproval` (`src/variables/secrets-approval.ts`). Secrets approved on the dashboard arrive as `approvedSecrets` (values file) and are not asked again; otherwise `Reporter.promptSecretsApproval` asks, remembered in `~/.codify/approved-secrets.json` per config until the secrets or where they are used change. `--auto-approve-all` approves; the Json reporter throws, the Stub reporter declines. Declining throws `SecretsDeclinedError`. Values typed for missing secrets don't need approval.
- **Masking**: `SecretRedactor` (`src/utils/secret-redactor.ts`) holds the values of secrets and sensitive variables (registered by the loader and the resolver). It masks `ctx.log`, `ctx.debug`, plugin stdout/stderr (stream writer that holds back a partial secret at the end of a chunk), `PluginError` messages, `prettyPrintError`, Json reporter output and the import result. Parameters using a secret are `[Sensitive]` in the plan; values passed from a secret to a template stay sensitive there (`TemplateConfig.resolvedSensitiveVariables` → `VariableScope.passedSensitive`).
- **Refresh / import** keep `${{ secrets.* }}` references in the file (`preserve-existing-values.ts`).
- **Dashboard**: `GET /capabilities` returns `secrets: true`; the dashboard sends the raw config with `documentId` and `approvedSecrets` (`src/connect/variable-values.ts` writes them to the values file).

## Notices Architecture

`{ "type": "notice", "message": "...", "title"?, "level"?: "info" | "warning" | "success", "stage"?: "apply" | "plan", "show"?: "onChange" | "always", "dependsOn"?, "os"?, "distro"?, "when"? }` is a core config block (`ConfigType.NOTICE`, `src/entities/notice-config.ts`, validated against `NoticeSchema`). It is never sent to a plugin. Use it for getting started steps after a template, warnings and summaries.

- **Pipeline**: parsed like variables. `VariableResolver` applies `when`, asks for variables only referenced by a notice and substitutes `${{ }}` in `title`/`message` (a `sensitive` variable is an error). `TemplateExpander` carries notices of templates through with `origins` (like resources); `Project.noticeConfigs` holds them in declaration order. The os/distro filters apply to notices too.
- **`src/notices/notice-evaluator.ts`**: a notice is about its `dependsOn` resources, else the resources of the template it is declared in (nested templates included, matched by origin chain), else every resource. `stage: plan` notices go in `Plan.notices` (shown with the plan). `stage: apply` notices go in `ApplyResult.notices`: `onChange` only if one of its resources changed, `always` also when nothing changed (`ApplyOutcome.notices` for `no-changes`, shown with `Reporter.displayNotices`). When some of its resources failed or were skipped, a notice with a `dependsOn` is hidden, but a template's (or the config's) notice is still shown with `Notice.incomplete` (what failed and was skipped), rendered as a yellow line pointing to `codify resume` (`incompleteLine`, `ui/notice-formatter.ts`): its getting started steps are often what the user needs. Hidden if its `dependsOn` only points to resources that don't apply here. Unknown `dependsOn` references throw during plan. ANSI/control characters are stripped.
- **Rendering**: `ui/components/widgets/NoticeList.tsx` (Ink: plan, apply complete, chat apply card) and `ui/notice-formatter.ts` (plain text). `codify_plan`/`codify_apply` tool results include `notices` so the agent can repeat them. Not shown by `destroy`; `import`/`refresh` leave notice blocks untouched.

**Resource library**: core blocks (`project`, `template`, `variable`, `notice`) are uploaded to the registry under the default plugin by `npm run upload:core-resources` (`scripts/upload-core-resources.ts`, through the Codify API with `TEMPLATE_SYNC_API_KEY`: the registry is in D1; description, keywords, default and example configs in `scripts/core-resources.ts`, the README shown on the registry pages in `scripts/core-resources/<type>.md`). They have no category: the registry pages leave them out of the popular resources and list them under All only (`CORE_BLOCK_TYPES` in main-site and the dashboard). A new `ConfigType` must be added there too (`scripts/core-resources.test.ts` fails otherwise); run it after publishing a schema change.

## Command Output (verbose mode and slow resources)

**Rule**: plugin stdout is command output, hidden unless the CLI decides to show it. Plugin stderr is always shown (plugin-core's `Utils.log`, warnings, crashes). Plugins (plugin-core >= 2.2.0) write all command output to stdout and tell the CLI when each command starts and finishes (`command_started` / `command_finished`, IPC, no reply; constants in `src/plugins/command-output-monitor.ts`, not in `@codifycli/schemas` yet). Old CLIs show all plugin stdout, so the default plugin sets `minSupportedCliVersion`.

- **Output over IPC**: plugin-core >= 2.3.0 sends its stdout as `output { data }` IPC messages (`OUTPUT_MESSAGE_CMD`), on the same channel as the command events and responses, so they arrive in order. `PluginProcess` passes them to `ctx.pluginStdout` like the stdout pipe (still read for older plugins).
- **`TerminalLines`** (`src/plugins/terminal-lines.ts`) turns output chunks into the lines a terminal would end up showing: `\r` and cursor-to-line-start redraws (spinners, progress bars) keep their final state, spinner-only and blank lines are dropped, escape codes removed (also when split between chunks), text drawn between a cursor save and restore (apt's progress bar on the last row) dropped. A chunk costs only its own size. Used for verbose output (one line per redrawn line instead of one per frame, so CI logs aren't flooded; the last line is shown when the command finishes) and for the logs below.
- **Logs of a failed resource**: the monitor keeps the last 30 lines (`LOG_LINES`) of each resource apply (`TerminalLines`), with its `Running command: ...` lines (not in the preview). `watch(id).finish()` returns them and `PluginManager.apply` sets `PluginError.logs`; every reporter shows them as "Apply output" (dim) for both failure types, also in the Json reporter and the `codify_apply` result.
- **`ctx.commandStarted(RunningCommand)`** prints `Running command: ...` unless `ctx.previewsCommands` (set by the Default reporter in a terminal or embedded in the chat: its progress view previews the commands); then the Command output setting decides (`preview`: none, `sudo`: commands run as root, the default, `commands`: all, `verbose`: all, and verbose runs); verbose runs always print it (`ctx.printsCommand`, also used by `spawn.ts` for the CLI's own commands). The Default reporter's progress step messages follow the same rule. It emits `Event.COMMAND_STARTED`. Sent by `PluginProcess` for plugin commands (keys `<plugin>:<id>`) and by `spawn.ts` for the sudo / `stdin` commands the CLI runs for plugins (keys `cli:<uuid>`, their output goes through `ctx.pluginStdout` too).
- **`CommandOutputMonitor`** (`src/plugins/command-output-monitor.ts`) forwards plugin stdout to `Event.OUTPUT` in verbose mode (`--verbose` / `--debug`, no key to switch during a run: the previews cover watching; `PluginManager.initialize` sets the CLI's `VerbosityLevel` from the flag) as cleaned lines, and raw while the user is attached to a command. Otherwise it keeps the last 20 lines of the resource being applied (`PluginManager.apply` → `watch(id)` / `finish()`).
- **Apply preview**: as soon as a resource starts a command it publishes `Event.SLOW_RESOURCE` (`SlowResourceState`: command, last lines, `slow`, `waitingForInput`; null when the resource finishes), updated as output comes (output alone shows after 500ms, `PREVIEW_AFTER_MS`). The command stays named until the next one starts (a finished one can't be typed into or stopped). The Default reporter shows the last 5 lines (`PREVIEW_LINES`) dim under the resource's row and the command as a `╰ $ command` line under them (only the `╰` dim) (`SlowResourcePreview` in `progress-display.tsx`, `store.slowResource`), redrawn in place and printing nothing permanent, and offers `[i]`/`[x]` when the command supports them. After 60s (`SLOW_RESOURCE_AFTER_MS`) `slow` is set (only the Plain reporter uses it); when the output stops for 15s (`PROMPT_IDLE_MS`) on a prompt-like line (`isPromptLike`) the line turns yellow (waiting for input). Hidden (null) while a command has the terminal (`hasTerminal`, `stdin: true`). The Plain reporter only prints slow resources: the lines once and a heartbeat every 2 minutes.
- **Waiting for the user**: a plugin's press-key-to-continue request during an apply (`wait-for-user`, `wait-github-ssh-key`, Cloudflare's email check) sets `store.pressKeyPrompt` instead of replacing the progress view: `WaitingForUser` (`progress-display.tsx`) shows "Waiting for you" and the plugin's message under the resource's row in place of its command preview, with `any key continue · ctrl+c cancel` in place of the usual key hints. Any key but Ctrl+C answers it. Outside the progress view (no apply running) it is still `RenderStatus.PROMPT_PRESS_KEY_TO_CONTINUE`.
- **Plan preview**: `PluginManager.planResources` calls `watchCommands()`: the last 5 commands started (the checks run in parallel, so no output) are published as `Event.COMMAND_PREVIEW` (string[], null at the end) after 500ms and shown dim under the plan's spinner (`CommandPreview`, `store.commandPreview`).
- **`[i] Interact`** (`DefaultReporter.attachToCommand`): hands the terminal over (`setRawMode`), prints a banner and the last lines, sends keystrokes to the command (`RunningCommand.write` → `commandInput` IPC or the CLI's own pty) and shows its output raw, until Ctrl+] or the command finishes. Ctrl+C goes to the command. **`[x] Stop`**: `RunningCommand.stop` (`commandStop`, or `stopPtyCommand`: Ctrl+C, then SIGHUP, then SIGKILL). The resource fails like any failed command; a command killed by a signal exits with 128 + n.
- **Durations**: `PluginManager.apply` measures each resource (`ApplyResultEntry.durationMs`, not for skipped ones) and the whole apply (`ApplyResult.durationMs`). The progress view shows them dim on resource rows (live timer on the running one) and the summaries in a column, formatted by `formatDuration` (`src/utils/duration.ts`). Also in the Json reporter and the agent's `codify_apply` result.
- Old plugins (no events) keep working, but their commands can't be named, previewed, typed into or stopped.
- The shell check (`ShellUtils.checkShell`, called by `PluginInitOrchestrator`) times out after `SHELL_VALIDATION_TIMEOUT_MS` (30s, `src/common/errors.ts`): a shell waiting for input always fails. What the shell prints on startup only fails when a plugin doesn't report `ignoresShellStartupOutput` in its initialize response (plugin-core >= 3.1, not in `@codifycli/schemas` yet; `PluginManager.ignoresShellStartupOutput`, checked once the plugins are started). Those plugins print a marker before each command and drop what comes before it; the CLI does the same for the sudo and stdin commands it runs for them (`src/utils/startup-output.ts`, a copy of plugin-core's, used by `spawn.ts`). Plan commands never see it (plugin-core's `BackgroundPty` gives each command its own FIFO).

## Settings (`codify settings`)

`src/settings/settings.ts` holds the user's settings in `~/.codify/settings.json` (`Settings.get/set/effective`): every value is a string from the setting's options (`on`/`off` for switches), the same words in the file and for `codify settings get/set <key> <value>`. A flag decides for one run (`--verbose`, `--allow-sleep`), then an environment variable (`overriddenBy`: `DO_NOT_TRACK`, `CODIFY_THEME`, `CODIFY_DISABLE_*`), then the file, then the default. `Settings.get` ignores the env vars (callers check them as before); `effective` includes them.

- **Settings**: Security (`sudo-password` once / every-time: `BaseCommand`; `approvals` remember / ask: template command and secrets approvals neither read nor write their stores on ask), Output (`command-output` preview / sudo / commands / verbose: `ctx.printsCommand`, verbose also sets `VerbosityLevel` in `BaseCommand` and `PluginManager.initialize`; `theme`: `isLightBackground`), Privacy (`usage-stats`: telemetry, `template-stats`: template usage, `ai-diagnosis`: `DiagnoseSettings`), Updates (`auto-update`, `update-notice`: the init hook; `channel`: `readChannel` uses it once saved, and `codify update <channel>` saves it), Apply (`keep-awake`: `allowSleep`; `remember-answers` off / 1d / 3d / 7d: `rememberForMs`).
- **Page** (`ui/components/settings/settings-screen.tsx`, rendered by `src/commands/settings.ts` in a TTY, on the alternate screen; the changed settings are printed when it closes): sections as teal badges, ↑/↓ move, ←/→ (enter, space cycle) change and save right away, esc or q closes; the focused setting's description and options in a panel from 100 columns, under the list otherwise; an env override shows in yellow next to the value. Without a TTY the command lists `key value allowed-values`; `--json` returns `{ key: { value, overriddenBy? } }`.
- **Tests**: under Vitest every setting is its default and `set` saves nothing, unless a test calls `Settings.useFile(path)`.
- A new setting goes in `SETTINGS` and is wired where the behavior is; `codify telemetry` was removed (the Usage stats setting replaces it).

## Telemetry (anonymous usage stats)

`src/telemetry/` sends anonymous usage stats to `POST ${config.telemetryUrl}/v1/telemetry/events` (codify-infrastructure `workers/api/src/routes/v1/telemetry.ts`), which validates every field against an allowlist and forwards to Mixpanel without the IP address.

- **Events**: `diagnose_offered` (after a failed apply, see Diagnose with AI), `command_started` (`BaseCommand.init`, sent in the background; `flush()` sends one after the other, so the last flush before exiting waits for it), `command_completed` (`BaseCommand.trackCompleted`, called by each command before `process.exit` and by `catch`), `resource_outcome` (one per applied resource, `RunStats.recordApplyResult`) and `prompt_session_completed` (`ToolHost.stats`). `RunStats.recordPlan` collects resource type counts during plan/apply/destroy.
- **Never sent**: config contents, parameter values, resource names, file paths, error messages, prompt text. Resource types of non-official plugins are sent as `custom`; errors only as `error.name` (must be set explicitly, class names don't survive minification) and `PluginErrorData.errorType`; flags only as names.
- **Identity**: a random install id in `~/.codify/telemetry.json`. Also sent as `X-Codify-Install-Id` with the plugin version search (`telemetry.installIdHeader()`, `ApiClient.searchPlugins`), so the API's own plugin events count per install; omitted when telemetry is off. The CLI never sends a user id: the API reads it from the verified access token and stores it as a plain property (no Mixpanel identity merge).
- **Opt out**: the Usage stats setting (`codify settings`; `disabled` in the old `~/.codify/telemetry.json` is still read until it is saved), `DO_NOT_TRACK=1`, `CODIFY_TELEMETRY_DISABLED=1` (also set in `codify test` VMs). Off under Vitest. `CODIFY_TELEMETRY_DEBUG=1` prints events to stderr instead of sending them. The notice is printed once, to stderr.
- A new field must be added to the API's schema (`workers/api/src/telemetry/schemas.ts`) too, or it is dropped.

## Plugin Error Handling Architecture

Plugin errors flow as structured `PluginErrorData` over IPC and are caught as `PluginError` instances on the CLI side:

**IPC envelope** (`@codifycli/schemas`):
```typescript
interface PluginErrorData {
  errorType: string;   // 'apply_validation' | 'sudo_error' | 'unknown'
  message: string;
  data?: unknown;
}
```

**CLI carrier** (`src/common/errors.ts`): `PluginError extends CodifyError` holds `pluginName`, `resourceType`, and `errorData: PluginErrorData`.

**Reporter as view model**: Reporters (not components) decide how to render each `errorType`. `DefaultReporter.displayPluginError()` branches on `errorType` to set the appropriate `RenderStatus` (`APPLY_VALIDATION_ERROR` with a `ResourcePlan` for plan diffs, `PLUGIN_ERROR` with a message string for generic errors). The `DefaultComponent` is purely display.

**Shared formatter**: `src/ui/plugin-error-formatter.ts` exports `formatApplyValidationError(error: PluginError): string` used by both `PlainReporter` and `DefaultComponent`.

**Backward compat**: `plugin.ts#toErrorData()` validates IPC data against `ErrorResponseDataSchema` (AJV); falls back to `{ errorType: 'unknown', message: data }` for old plugins sending bare strings.