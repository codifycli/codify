# template

A template is a published Codify config that someone else wrote and maintains, like a starter kit for a Node.js machine or an Astro blog. You can browse them at [codifycli.com/templates](https://codifycli.com/templates).

The `template` block includes one in your config. Its resources are added where the block is, as if you had written them yourself, and you get updates when the template is republished.

## How it works

Codify downloads the template when you run `codify plan`, `apply` or `destroy`, and puts its resources in place of the block:

```json
[
  { "type": "template", "source": "@codify/react-essentials" },
  {
    "type": "template",
    "name": "website",
    "source": "@codify/basic-website",
    "version": "1.2.0",
    "variables": { "siteType": "blog", "projectDirectory": "~/projects/blog" }
  }
]
```

`source` is a registry name (`@profile/name`, or a bare name for official `@codify` templates) or the id of a setup on your Codify dashboard. Without `version` you always get the latest published version.

Templates can ask questions through [variables](https://codifycli.com/resources/variable). Values you pass in `variables` aren't asked; the rest are asked when you run the config, with your last answers filled in.

When a template and your config both declare the same resource, they are merged: your values win, lists are combined, and a conflicting value shows up as a warning in the plan.

`dependsOn`, `os`, `distro` and `when` on the block apply to every resource of the template. Other resources can wait for the whole template with `"dependsOn": ["template.website"]`.

## Leaving parts out

When a template does almost what you want, leave out the parts you don't want with `exclude` instead of copying the template. You keep getting its updates:

```json
[
  {
    "type": "template",
    "source": "@codify/github",
    "exclude": ["ssh-config", "ssh-add"]
  }
]
```

Each entry is a resource type (`ssh-add` leaves out every `ssh-add` of the template), a `type.name` for one of them (`ssh-add.macos`) or `notice.<name>` for a notice. It reaches into the templates the template includes too.

- If another resource of the template needs one you left out (`github-cli-ssh-key` needs `github-cli-auth`), Codify stops and lists what else to leave out. Declare your own resource of that type instead and the template's resources use yours.
- Questions that only the left out resources needed aren't asked.
- An entry that matches nothing in the template is an error, so a typo doesn't go unnoticed.
- When the template asks whether you want a part (a yes or no question like `cloneRepo`), answer it in `variables` instead: that's the path the template's author tested.

## Notes

- Before the first run, Codify asks you to approve resources from a template that run commands or change files your shell loads (actions, aliases, PATH entries and the like). `-y` doesn't approve them; `--auto-approve-all` does.
- Templates can include other templates. A template included twice is only added once.
- `codify install <template>` applies a template without writing a config, and `codify uninstall <template>` removes what it installs.
- `codify import` and `codify refresh` leave template blocks untouched.
