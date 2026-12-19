# Virtual resources

Status: proposal, not implemented. Touches codify-schemas, codify-plugin-core, codify (CLI), default-plugin and the
completions table in codify-infrastructure.

## Problem

Every resource in the default plugin is a way of installing something: `nvm`, `fnm`, `pyenv`, `jenv`, a Homebrew cask.
That fits the Terraform model, but templates usually mean something else. When basic-website declares

```jsonc
{ "type": "nvm", "nodeVersions": ["current", ">=22.23"], "global": "current" }
```

it needs Node 22.23 or newer on PATH. It doesn't care about nvm. A user who already has Node 24 from mise gets nvm
installed and Node downloaded a second time. 15 templates declare `nvm` this way, and the same happens with `pyenv`,
`uv`, `rbenv`, `goenv` and `jenv`.

A virtual resource states the need (`node >=22.23`, `java 21`, `slack`) and leaves the choice of installer to the
machine: what is already there is used, and only what is missing gets installed, with the installer the user already
has.

## What a virtual resource is

A virtual resource is a resource that the plugin expands into other resources at plan time. It is close to a template,
except the plugin decides what to expand into by looking at the machine. It never plans or applies anything itself.

```jsonc
{ "type": "node", "version": ">=22.12" }
{ "type": "java", "version": "21", "distribution": "temurin" }
{ "type": "application", "apps": ["slack", "zoom", "visual-studio-code"] }
```

Expanding one gives three possible outcomes:

- It is satisfied: Node 24.1 from mise is on PATH. Nothing is planned.
- It becomes changes to a resource the project already declares: the user's `nvm` block gets Node 22 added.
- It becomes new resources: `fnm` with `nodeVersions: [">=22.12"]`, or `homebrew` with `casks: ["slack", "zoom"]`
  plus a `vscode` resource.

The produced resources are ordinary resources. They are planned, ordered, applied, validated and shown like any other,
which keeps the plugin side small.

## Protocol (codify-schemas)

`ResourceDefinition` (initialize) gets two fields:

```ts
{
  type: 'node',
  virtual: true,
  providers: ['nvm', 'fnm', 'mise-tool'],   // the types it can expand into
}
```

`providers` is static. The CLI uses it to know which declared configs to send with a resolve request, and the
registry shows it on the resource page ("Installs with nvm, fnm or mise").

A new `resolve` message:

```ts
interface ResolveRequestData {
  config: ResourceConfig;                 // the virtual resource, variables already substituted
  intent: 'apply' | 'destroy';
  declared: ResourceConfig[];             // the project's configs whose type is in providers
}

interface ResolveResponseData {
  satisfied: { item: string; by: string }[];               // [{ item: 'node', by: '24.1 (mise)' }]
  resources: { type: string; parameters: object; for: string }[];
  notes: string[];                        // shown as plan warnings
}
```

`for` names the item a produced resource is for (`node`, or `slack` for one app of an `application` list), so the plan
can say which virtual resource asked for it.

## CLI

### Where resolution happens

Resolution is one loop in `PlanOrchestrator`, in place of the single `project.addRequiredResources()` call
(`src/orchestrators/plan.ts`):

```
add required resources
→ ask for missing values (virtual resources can have required parameters too)
→ resolve every virtual resource not resolved yet
→ add the required resources of what they produced
→ resolve any virtual resource that step added
… until nothing changes, then validate and plan
```

The loop is what makes `requires` depend on the outcome. pnpm will require `node`. `addRequiredResources` adds a bare
`{ type: 'node' }`, which resolves to fnm, and only then is fnm's `homebrew` added. If Node is already installed,
nothing is added at all. Cycles end because a type is resolved once per project.

### What the CLI does with a response

- Each produced resource is merged into a matching declared resource (the existing `match` message and
  `TemplateResourceMerger.mergeInto`), with the declared resource winning conflicts. Otherwise it is added to the
  project.
- Added resources record `resolvedFor` on `ResourceConfig`, like `requiredBy`.
- The virtual block leaves the project. `dependsOn: ["node"]` is rewritten to the resources it produced, the same way
  `dependsOn: ["template.x"]` resolves to a template's resources today (`inheritedDependsOn`). A satisfied virtual
  resource produces nothing, so the dependency is dropped.
- `notes` become `Plan.warnings`.

### Plan screen

A satisfied virtual resource has no row. The plan gets a short "Already installed" section after the header:
`node  24.1 (mise)`. Produced resources get a badge, the way auto-added resources get `AUTO-ADDED`, with a footer
line in the style of `src/ui/required-by.ts`: `fnm  for node (not installed yet)`, `nvm  for node (in your config)`.
The JSON reporter and the agent's `codify_plan` result get `resolvedFor` and the satisfied list.

### Destroy

Destroy sends the same message with `intent: 'destroy'`. The plugin returns item removals on the providers that hold a
match (Node 22.11 from nvm, the slack cask), which go through the existing destroy-items prompt. A virtual resource
never removes a manager. When the only match is something no provider models (Homebrew's `node` formula, a dmg install,
`/usr/bin/python3`), it is kept and a note says why.

### Other commands

`import` and `refresh` leave virtual blocks untouched, as they do with template blocks. Virtual resources set
`import.disabled`. `codify install node` works like any resource type. A later idea, not part of this proposal:
`codify install slack` could fall back to `application` when no resource is called `slack`.

### Older CLIs

The default plugin raises `minSupportedCliVersion`. A CLI that reaches a virtual resource anyway would send it a plan;
plugin-core answers with an error telling the user to update Codify.

## plugin-core

A base class next to `Resource`, registered with `Plugin.create` like any resource:

```ts
export abstract class VirtualResource<T> {
  abstract getSettings(): VirtualResourceSettings<T>;   // id, schema, providers, registry, operatingSystems
  abstract resolve(config: T, context: ResolveContext): Promise<Resolution>;
  suggest?(parameter: string, query: string, parameters: Partial<T>): Promise<string[]>;
}

interface ResolveContext {
  intent: 'apply' | 'destroy';
  declared: ResourceConfig[];
  providers: ProviderHandle;   // read-only access to the providers' controllers: refresh, match
}
```

`resolve` runs in the background pty like refresh, so probes and provider refreshes can run in parallel. It may call a
provider's refresh to learn what is installed (is fnm there, which Node versions does it have), but it never applies.

### RuntimeResource

Most runtimes follow the same pattern, so plugin-core ships a helper for it:

```ts
class NodeResource extends RuntimeResource<NodeConfig> {
  providers() {
    return [
      { type: 'nvm', toConfig: ({ version }) => ({ nodeVersions: [version], global: 'current' }) },
      { type: 'fnm', toConfig: ({ version }) => ({ nodeVersions: [version], defaultVersion: 'current' }) },
      { type: 'mise-tool', toConfig: ({ version }) => ({ tool: 'node', versions: [version] }) },
    ];
  }

  defaultProvider = { macOS: 'nvm', linux: 'fnm' };

  async probe() {
    const { data, status } = await getPty().spawnSafe('node --version');
    return status === SpawnStatus.SUCCESS ? parseVersion(data) : null;
  }
}
```

`RuntimeResource.resolve` does this:

1. Run the probe. If the version on PATH fits the range (plugin-core's version matching), it is satisfied.
2. Otherwise pick a provider, in this order: one the project declares, one that already has a matching version, one
   that is installed, then the default provider for this OS.
3. Map the config with `toConfig`. When the provider is declared in the project, leave out the default or global
   setting: the user's block owns it, and setting it from both would flip it back and forth on every run. Add a note
   when the user's default doesn't fit the range.
4. When the probe fails but a provider has a matching version (Homebrew's Node 20 comes first on PATH while mise has
   24), add a note that the version is installed but not active, and produce nothing.

Its `suggest` asks every provider for suggestions and merges the answers, so `node.version` suggests every installed
Node whichever manager has it.

## Default plugin

### node

Providers nvm, fnm and mise-tool (asdf-plugin later). Probe `node --version` in an interactive shell. The 15 templates
that declare `nvm` move to `{ "type": "node", "version": "..." }`, and pnpm, npm (`globalInstall`) and project-install
require `node` instead of depending on `nvm`.

### python, ruby, go

Same pattern: uv, pyenv and mise-tool for python; rbenv and mise-tool for ruby; goenv and mise-tool for go.

### java

`version` and `distribution` (temurin, zulu, corretto, ...). Default provider mise-tool (`java@temurin-21`) on both
OSes: it covers every distribution, installs per user and needs no sudo. mise-tool requires `mise`, which the resolve
loop adds only when java isn't already installed.

Two macOS details:

- Apps that find Java through `/usr/libexec/java_home` (IDEs, Gradle outside an activated shell) don't see a JDK that
  mise installed. mise's docs say to symlink the JDK's `Contents` folder into `/Library/Java/JavaVirtualMachines/`
  (https://mise.jdx.dev/lang/java.html). The java resource asks mise-tool to do that as part of the apply, which needs
  sudo.
- The probe must not run `java -version`: without a JDK, `/usr/bin/java` is a stub that opens an install dialog. Use
  `/usr/libexec/java_home -v <version>`.

jenv only switches between JDKs that are installed, so it isn't a provider on its own.

### rust

The current `rust` resource installs with rustup. It becomes `rustup`, unchanged, and `rust` becomes virtual with
providers rustup (default) and mise-tool, probing `rustc --version`. Existing configs that declare `rust` with
`cargoPackages` need a decision (see open questions).

### cpp

Means "a C and C++ compiler is installed". Providers xcode-tools (macOS default), gcc (Linux default) and llvm. Probe
`c++ --version`. Version matters less here.

### application

```jsonc
{ "type": "application", "apps": ["slack", "zoom", "visual-studio-code"] }
```

For each app:

1. Probe. On macOS, look for the `.app` bundle in `/Applications` and `~/Applications`; that also finds apps installed
   from a dmg or the App Store. On Linux, look for a `.desktop` file and check `flatpak list` and `snap list`.
2. A dedicated resource wins when one exists (`vscode`, `google-chrome`, `cursor`, `docker`), because it handles the
   app's quirks.
3. Otherwise the OS's installer: a Homebrew cask on macOS. On Linux, the distro package when the repository has it,
   then flatpak, then snap on Ubuntu, then aur on Arch (which still goes through the CLI's AUR approval).

One list can produce several resources (`homebrew` with two casks plus `vscode`), which is why `resources` in the
response is a list with `for` on each.

Missing pieces: a `flatpak` resource, which most Linux desktops other than Ubuntu need, and a Mac App Store (`mas`)
resource for apps only sold there.

### Other candidates

`package` for command line tools (jq, ripgrep) through brew, apt, dnf, pacman, or mise when it is installed: a
declarative `Utils.installViaPkgMgr`.

## Names and completions

A virtual resource owns its vocabulary. Completions only offer its own names, and translating them into each
provider's names happens in `resolve`. Completions and `resolve` read the same source, so they can't disagree.

### Runtimes

Release numbers are the same under every manager, and plugin-core 3.4 already gave `current`, `latest`, `lts` and
ranges one meaning across nvm, fnm, pyenv and the others. `node.$.version.ts` reuses `node-release-versions.ts`, and
mapping is mostly one to one. Providers with their own dialect (an asdf plugin) are translated in `toConfig`.

Java is the exception. Temurin 21 is `temurin-21` in mise, `temurin@21` as a cask and `openjdk-21-jdk` in apt, so the
resource splits it into `version` and `distribution`. The Foojay Discovery API names every vendor's distributions the
same way and can feed the `distribution` completions. Providers that can't install a distribution (apt only has
OpenJDK) are skipped.

### Applications

Each installer names apps differently. Slack is cask `slack`, flatpak `com.slack.Slack`, snap `slack` and AUR
`slack-desktop`. Cask tokens come closest to a shared vocabulary, but on Linux they would suggest Mac only apps. So
`application` needs a catalog:

```jsonc
{
  "id": "slack",
  "name": "Slack",
  "os": ["macOS", "linux"],
  "providers": { "cask": "slack", "flatpak": "com.slack.Slack", "snap": "slack", "aur": "slack-desktop" },
  "macApp": "Slack.app",
  "aliases": ["com.slack.Slack", "slack-desktop"]
}
```

- Built by the completions job from Homebrew's cask API (which also gives the app bundle names for the probe), the
  Flathub API, the Snap Store and AUR, joined by homepage and normalized name. A small hand-kept file fixes the joins
  that go wrong. Repology already maps packages across repositories and may cover much of this; its coverage of casks
  and Flathub needs checking.
- Published with the plugin to plugins.codifycli.com. `resolve` reads it (cached), and the completion script
  `application.$.apps.ts` returns its ids ranked with `byPopularity` (cask install counts plus Flathub installs).
- Aliases let `com.slack.Slack` or `slack-desktop` resolve, and import and refresh write the canonical id back.
- For an app the catalog doesn't know, `resolve` tries a live search (`brew search`, `flatpak search`). If that finds
  nothing, it fails with the closest ids. Configs can name the provider ids directly:
  `{ "name": "my-app", "cask": "my-app@beta", "flatpak": "org.example.MyApp" }`.

### Changes to stored completions

Rows in `resource_parameter_completions` hold a value and a popularity rank. Two optional columns
(codify-infrastructure and `scripts/run-completions.ts`):

- `os`: without it, Linux users are offered Mac only apps. The CLI filters by its own OS, the dashboard by the
  viewer's (as the marketplace does). Runtimes leave it empty.
- `label`: "Visual Studio Code" next to `visual-studio-code`.

### Suggestions from the machine

`suggest` (the plugin message) works for virtual resources through `VirtualResource.suggest`: it asks the providers and
translates their answers into its own names. No CLI change.

## Requires

Today a resource's `requires` is static. On Linux the providers only require `curl`, `unzip` or `git`, which are small,
never removed and usually present. On macOS most providers require Homebrew:

| Runtime | Providers and their macOS requires |
|---|---|
| node | fnm: homebrew; nvm: none; mise-tool: mise |
| python | uv: homebrew; pyenv: homebrew, xcode-tools |
| ruby | rbenv: homebrew, xcode-tools |
| go | goenv: homebrew |
| java | jenv: homebrew |
| cpp | gcc, llvm: homebrew; xcode-tools: none |
| rust | rustup: xcode-tools |

With static requires, a Mac without Homebrew whose Python came from python.org or mise would get Homebrew and the
Command Line Tools from a template that declares `python`, although the probe says Python is installed. The resolve
loop avoids that: a virtual resource has no static `requires`, and the CLI adds the requires of what it produced.

## Alternatives considered

- **Providers declare `provides` and the CLI rewrites configs.** Each provider would carry a declarative mapping
  (`provides: { node: { nodeVersions: ['${{ version }}'] } }`) and the CLI would pick one. It keeps the rule for one
  runtime spread over several resources, needs the mapping to be plain data, and needs the CLI to know how to detect
  what's installed.
- **The virtual resource plans and applies through its providers.** Everything stays in the plugin, but plugin-core
  needs nested plans, the resource has to resolve again at apply, a declared `nvm` block and the virtual resource both
  plan the same work, and `requires` stays static.
- **The plugin reads the project from the validate request.** The validate request carries every config of the plugin,
  so a virtual resource could see the declared providers without a CLI change. It depends on the CLI validating before
  it plans, which the protocol doesn't promise.

## Open questions

- Default node provider per OS. nvm has no macOS requires; fnm and mise start shells faster. With the resolve loop,
  fnm on macOS still means installing Homebrew on a Mac that has no Node and no Homebrew.
- `rust` with `cargoPackages`: keep the parameter on the virtual resource (cargo works with any Rust), move it to a
  `cargo` resource like `npm` holds global packages, or accept old configs as `rustup` for a while.
- Should a satisfied virtual resource still check that the version on PATH is the one the provider would pick, or is
  "something fits" enough?
- The dashboard keeps the virtual block as written. Should its editor show the resolved provider when a CLI is
  connected?

## Rollout

1. codify-schemas: `virtual`, `providers`, `resolve` request and response.
2. plugin-core: `VirtualResource`, `RuntimeResource`, the `resolve` handler and `suggest` for virtual resources.
3. CLI: the resolve loop, merging, `resolvedFor`, the plan screen, destroy.
4. Default plugin: `node` with nvm, fnm and mise-tool. Move the nvm templates over and make pnpm, npm and
   project-install require `node`.
5. java, then python, ruby, go, rust (with the `rustup` rename) and cpp.
6. Completions `os` and `label` columns, the app catalog, `flatpak`, then `application`.
