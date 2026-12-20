import { type ResourceTarget } from '@codifycli/schemas';

import { WINDOWS_TARGET } from '../targets/target.js';
import { type IPlugin } from './plugin.js';

/**
 * The plugins that apply the resources of one target that isn't the machine the CLI runs on: a WSL distro, from a
 * Windows host. The WSL relay implements it (docs/windows-support.md, section 2): its plugins are default plugins
 * running inside the distro, reached through `codify relay`, with the same messages as local plugins.
 *
 * The PluginManager asks for a target's plugins the first time a resource of that target is validated, planned,
 * matched or applied, and disposes them with its own plugins.
 */
export type TargetPlugins = {
  /** The plugin named `pluginName` (ex: default) running in the target, started on first use */
  get(pluginName: string): Promise<IPlugin>;
  /** Stops the target's plugins (and the relay) */
  dispose(): void;
}

export type TargetPluginsFactory = (target: ResourceTarget) => TargetPlugins;

/**
 * Whether a target's resources are applied by the plugins the CLI started itself: everything off Windows (no target),
 * and the `windows` target on a Windows host.
 */
export function isLocalTarget(target: ResourceTarget | undefined): boolean {
  return target === undefined || target === WINDOWS_TARGET;
}

export class TargetNotAvailableError extends Error {
  name = 'TargetNotAvailableError';

  constructor(target: ResourceTarget) {
    super(`Resources in ${target} can't be applied yet: Codify can't reach WSL from Windows in this version.`);
  }
}
