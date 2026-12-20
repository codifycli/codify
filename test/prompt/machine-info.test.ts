import os from 'node:os';
import { describe, expect, it } from 'vitest';

import { parseOsRelease, readMachineInfo } from '../../src/prompt/machine-info.js';

describe('machine info', () => {
  it('parses os-release', () => {
    expect(parseOsRelease('NAME="Ubuntu"\nVERSION_ID="24.04"\nID=ubuntu\nPRETTY_NAME="Ubuntu 24.04.1 LTS"\n# comment\n'))
      .toEqual({ ID: 'ubuntu', NAME: 'Ubuntu', PRETTY_NAME: 'Ubuntu 24.04.1 LTS', VERSION_ID: '24.04' });
    expect(parseOsRelease("ID='fedora'")).toEqual({ ID: 'fedora' });
  });

  it('describes this machine', async () => {
    const info = await readMachineInfo();
    expect(info.arch).toBe(os.arch());
    expect(info.os).toBe({ Darwin: 'macOS', Linux: 'linux', Windows_NT: 'windows' }[os.type()] ?? os.type());
  });
});

describe('WSL on Windows machines', () => {
  it('says whether WSL has a distribution and which one Codify would use', async () => {
    const { WslExe } = await import('../../src/wsl/wsl-exe.js');
    const { wslInfo } = await import('../../src/prompt/machine-info.js');
    try {
      WslExe.use(async (args) => args[0] === '--list'
        ? { code: 0, stderr: '', stdout: '  NAME   STATE   VERSION\n* docker-desktop  Running  2\n  Debian  Stopped  2\n' }
        : { code: 0, stderr: '', stdout: args[1] === 'Debian' ? 'ID=debian\n__CODIFY_BASH__\n/bin/bash\n' : 'ID=docker\n__CODIFY_BASH__\n' });
      await expect(wslInfo()).resolves.toEqual({ wslDistro: 'Debian', wslInstalled: true });

      WslExe.use(async () => ({ code: 1, stderr: 'WSL is not installed', stdout: '' }));
      await expect(wslInfo()).resolves.toEqual({ wslInstalled: false });
    } finally {
      WslExe.use(undefined);
    }
  });
});
