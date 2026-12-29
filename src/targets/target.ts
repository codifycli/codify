import { OS, ResourceOs, type ResourceTarget } from '@codifycli/schemas';

export type { ResourceTarget } from '@codifycli/schemas';

export const WINDOWS_TARGET = 'windows' as const;
// The WSL distro Codify picked. A later step (the relay) resolves it to `wsl:<distro>`.
export const DEFAULT_WSL_TARGET = 'wsl' as const;
// The type of the resource that installs WSL and creates distros (default plugin, Windows only)
export const WSL_RESOURCE_TYPE = 'wsl';

const TARGET_PATTERN = /^(windows|wsl(:[\w.-]+)?)$/u;

export function isTarget(value: unknown): value is ResourceTarget {
  return typeof value === 'string' && TARGET_PATTERN.test(value);
}

export function isWslTarget(target: ResourceTarget | undefined): boolean {
  return target === DEFAULT_WSL_TARGET || (target?.startsWith(`${DEFAULT_WSL_TARGET}:`) ?? false);
}

/** The distro of a `wsl:<distro>` target. Undefined for `wsl` (not picked yet) and `windows`. */
export function wslDistroOf(target: ResourceTarget | undefined): string | undefined {
  return target?.startsWith(`${DEFAULT_WSL_TARGET}:`) ? target.slice(DEFAULT_WSL_TARGET.length + 1) : undefined;
}

/** The OS resources of a target see (their `os` filters, the definition's operatingSystems) */
export function targetOs(target: ResourceTarget): ResourceOs {
  return target === WINDOWS_TARGET ? ResourceOs.WINDOWS : ResourceOs.LINUX;
}

export function targetNodeOs(target: ResourceTarget): OS {
  return target === WINDOWS_TARGET ? OS.Windows : OS.Linux;
}

/**
 * The key of a resource: its id, prefixed with its target when it has one (`windows:git`, `wsl:git`). Resources only
 * have a target when the CLI runs on Windows, so elsewhere the key is the id.
 */
export function resourceKey(id: string, target: ResourceTarget | undefined): string {
  return target ? `${target}:${id}` : id;
}

/**
 * A dependsOn reference with an optional target qualifier: `windows:git`, `wsl:git`, `wsl:Ubuntu-24.04:git`. Ids,
 * types, names and template references never contain a colon, so anything before the last colon is the qualifier.
 */
export type QualifiedReference = {
  target?: ResourceTarget;
  ref: string;
}

export function parseQualifiedReference(reference: string): QualifiedReference {
  const index = reference.lastIndexOf(':');
  if (index === -1) {
    return { ref: reference };
  }

  const qualifier = reference.slice(0, index);
  if (!isTarget(qualifier)) {
    return { ref: reference };
  }

  return { ref: reference.slice(index + 1), target: qualifier };
}

/**
 * Whether a resource's target is the one a reference names. `wsl:` names every WSL target while the distro isn't known
 * (the default distro resolves to a name later); `wsl:<distro>:` only that distro.
 */
export function isTargetMatchingQualifier(target: ResourceTarget | undefined, qualifier: ResourceTarget): boolean {
  if (qualifier === DEFAULT_WSL_TARGET) {
    return isWslTarget(target);
  }

  return target === qualifier;
}

// Distros the apply creates (the `wsl` resource): their resources are planned optimistically
const newDistros = new Set<string>();

/** A distro that doesn't exist yet (shown as "Ubuntu (new)"), or that exists again (`isNew` false) */
export function markNewDistro(distro: string, isNew = true): void {
  if (isNew) {
    newDistros.add(distro);
  } else {
    newDistros.delete(distro);
  }
}

export function isNewDistro(distro: string | undefined): boolean {
  return distro !== undefined && newDistros.has(distro);
}

/**
 * How a target is shown in the plan: "Windows", "Ubuntu (WSL)", "Ubuntu (new)" for a distro the apply creates, or
 * "WSL" while the distro isn't known
 */
export function targetLabel(target: ResourceTarget | undefined): string {
  if (!target) {
    return 'This machine';
  }

  if (target === WINDOWS_TARGET) {
    return 'Windows';
  }

  const distro = wslDistroOf(target);
  if (!distro) {
    return 'WSL';
  }

  return isNewDistro(distro) ? `${distro} (new)` : `${distro} (WSL)`;
}

/** Windows first, then the WSL targets (the default distro first, then by name) */
export function compareTargets(a: ResourceTarget | undefined, b: ResourceTarget | undefined): number {
  const rank = (t: ResourceTarget | undefined) => (t === WINDOWS_TARGET ? 0 : t === DEFAULT_WSL_TARGET ? 1 : t ? 2 : 3);
  return rank(a) - rank(b) || (a ?? '').localeCompare(b ?? '');
}
