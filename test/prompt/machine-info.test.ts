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
