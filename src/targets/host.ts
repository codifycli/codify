import { ResourceOs } from '@codifycli/schemas';

import { type OsRelease, OsUtils } from '../utils/os-utils.js';
import { isWslTarget, type ResourceTarget } from './target.js';

/**
 * Where the CLI runs, for target resolution. Injectable so tests can simulate a Windows host (the CLI doesn't run on
 * Windows yet).
 *
 * `osReleaseOf` gives the os-release of a WSL target's distro, read when the distro is picked
 * (`provideWslOsRelease`). A distro that doesn't exist yet has none: its distro filters and the definitions'
 * linuxDistros are not checked.
 */
export type HostEnvironment = {
  os(): ResourceOs;
  isWindows(): boolean;
  osReleaseOf(target: ResourceTarget): Promise<OsRelease | undefined>;
}

// The os-release of the WSL distros, read when the distro is picked (src/wsl/wsl-session.ts)
let wslOsRelease: ((target: ResourceTarget) => OsRelease | undefined) | undefined;

const localHost: HostEnvironment = {
  os: () => OsUtils.getOs(),
  isWindows: () => OsUtils.isWindows(),
  async osReleaseOf(target) {
    return isWslTarget(target) ? undefined : OsUtils.getOsRelease();
  },
};

let current: HostEnvironment = localHost;

export const Host = {
  os(): ResourceOs {
    return current.os();
  },

  isWindows(): boolean {
    return current.isWindows();
  },

  async osReleaseOf(target: ResourceTarget): Promise<OsRelease | undefined> {
    if (isWslTarget(target) && wslOsRelease) {
      return wslOsRelease(target);
    }

    return current.osReleaseOf(target);
  },

  /**
   * Where the os-release of WSL targets comes from (the WSL session reads each distro's when it picks the distro).
   * Undefined for a distro that doesn't exist yet: its distro filters are skipped. Undefined removes it.
   */
  provideWslOsRelease(provider: ((target: ResourceTarget) => OsRelease | undefined) | undefined): void {
    wslOsRelease = provider;
  },

  /** Replace the host (tests; the relay change provides the WSL distros' os-release). Null restores the real one. */
  use(host: HostEnvironment | undefined): void {
    current = host ?? localHost;
  },

  /** A host that reports another OS (tests) */
  simulate(os: ResourceOs, osRelease?: (target: ResourceTarget) => OsRelease | undefined): void {
    current = { os: () => os, isWindows: () => os === ResourceOs.WINDOWS, osReleaseOf: async (target) => osRelease?.(target) };
  },
};
