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

## Notes

- Before the first run, Codify asks you to approve resources from a template that run commands or change files your shell loads (actions, aliases, PATH entries and the like). `-y` doesn't approve them; `--auto-approve-all` does.
- Templates can include other templates. A template included twice is only added once.
- `codify install <template>` applies a template without writing a config, and `codify uninstall <template>` removes what it installs.
- `codify import` and `codify refresh` leave template blocks untouched.
