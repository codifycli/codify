# project

A Codify config is a list of blocks. Most of them are resources (a tool to install, a setting to change), but a few are read by the Codify CLI itself. `project` is one of those: it describes the config as a whole instead of something on your machine.

You only need it to add a description, note the Codify version the config was written for, or load plugins other than the default one. A config works fine without it.

## How it works

Put one `project` block in the config, usually first:

```json
[
  {
    "type": "project",
    "description": "My React development machine",
    "version": "1.3.0",
    "plugins": {
      "my-plugin": "^1.0.0",
      "local-plugin": "./plugins/local-plugin.js"
    }
  },
  { "type": "nvm", "nodeVersions": ["lts"], "global": "lts" }
]
```

`plugins` maps a plugin name to a version range from the plugin registry, or to the path of a local `.js` or `.ts` file (handy while writing a plugin). The default plugin, which has every resource on this site, is always loaded, so you don't list it.

The block is never sent to a plugin and nothing is installed for it.

## Notes

- A config can only have one `project` block.
- Templates can't declare plugins. A [template](https://codifycli.com/resources/template) can only use the resources of the default plugin.
