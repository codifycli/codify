import { Flags } from '@oclif/core';

import type { TargetKind } from '../parser/resolver.js';

/** --resource / --template: how the arguments of `codify install` / `codify uninstall` are read */
export const targetFlags = {
  'resource': Flags.boolean({
    char: 'r',
    description: 'Read every argument as a resource type (ex: codify install -r nvm pyenv).',
    exclusive: ['template'],
  }),
  'template': Flags.boolean({
    char: 't',
    description: 'Read the arguments as template names. Use this when a template has the same name as a resource type.',
    exclusive: ['resource'],
  }),
};

/**
 * The positional arguments of `codify install` and how to read them. The command is not strict (any number of
 * resource types), so the arguments come from the raw tokens.
 */
export function parseTargets(
  flags: { path?: string; resource?: boolean; template?: boolean },
  raw: Array<{ input: string; type: string }>,
  command = 'install',
): { targetKind?: TargetKind; targets: string[] } {
  if (flags.path) {
    throw new Error(`--path is for codify files (ex: codify apply --path ~/setup). codify ${command} takes resource types and templates.`);
  }

  const targets = raw.filter((token) => token.type === 'arg').map((token) => token.input);

  const targetKind: TargetKind | undefined = flags.resource ? 'resource' : (flags.template ? 'template' : undefined);
  if (targetKind && targets.length === 0) {
    throw new Error(`--${targetKind} needs at least one ${targetKind === 'resource' ? 'resource type' : 'template name'}. Ex: codify ${command} --${targetKind} nvm`);
  }

  return { targetKind, targets };
}

/**
 * The codify file of `codify apply`, `codify plan` and `codify destroy`: the argument or --path (not both). Undefined
 * means the current directory.
 */
export function fileArgument(flags: { path?: string }, file: string | undefined): string | undefined {
  if (file && flags.path) {
    throw new Error('Pass the codify file either as an argument or with --path, not both.');
  }

  return file ?? flags.path;
}
