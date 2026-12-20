import { OS, ResourceOs, type ResourceTarget } from '@codifycli/schemas';

import { DEFAULT_WSL_TARGET, isWslTarget, WINDOWS_TARGET } from './target.js';

export type TargetInput = {
  /** `target` declared on the resource */
  declared?: ResourceTarget;
  /**
   * The target of what brought the resource in: the resource that requires it (requiredBy), else the innermost
   * template declaration of its origin that has a target.
   */
  inherited?: ResourceTarget;
  /** The operatingSystems of the resource's definition. Undefined: every OS */
  operatingSystems?: OS[];
  /** The OS the CLI runs on */
  hostOs: ResourceOs;
}

/**
 * Where a resource goes. `include: false`: the resource doesn't apply here (like a resource whose `os` doesn't match).
 * `target` is only set on a Windows host; on macOS and Linux every included resource goes to this machine.
 */
export type TargetResolution = {
  include: boolean;
  target?: ResourceTarget;
}

/**
 * Resolves a resource's target (docs/windows-support.md, "Resolving a resource's target").
 *
 * On Windows the first rule that applies wins: the resource's own `target`, the target of what brought it in, `windows`
 * for definitions that only run on Windows, else `wsl` (the distro Codify picks, resolved to a name later).
 *
 * On macOS and Linux: `windows` resources are left out, `wsl` means this machine on Linux and is left out on macOS.
 */
export function resolveTarget(input: TargetInput): TargetResolution {
  const explicit = input.declared ?? input.inherited;

  if (input.hostOs !== ResourceOs.WINDOWS) {
    if (explicit === WINDOWS_TARGET) {
      return { include: false };
    }

    if (isWslTarget(explicit) && input.hostOs !== ResourceOs.LINUX) {
      return { include: false };
    }

    return { include: true };
  }

  if (explicit) {
    return { include: true, target: explicit };
  }

  return { include: true, target: isWindowsOnly(input.operatingSystems) ? WINDOWS_TARGET : DEFAULT_WSL_TARGET };
}

/** The target declared by the innermost template of an origin chain that declares one */
export function templateTarget(templates: Array<{ target?: ResourceTarget }>): ResourceTarget | undefined {
  for (let i = templates.length - 1; i >= 0; i--) {
    if (templates[i].target !== undefined) {
      return templates[i].target;
    }
  }

  return undefined;
}

function isWindowsOnly(operatingSystems: OS[] | undefined): boolean {
  return operatingSystems !== undefined
    && operatingSystems.length > 0
    && operatingSystems.every((o) => o === OS.Windows);
}
