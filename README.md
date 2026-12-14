<p align="center">
  <img src=".github/assets/logo.svg" width="72" height="72" alt="Codify">
</p>

<h1 align="center">Codify</h1>

<p align="center">
  <b>The ultimate installation tool.</b><br>
  Install packages, apps, settings and whole setups on macOS and Linux with one command.
</p>

<p align="center">
  <a href="https://codifycli.com">Website</a> •
  <a href="https://codifycli.com/docs">Docs</a> •
  <a href="https://codifycli.com/templates">Templates</a> •
  <a href="https://discord.com/invite/PfUYbb4GSM">Discord</a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/codify"><img src="https://img.shields.io/npm/v/codify.svg" alt="npm"></a>
  <a href="https://github.com/codifycli/codify/actions/workflows/run-unit-tests.yaml"><img src="https://github.com/codifycli/codify/actions/workflows/run-unit-tests.yaml/badge.svg" alt="Unit tests"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-Apache%202.0-blue.svg" alt="License"></a>
</p>

<p align="center">
  <img src=".github/assets/install.gif" alt="codify install @codify/nodejs-full asks a few questions, shows the plan and installs Node.js and Claude Code" width="800">
</p>

## Install

```sh
/bin/bash -c "$(curl -fsSL https://releases.codifycli.com/install.sh)"
```

Or run `npm install -g codify` if you already have Node.js. Prefer an app? [Codify Desktop](https://codifycli.com/desktop) runs on macOS, Linux and Windows. The [installation guide](https://codifycli.com/docs/installation) has every other option.

## What you can do

**Install anything.** Codify installs each tool the way its developers recommend, usually Homebrew or apt, and shows you the plan before running anything.

```sh
codify install git nvm
```

**Browse the registry.** `codify browse` searches every [template](https://codifycli.com/templates) and [resource](https://codifycli.com/resources) for your OS. Templates are complete setups, like a Node.js workstation or a website you deploy to a provider of your choice.

<img src=".github/assets/browse.gif" alt="codify browse searching for postgres and picking pgcli" width="800">

**Ask the agent.** Describe what you want in plain words. The agent writes the change, plans it against your machine and waits for your approval. You can also connect Codify to Claude, Codex or Cursor through its [MCP server](https://codifycli.com/docs/user-guide/mcp).

```sh
codify prompt "add an alias ll for ls -la"
```

<img src=".github/assets/prompt.gif" alt="codify prompt adding an ll alias after approval" width="800">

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

<img src=".github/assets/desktop.png" alt="Codify Desktop home screen with templates" width="800">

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
