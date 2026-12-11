import { LinuxDistro } from '@codifycli/schemas';
import { describe, expect, it } from 'vitest';

import { OsUtils } from './os-utils.js';

describe('OsUtils.supportsDistro', () => {
  it('matches distributions and families', () => {
    expect(OsUtils.supportsDistro([LinuxDistro.DEBIAN_BASED], LinuxDistro.UBUNTU)).toBe(true);
    expect(OsUtils.supportsDistro([LinuxDistro.RPM_BASED], LinuxDistro.FEDORA)).toBe(true);
    expect(OsUtils.supportsDistro([LinuxDistro.DEBIAN_BASED], LinuxDistro.FEDORA)).toBe(false);
    expect(OsUtils.supportsDistro([LinuxDistro.UBUNTU, LinuxDistro.MINT], LinuxDistro.MINT)).toBe(true);
    expect(OsUtils.supportsDistro([LinuxDistro.UBUNTU], LinuxDistro.ARCH)).toBe(false);
  });

  it('supports every distribution when none are declared or the current one is unknown', () => {
    expect(OsUtils.supportsDistro(undefined, LinuxDistro.ARCH)).toBe(true);
    expect(OsUtils.supportsDistro([], LinuxDistro.ARCH)).toBe(true);
    expect(OsUtils.supportsDistro([LinuxDistro.UBUNTU], undefined)).toBe(true);
  });
});
