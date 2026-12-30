import type { ResourceConfig } from '../entities/resource-config.js';

/**
 * Parameters that plugins renamed because a core field took their name. A config written before the rename still
 * works: the old name is moved to the new one before the config is validated, and the plan asks to rename it.
 *
 * `target` became a core field with Windows support (`windows`, `wsl`, `wsl:<distro>`), so symlink's `target` (the
 * file the link points to) is now `source`. A symlink's `target` that isn't a valid target value is the old parameter.
 */
const TARGET_VALUE = /^(windows|wsl(:[\w.-]+)?)$/;

export interface RenamedParameter {
  from: string;
  to: string;
}

interface Rename extends RenamedParameter {
  type: string;
  isOldValue: (value: unknown) => boolean;
}

const RENAMES: Rename[] = [
  { type: 'symlink', from: 'target', to: 'source', isOldValue: (value) => typeof value === 'string' && !TARGET_VALUE.test(value) },
];

/** Moves renamed parameters in place and returns the renames that were applied. */
export function migrateRenamedParameters(config: Record<string, unknown>): RenamedParameter[] {
  const applied: RenamedParameter[] = [];
  for (const rename of RENAMES) {
    if (config.type !== rename.type || !(rename.from in config) || rename.to in config) {
      continue;
    }

    if (!rename.isOldValue(config[rename.from])) {
      continue;
    }

    config[rename.to] = config[rename.from];
    delete config[rename.from];
    applied.push({ from: rename.from, to: rename.to });
  }

  return applied;
}

/**
 * Gives a plugin from before the rename the old name again: a released or pinned version may only know `target`. Runs
 * once the plugins are started, only for resources whose config used the old name. `parametersOf` gives the parameters
 * in the plugin's schema (undefined when it isn't known).
 */
export async function useNamesOfPlugin(
  resources: ResourceConfig[],
  parametersOf: (type: string) => Promise<Record<string, unknown> | undefined>,
): Promise<void> {
  for (const resource of resources.filter((r) => r.renamedParameters.length > 0)) {
    // eslint-disable-next-line no-await-in-loop
    const known = await parametersOf(resource.type);
    if (!known) continue;

    resource.renamedParameters = resource.renamedParameters.filter(({ from, to }) => {
      if (to in known || !(from in known)) return true;

      resource.parameters[from] = resource.parameters[to];
      delete resource.parameters[to];
      if (resource.sensitiveParameterKeys.delete(to)) resource.sensitiveParameterKeys.add(from);
      return false;
    });
  }
}
