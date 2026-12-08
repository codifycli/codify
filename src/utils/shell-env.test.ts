import { describe, expect, it } from 'vitest';

import { CODIFY_SHELL_ENV, shellEnv } from './shell-env.js';

describe('shellEnv', () => {
  it('drops what npm run added', () => {
    const env = shellEnv({
      HOME: '/Users/me',
      INIT_CWD: '/Users/me/codify',
      NPM_CONFIG_REGISTRY: 'https://registry.example.com',
      PATH: '/usr/bin',
      npm_config_prefix: '/opt/homebrew',
      npm_lifecycle_event: 'start:dev',
      npm_package_name: 'codify',
    });

    expect(env).toEqual({
      ...CODIFY_SHELL_ENV,
      HOME: '/Users/me',
      // Set by the user, not by npm (npm's own are lowercase)
      NPM_CONFIG_REGISTRY: 'https://registry.example.com',
      PATH: '/usr/bin',
    });
  });

  it('keeps npm variables when the CLI is not an npm script', () => {
    const env = shellEnv({ PATH: '/usr/bin', npm_config_prefix: '/opt/homebrew' });
    expect(env).toEqual({ ...CODIFY_SHELL_ENV, PATH: '/usr/bin', npm_config_prefix: '/opt/homebrew' });
  });
});
