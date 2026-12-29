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
