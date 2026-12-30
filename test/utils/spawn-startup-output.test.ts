import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { spawnSafe } from '../../src/utils/spawn.js';

// The CLI runs the sudo and stdin commands of plugins itself: what the shell prints on startup must not get into them
// Unix shells only: on Windows commands run in PowerShell without a profile
describe.skipIf(process.platform === 'win32')('spawn with a shell that prints on startup', () => {
  let home: string;
  const env = { HOME: process.env.HOME, SHELL: process.env.SHELL };

  beforeAll(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), 'codify-startup-'));
    await fs.writeFile(path.join(home, '.bashrc'), 'echo "Welcome back!"\necho "It is $(date +%s%N)"\n');
    process.env.HOME = home;
    process.env.SHELL = '/bin/bash';
  });

  afterAll(async () => {
    process.env.HOME = env.HOME;
    process.env.SHELL = env.SHELL;
    await fs.rm(home, { force: true, recursive: true });
  });

  it('returns only the output of interactive commands', async () => {
    const result = await spawnSafe('echo 3.12.1', { interactive: true });
    expect(result).toMatchObject({ status: 'success', data: '3.12.1' });
  });

  it('returns only the output of commands run as root', { skip: process.getuid?.() !== 0 }, async () => {
    const result = await spawnSafe('echo as-root', { interactive: true, requiresRoot: true });
    expect(result).toMatchObject({ status: 'success', data: 'as-root' });
  });
});
