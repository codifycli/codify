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

/** What a target's plugins need from the PluginManager that asks for them */
export type TargetPluginsContext = {
  /** How the plugin was declared: a registry version (latest, beta, 1.2.3) or a file path on this machine */
  pluginSpec(pluginName: string): string | undefined;
  /** The plugin this CLI started on its own machine (the optimistic plan uses its schemas) */
  localPlugin(pluginName: string): IPlugin | undefined;
  secureMode: boolean;
  verbosityLevel: number;
}

export type TargetPluginsFactory = (target: ResourceTarget, context: TargetPluginsContext) => TargetPlugins;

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
    super(`Resources in ${target} can't be applied: Codify couldn't reach WSL from Windows.`);
  }
}
