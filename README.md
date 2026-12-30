# Codify

The ultimate installation tool. Install packages, apps, settings and whole setups on macOS, Windows and Linux with one command.

![codify install @codify/nodejs-full asks a few questions, shows the plan and installs Node.js and Claude Code](.github/assets/install.gif)

## Install

```sh
/bin/bash -c "$(curl -fsSL https://releases.codifycli.com/install.sh)"
```

On Windows, in PowerShell:

```powershell
irm https://releases.codifycli.com/install.ps1 | iex
```

Or run `npm install -g codify` if you already have Node.js. Prefer an app? [Codify Desktop](https://codifycli.com/desktop) runs on macOS, Linux and Windows. The [installation guide](https://codifycli.com/docs/installation) has every other option.

## What you can do

**Install anything.** Codify installs each tool the way its developers recommend, usually Homebrew or apt, and shows you the plan before running anything.

```sh
codify install git nvm
```

**Browse the registry.** `codify browse` searches every [template](https://codifycli.com/templates) and [resource](https://codifycli.com/resources) for your OS. Templates are complete setups, like a Node.js workstation or a website you deploy to a provider of your choice.

![codify browse searching for postgres and picking pgcli](.github/assets/browse.gif)

**Ask the agent.** Describe what you want in plain words. The agent writes the change, plans it against your machine and waits for your approval. You can also connect Codify to Claude, Codex or Cursor through its [MCP server](https://codifycli.com/docs/user-guide/mcp).

```sh
codify prompt "add an alias ll for ls -la"
```

![codify prompt adding an ll alias after approval](.github/assets/prompt.gif)

**Keep your setup in a file.** `codify init` writes what's installed on this machine to `codify.jsonc`. Commit it, then run `codify apply` on your next machine to get the same setup.

```jsonc
[
  { "type": "homebrew", "formulae": ["git", "jq"] },
  { "type": "nvm", "nodeVersions": ["lts"], "global": "lts" },
  { "type": "template", "source": "@codify/github" }
]
```

## Why Codify

- Installs are normal installs. Uninstall Codify and your tools keep working.
- You see the plan before anything changes, and scripts from templates need your approval.
- Resources are built and reviewed in house, and templates can only use those resources. See [Security](https://codifycli.com/docs/user-guide/security-and-settings).
- It's open source under Apache 2.0.

## CLI, Desktop and Cloud

This repo is the CLI. [Desktop](https://codifycli.com/desktop) puts the same installs and the template library in an app, and [Cloud](https://codifycli.com/cloud) stores your setups online so you can edit and share them.

![Codify Desktop home screen with templates](.github/assets/desktop.png)

## Under the hood

Codify is infrastructure as code for your computer, much like Terraform. Every install becomes a config that Codify plans against the current state of the machine before it applies. Resources come from plugins, and the [default plugin](https://github.com/codifycli/default-plugin) has most of them. To write your own, see the [developer guide](https://codifycli.com/docs/developer-guide).

## Contributing

```sh
git clone https://github.com/codifycli/codify.git
cd codify
npm install
npm test
./bin/dev.js install git   # run your local build
```

Issues and pull requests are welcome. New tools belong in the [default plugin](https://github.com/codifycli/default-plugin), and you can ask for one with the request form on the [resources page](https://codifycli.com/resources).

## License

[Apache 2.0](LICENSE)
