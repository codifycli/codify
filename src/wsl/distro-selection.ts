import { LinuxDistro } from '@codifycli/schemas';

import { type OsRelease, OsUtils } from '../utils/os-utils.js';
import type { DistroProbe, WslDistroEntry } from './wsl-exe.js';

/** The distro Codify installs when there is no usable one (the `wsl` resource's default) */
export const DEFAULT_NEW_DISTRO = 'Ubuntu';

const SUPPORTED_FAMILIES = [LinuxDistro.DEBIAN_BASED, LinuxDistro.RPM_BASED, LinuxDistro.ARCH_BASED];

export type DistroSelection = {
  /** The distro WSL resources go to */
  distro: string;
  /** It is installed already. False: the `wsl` resource creates it (the plan is optimistic for its resources) */
  exists: boolean;
  /** Its os-release, when it exists */
  osRelease?: OsRelease;
  /** Why it was picked when it isn't the default distro (shown as a plan warning) */
  reason?: string;
}

export class DistroNotUsableError extends Error {
  name = 'DistroNotUsableError';
}

/** Why a distro can't run Codify's Linux resources, or undefined when it can */
export function distroProblem(entry: WslDistroEntry, probe: DistroProbe | undefined): string | undefined {
  if (entry.version === 1) {
    return 'it runs on WSL 1, which Codify doesn\'t support (no systemd, no Docker). Convert it with `wsl --set-version ' + entry.name + ' 2`';
  }

  if (!probe) {
    return 'it didn\'t start';
  }

  if (!probe.hasBash) {
    return 'it has no bash (it isn\'t a full Linux distribution)';
  }

  const release = probe.osRelease;
  if (!release || !SUPPORTED_FAMILIES.some((family) => OsUtils.distroMatches(family, release))) {
    return `${probe.prettyName ?? release?.id ?? 'its distribution'} isn't Debian, Red Hat or Arch based`;
  }

  return undefined;
}

/**
 * Picks the distro for WSL resources (docs/windows-support.md, "Choosing the distro"):
 * 1. `windows.distro` of the project (or the `distribution` of a declared `wsl` resource), which must pass the check
 *    if it exists, or is created by the `wsl` resource if it doesn't.
 * 2. The default distro, if it passes.
 * 3. The first other distro that passes.
 * 4. None: a new Ubuntu.
 *
 * The check: WSL 2, bash, and a Debian, Red Hat or Arch based distribution. That rules out docker-desktop, Rancher
 * Desktop and podman machines without a list of names.
 */
export async function selectDistro(input: {
  configured?: string;
  distros: WslDistroEntry[];
  probe: (name: string) => Promise<DistroProbe | undefined>;
}): Promise<DistroSelection> {
  const { configured, distros, probe } = input;

  if (configured) {
    const entry = distros.find((d) => d.name.toLowerCase() === configured.toLowerCase());
    if (!entry) {
      return { distro: configured, exists: false };
    }

    const result = await probe(entry.name);
    const problem = distroProblem(entry, result);
    if (problem) {
      throw new DistroNotUsableError(`The WSL distro ${entry.name} can't be used: ${problem}.`);
    }

    return { distro: entry.name, exists: true, osRelease: result?.osRelease };
  }

  const ordered = [...distros.filter((d) => d.isDefault), ...distros.filter((d) => !d.isDefault)];
  const rejected: string[] = [];
  for (const entry of ordered) {
    // eslint-disable-next-line no-await-in-loop
    const result = await probe(entry.name);
    const problem = distroProblem(entry, result);
    if (!problem) {
      return {
        distro: entry.name,
        exists: true,
        osRelease: result?.osRelease,
        reason: entry.isDefault ? undefined : explain(entry.name, rejected),
      };
    }

    rejected.push(`${entry.name}${entry.isDefault ? ' (the default)' : ''}: ${problem}`);
  }

  // A distro named Ubuntu that can't be used (ex: WSL 1) can't be installed again
  if (distros.some((d) => d.name.toLowerCase() === DEFAULT_NEW_DISTRO.toLowerCase())) {
    throw new DistroNotUsableError(`No WSL distro can be used: ${rejected.join('; ')}. Fix one, or name a new one in the project block ({ "type": "project", "windows": { "distro": "Ubuntu-24.04" } }).`);
  }

  return {
    distro: DEFAULT_NEW_DISTRO,
    exists: false,
    reason: distros.length === 0 ? undefined : `${explain(DEFAULT_NEW_DISTRO, rejected)} ${DEFAULT_NEW_DISTRO} will be installed.`,
  };
}

function explain(picked: string, rejected: string[]): string {
  return rejected.length === 0
    ? `Using the WSL distro ${picked}.`
    : `Using the WSL distro ${picked} because ${rejected.join('; ')}.`;
}
