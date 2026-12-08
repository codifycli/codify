/**
 * Environment variables added to every shell Codify starts (the shell check, commands run by the CLI and plugins).
 *
 * Codify starts interactive shells in a pty, so rc files behave as they would in a terminal. Some of them stop
 * for input or print output when they think a person is there:
 * - oh-my-zsh checks for updates on startup (every 13 days by default). The default `prompt` mode asks
 *   "[oh-my-zsh] Would you like to update? [Y/n]" and waits for a key, so the shell never finishes. In `auto` mode it
 *   prints the update log. `DISABLE_AUTO_UPDATE=true` turns the check off, unless the rc file sets
 *   `zstyle ':omz:update' mode` itself (that setting wins over the variable).
 */
export const CODIFY_SHELL_ENV: Record<string, string> = {
  DISABLE_AUTO_UPDATE: 'true',
};

/**
 * The environment for the shells and plugins Codify starts: the CLI's own, without what `npm run` added (when the CLI
 * runs as an npm script, ex: `npm run start:dev`), plus {@link CODIFY_SHELL_ENV}.
 *
 * npm gives its scripts `npm_config_*` (always `npm_config_prefix`), `npm_package_*`, `npm_lifecycle_*` and
 * `INIT_CWD`. A terminal has none of them, and rc files react to them: nvm prints "nvm is not compatible with the
 * "npm_config_prefix" environment variable" on every shell start, which fails the shell check and the plugin commands
 * that parse shell output.
 */
export function shellEnv(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const isNpmScript = env.npm_lifecycle_event !== undefined;
  const entries = Object.entries(env)
    .filter((entry): entry is [string, string] => entry[1] !== undefined)
    .filter(([key]) => !isNpmScript || !(key === 'INIT_CWD' || key.startsWith('npm_')));

  return { ...Object.fromEntries(entries), ...CODIFY_SHELL_ENV };
}
