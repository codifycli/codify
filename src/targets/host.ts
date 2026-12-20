import { ResourceOs } from '@codifycli/schemas';

import { type OsRelease, OsUtils } from '../utils/os-utils.js';
import { isWslTarget, type ResourceTarget } from './target.js';

/**
 * Where the CLI runs, for target resolution. Injectable so tests can simulate a Windows host (the CLI doesn't run on
 * Windows yet).
 *
 * `osReleaseOf` gives the os-release of a WSL target's distro. Until the relay can read it (a later change), WSL
 * distros are unknown here: distro filters and the definitions' linuxDistros are not checked for WSL resources.
 */
export type HostEnvironment = {
  os(): ResourceOs;
  isWindows(): boolean;
  osReleaseOf(target: ResourceTarget): Promise<OsRelease | undefined>;
}

const localHost: HostEnvironment = {
  os: () => OsUtils.getOs(),
  isWindows: () => OsUtils.isWindows(),
  async osReleaseOf(target) {
    // TODO(wsl relay): ask the relay of the target's distro for its os-release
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
    return current.osReleaseOf(target);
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
