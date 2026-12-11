# variable

A variable is a question your config asks when it runs, like "Where should the project be cloned?" or "Which package manager do you use?". It lets one config, or a published [template](https://codifycli.com/resources/template), work for people who want slightly different setups.

The `variable` block declares the question. The answer can be used in any resource parameter with `${{ name }}`, and can decide which resources are included with `when`.

## How it works

```json
[
  { "type": "variable", "name": "projectDirectory", "label": "Where should the project be cloned?", "default": "~/projects/my-app" },
  { "type": "variable", "name": "packageManager", "valueType": "enum", "options": ["npm", "pnpm"], "default": "pnpm" },
  { "type": "git-repository", "repository": "https://github.com/me/my-app.git", "directory": "${{ projectDirectory }}" },
  { "type": "pnpm", "when": { "packageManager": "pnpm" } }
]
```

`valueType` is `text` (the default), `number`, `boolean`, `enum` or `multiEnum`. A parameter that is only `${{ name }}` gets the typed value (a number, a boolean, a list); inside other text, the value is written as text. Write `$${{ name }}` to keep the characters as they are.

`when` takes variable names as keys. A value means equal (for `multiEnum`, includes), a list means one of, `{ "not": ... }` is the opposite, and `any` takes a list of conditions where one must match. A variable can have its own `when`; it is only asked when that matches.

Codify asks every variable each time the config runs. In a terminal, your answers from the last 3 days are filled in, so pressing Enter keeps them (change how long in `codify settings`). Pass `--var name=value` to skip the question, or `--var website.name=value` for a variable of a template named `website`.

## Notes

- `name` is what references and `--var` use, so it can't change without updating them. `label` and `description` are only shown when asking, so reword them freely.
- `sensitive: true` hides the value as it's typed and in the plan. Sensitive answers are never remembered.
- A `${{ name }}` without a variable block is still asked, as text, and the plan warns about it.
- Variables are scoped to their file: a template's variables don't clash with yours.
- For values saved on the Codify dashboard, use `${{ vars.user.NAME }}` or `${{ secrets.user.NAME }}` instead of a variable.
