import { LinuxDistro } from '@codifycli/schemas';
import { describe, expect, it } from 'vitest';

import { OsUtils, parseOsRelease } from './os-utils.js';

const distro = (id: string, idLike: string[] = []) => ({ id, idLike });

describe('OsUtils.supportsDistro', () => {
  it('matches distributions and families', () => {
    expect(OsUtils.supportsDistro([LinuxDistro.DEBIAN_BASED], distro('ubuntu'))).toBe(true);
    expect(OsUtils.supportsDistro([LinuxDistro.RPM_BASED], distro('fedora'))).toBe(true);
    expect(OsUtils.supportsDistro([LinuxDistro.ARCH_BASED], distro('manjaro'))).toBe(true);
    expect(OsUtils.supportsDistro([LinuxDistro.DEBIAN_BASED], distro('fedora'))).toBe(false);
    expect(OsUtils.supportsDistro([LinuxDistro.UBUNTU, LinuxDistro.MINT], distro('linuxmint'))).toBe(true);
    expect(OsUtils.supportsDistro([LinuxDistro.UBUNTU], distro('arch'))).toBe(false);
  });

  it('puts derivatives the schemas don\'t list in their family through ID_LIKE', () => {
    expect(OsUtils.supportsDistro([LinuxDistro.ARCH_BASED], distro('artix', ['arch']))).toBe(true);
    expect(OsUtils.supportsDistro([LinuxDistro.RPM_BASED], distro('rocky', ['rhel', 'centos', 'fedora']))).toBe(true);
    expect(OsUtils.supportsDistro([LinuxDistro.UBUNTU], distro('zorin', ['ubuntu', 'debian']))).toBe(false);
  });

  it('supports every distribution when none are declared or the current one can\'t be read', () => {
    expect(OsUtils.supportsDistro(undefined, distro('arch'))).toBe(true);
    expect(OsUtils.supportsDistro([], distro('arch'))).toBe(true);
    expect(OsUtils.supportsDistro([LinuxDistro.UBUNTU], undefined)).toBe(true);
    expect(OsUtils.supportsDistro([LinuxDistro.UBUNTU], { idLike: [] })).toBe(true);
  });
});

describe('parseOsRelease', () => {
  it('reads ID and ID_LIKE, quoted or not', () => {
    expect(parseOsRelease('NAME="EndeavourOS"\nID="endeavouros"\nID_LIKE="arch"\n')).toEqual({ id: 'endeavouros', idLike: ['arch'] });
    expect(parseOsRelease('ID=linuxmint\nID_LIKE="ubuntu debian"\nVERSION_ID=22\n')).toEqual({ id: 'linuxmint', idLike: ['ubuntu', 'debian'] });
  });
});
