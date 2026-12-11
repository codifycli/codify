# notice

Setting up a machine often ends with a few things to do by hand: open the project, sign in somewhere, restart the terminal. A notice is a message your config shows the person running it, so they don't have to go looking for the README.

The `notice` block holds the message and decides when it is shown: with the plan, before anything changes, or after the apply.

## How it works

```json
[
  { "type": "template", "name": "website", "source": "@codify/basic-website" },
  {
    "type": "notice",
    "title": "Start your blog",
    "level": "success",
    "message": "1. `cd ~/projects/blog`\n2. Run `pnpm dev`\n3. Open http://localhost:4321",
    "dependsOn": ["template.website"]
  }
]
```

By default (`stage: apply`, `show: onChange`) the notice appears after the apply, only when one of its resources changed and none of them failed. So it shows on the first run and stays quiet on later runs where nothing happened. `show: always` also shows it when nothing changed. `stage: plan` shows it with the plan, before you confirm, which suits warnings.

The resources a notice is about are its `dependsOn`. Without one, it's the resources of the template it's declared in, or every resource of the config.

`level` is `info` (the default), `warning` or `success`, and changes the color. `message` and `title` can use [variables](https://codifycli.com/resources/variable) with `${{ name }}`, and `when`, `os` and `distro` work like on resources.

## Notes

- Notices are never sent to a plugin and change nothing on the machine.
- `codify destroy` doesn't show notices.
- Sensitive variables can't be used in a notice, since the message is printed.
