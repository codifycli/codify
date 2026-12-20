import { ResourceOperation, type ResourceTarget } from '@codifycli/schemas';

import { ctx, SubProcessName } from '../events/context.js';
import type { ResourcePlan } from '../entities/plan.js';
import type { Project } from '../entities/project.js';
import type { AfterResourceApplied, PluginManager } from '../plugins/plugin-manager.js';
import { Host } from '../targets/host.js';
import {
  DEFAULT_WSL_TARGET,
  isWslTarget,
  markNewDistro,
  WINDOWS_TARGET,
  WSL_RESOURCE_TYPE,
  wslDistroOf,
} from '../targets/target.js';
import type { Reporter } from '../ui/reporters/reporter.js';
import type { OsRelease } from '../utils/os-utils.js';
import { SudoUtils } from '../utils/sudo.js';
import { DEFAULT_NEW_DISTRO, DistroNotUsableError, distroProblem, selectDistro } from './distro-selection.js';
import { OptimisticTargetPlugins } from './optimistic-plugins.js';
import { type DistroProbe, listDistros, probeDistro, type WslDistroEntry } from './wsl-exe.js';
import { type RelayConnector, WslTargetPlugins, wslRelayConnector } from './wsl-target-plugins.js';

export type WslSessionDeps = {
  listDistros(): Promise<WslDistroEntry[]>;
  probeDistro(name: string): Promise<DistroProbe | undefined>;
  connector: RelayConnector;
}

/**
 * WSL for one run on a Windows host (docs/windows-support.md, sections 2 and 4): picks the distro, names the targets
 * after it, gives the PluginManager the plugins of each distro (the relay, or optimistic plugins for a distro the apply
 * creates) and plans a new distro for real once the `wsl` resource created it.
 */
export class WslSession {
  private constructor(
    private readonly project: Project,
    private readonly pluginManager: PluginManager,
    private readonly reporter: Reporter,
    private readonly deps: WslSessionDeps,
    private readonly newDistros: Set<string>,
    private readonly releases: Map<string, OsRelease | undefined>,
  ) {}

  /**
   * Runs once the targets are resolved, before the os and distro filters. Nothing happens off Windows or without WSL
   * resources.
   */
  static async prepare(
    project: Project,
    pluginManager: PluginManager,
    reporter: Reporter,
    deps?: Partial<WslSessionDeps>,
  ): Promise<null | WslSession> {
    if (!Host.isWindows() || !project.resourceConfigs.some((r) => isWslTarget(r.target))) {
      return null;
    }

    const allDeps: WslSessionDeps = {
      connector: deps?.connector ?? wslRelayConnector((message) => reporter.promptConfirmation(message)),
      listDistros: deps?.listDistros ?? listDistros,
      probeDistro: deps?.probeDistro ?? probeDistro,
    };

    ctx.subprocessStarted(SubProcessName.FIND_WSL_DISTRO);
    const distros = await allDeps.listDistros();
    const selection = await selectDistro({
      configured: project.projectConfig?.windows?.distro ?? declaredDistribution(project),
      distros,
      probe: allDeps.probeDistro,
    });
    ctx.subprocessFinished(SubProcessName.FIND_WSL_DISTRO);

    project.useWslDistro(selection);
    const releases = new Map<string, OsRelease | undefined>([[selection.distro, selection.osRelease]]);
    const newDistros = new Set<string>(selection.exists ? [] : [selection.distro]);

    // Distros named by resources (wsl:<distro>)
    const named = new Set(project.resourceConfigs.map((r) => wslDistroOf(r.target)).filter((d): d is string => Boolean(d)));
    for (const distro of named) {
      if (releases.has(distro)) continue;

      const entry = distros.find((d) => d.name.toLowerCase() === distro.toLowerCase());
      if (!entry) {
        if (!declaredDistributions(project).has(distro.toLowerCase())) {
          throw new DistroNotUsableError(`The WSL distro ${distro} doesn't exist. Add a wsl resource that installs it ({ "type": "wsl", "distribution": "${distro}" }).`);
        }

        newDistros.add(distro);
        releases.set(distro, undefined);
        continue;
      }

      // eslint-disable-next-line no-await-in-loop
      const probe = await allDeps.probeDistro(entry.name);
      const problem = distroProblem(entry, probe);
      if (problem) {
        throw new DistroNotUsableError(`The WSL distro ${entry.name} can't be used: ${problem}.`);
      }

      releases.set(distro, probe?.osRelease);
    }

    for (const distro of newDistros) markNewDistro(distro);
    Host.provideWslOsRelease((target) => releases.get(wslDistroOf(target) ?? ''));

    const session = new WslSession(project, pluginManager, reporter, allDeps, newDistros, releases);
    pluginManager.setTargetPluginsFactory((target, context) => {
      const distro = wslDistroOf(target) ?? selection.distro;
      return session.newDistros.has(distro)
        ? new OptimisticTargetPlugins(distro, context)
        : new WslTargetPlugins(distro, context, allDeps.connector);
    });
    pluginManager.onResourceApplied(session.afterApplied);
    pluginManager.onDispose(() => {
      Host.provideWslOsRelease(undefined);
      SudoUtils.useRemoteValidator(undefined);
      for (const distro of newDistros) markNewDistro(distro, false);
    });

    return session;
  }

  /**
   * After the `wsl` resource created a distro: its resources were planned as creates without the relay. Plan them
   * for real now. Still all creates (the usual case): go on without asking. Otherwise show what differs and ask.
   */
  private readonly afterApplied: AfterResourceApplied = async (applied, run) => {
    if (applied.resourceType !== WSL_RESOURCE_TYPE || applied.target !== WINDOWS_TARGET) {
      return;
    }

    const config = this.project.findByKey(applied.key);
    const declared = config?.parameters.distribution;
    const distro = typeof declared === 'string' ? declared : DEFAULT_NEW_DISTRO;
    const match = [...this.newDistros].find((d) => d.toLowerCase() === distro.toLowerCase());
    if (!match) {
      return;
    }

    this.newDistros.delete(match);
    markNewDistro(match, false);
    this.releases.set(match, (await this.deps.probeDistro(match))?.osRelease);

    const target = `${DEFAULT_WSL_TARGET}:${match}` as ResourceTarget;
    this.pluginManager.resetTarget(target);
    const keys = run.remaining.filter((key) => this.project.findByKey(key)?.target === target);
    if (keys.length === 0) {
      return;
    }

    const replanned = await this.pluginManager.planResources(this.project, keys);
    const differs = replanned.filter((p) => p.operation !== ResourceOperation.CREATE);
    if (differs.length === 0 || run.autoApprove) {
      return { replaced: replanned };
    }

    await this.reporter.displayMessage(describeDifferences(match, differs));
    const agreed = await this.reporter.promptConfirmation(`Continue with the changes in ${match}?`);
    return agreed ? { replaced: replanned } : { skip: keys };
  };
}

function describeDifferences(distro: string, differs: ResourcePlan[]): string {
  const operations: Record<string, string> = {
    [ResourceOperation.DESTROY]: 'will be removed',
    [ResourceOperation.MODIFY]: 'will be changed',
    [ResourceOperation.NOOP]: 'is already there',
    [ResourceOperation.RECREATE]: 'will be recreated',
  };
  return [
    `${distro} already had some of what was planned as new:`,
    ...differs.map((p) => `  ${p.id} ${operations[p.operation] ?? p.operation}`),
  ].join('\n');
}

/** The distribution of the `wsl` resource declared in the config, when there is one */
function declaredDistribution(project: Project): string | undefined {
  const wsl = project.resourceConfigs.find((r) => r.type === WSL_RESOURCE_TYPE && r.target === WINDOWS_TARGET && r.requiredBy.length === 0);
  const distribution = wsl?.parameters.distribution;
  return typeof distribution === 'string' ? distribution : undefined;
}

function declaredDistributions(project: Project): Set<string> {
  return new Set(project.resourceConfigs
    .filter((r) => r.type === WSL_RESOURCE_TYPE && r.target === WINDOWS_TARGET)
    .map((r) => r.parameters.distribution)
    .filter((d): d is string => typeof d === 'string')
    .map((d) => d.toLowerCase()));
}
