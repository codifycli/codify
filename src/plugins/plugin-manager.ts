import {
  ApplyNoteRequestData,
  FindInstancesResponseData,
  ImportResponseData, ResourceDefinition,
  ResolveResponseData,
  ResourceJson,
  type ResourceTarget,
  ValidateResponseData,
} from '@codifycli/schemas';

import { InternalError, PluginError } from '../common/errors.js';
import { config } from '../config.js';
import { ApplyNote } from '../entities/apply-note.js';
import { ApplyResult, createApplyResult } from '../entities/apply-result.js';
import { Plan, ResourcePlan } from '../entities/plan.js';
import { Project } from '../entities/project.js';
import { ResourceConfig } from '../entities/resource-config.js';
import { ResourceInfo } from '../entities/resource-info.js';
import { Event, SubProcessName, SubprocessFinishStatus, ctx } from '../events/context.js';
import { groupBy } from '../utils/index.js';
import { registerKillListeners } from '../utils/register-kill-listeners.js';
import { type IPlugin, Plugin } from './plugin.js';
import { PluginResolver } from './resolver.js';
import { Settings } from '../settings/settings.js';
import { VerbosityLevel } from '../utils/verbosity-level.js';
import { commandOutputMonitor } from './command-output-monitor.js';
import { isLocalTarget, TargetNotAvailableError, type TargetPlugins, type TargetPluginsFactory } from './target-plugins.js';

/** A plugin asked for a restart during the apply (reboot_request): the apply stopped after that resource */
export type RebootRequest = {
  /** The resource that asked */
  resourceKey: string;
  resourceType?: string;
  reason?: string;
  /** The resources that were not applied because of it */
  notApplied: string[];
}

/**
 * Called after each resource applied successfully (in evaluation order). Can replace the plans of resources still to
 * apply (the WSL resources planned for real once their distro exists) or skip some (the user declined the changes).
 */
export type AfterResourceApplied = (applied: ResourcePlan, run: {
  autoApprove: boolean;
  plan: Plan;
  project: Project;
  /** Keys of the resources still to apply */
  remaining: string[];
}) => Promise<{ replaced?: ResourcePlan[]; skip?: string[] } | void>;

type PluginName = string;
type ResourceTypeId = string;
export type ResourceDefinitionMap = Map<ResourceTypeId, ResourceDefinition>;

const DEFAULT_PLUGINS = {
  'default': 'latest',
}

const BETA_DEFAULT_PLUGINS = {
  'default': 'beta',
}

export class PluginManager {

  private plugins = new Map<PluginName, Plugin>()
  private resourceToPluginMapping = new Map<string, string>()
  // Plugins whose commands never return what the shell prints on startup (plugin-core >= 3.1)
  private pluginsIgnoringStartupOutput = new Set<PluginName>()
  private pluginToResourceMapping = new Map<string, string[]>()
  private resourceDefinitions = new Map<string, ResourceDefinition>()
  // Plugins loaded from a file path (local development or a private plugin) instead of the registry
  private localPluginNames = new Set<string>()
  private unregisterKillListeners: (() => void) | null = null;
  // Plugins of the targets the CLI doesn't run on (WSL distros from Windows), see TargetPlugins
  private targetPluginsFactory: null | TargetPluginsFactory = null;
  private readonly targetPlugins = new Map<ResourceTarget, TargetPlugins>();
  // How each plugin was declared (name → version or path), passed to the targets' plugins
  private pluginSpecs: Record<string, string> = {};
  private secureMode = false;
  private verbosityLevel = 0;
  private readonly afterApplyHooks: AfterResourceApplied[] = [];
  // Run when the manager is disposed (ex: the WSL relays and the hooks of the WSL session)
  private readonly disposeHooks: Array<() => void> = [];

  /** How to reach the plugins of a WSL target (the WSL relay). Without one, WSL resources can't be planned or applied. */
  setTargetPluginsFactory(factory: null | TargetPluginsFactory): void {
    this.targetPluginsFactory = factory;
  }

  /**
   * Drops the plugins of a target so the next use asks the factory again (a WSL distro the apply just created: its
   * resources were planned without plugins, the relay can start now).
   */
  resetTarget(target: ResourceTarget): void {
    this.targetPlugins.get(target)?.dispose();
    this.targetPlugins.delete(target);
  }

  onResourceApplied(hook: AfterResourceApplied): void {
    this.afterApplyHooks.push(hook);
  }

  onDispose(hook: () => void): void {
    this.disposeHooks.push(hook);
  }

  async initialize(project: Project | null, secureMode = false, verbosityLevel = 0): Promise<ResourceDefinitionMap> {
    // The "Verbose" command output setting is --verbose on every run
    if (verbosityLevel === 0 && Settings.get('command-output') === 'verbose') verbosityLevel = 3;
    // The CLI decides what command output to show (CommandOutputMonitor): --verbose must reach it, not only the plugins
    VerbosityLevel.set(verbosityLevel);
    this.secureMode = secureMode;
    this.verbosityLevel = verbosityLevel;
    const plugins = await this.resolvePlugins(project);

    for (const plugin of plugins) {
      this.plugins.set(plugin.name, plugin)
    }

    this.unregisterKillListeners = registerKillListeners(() => {
      for (const plugin of plugins) {
        plugin.kill()
      }

      // The WSL relays: closing their stdin ends them and their plugins
      for (const targetPlugins of this.targetPlugins.values()) {
        targetPlugins.dispose();
      }
    });
    return this.initializePlugins(plugins, secureMode, verbosityLevel);
  }

  /**
   * Kill the plugin processes and remove this manager's exit listeners. Commands don't need this (the CLI exits),
   * but `codify prompt` plans and applies many times in one process.
   */
  dispose(): void {
    for (const plugin of this.plugins.values()) {
      plugin.kill();
    }

    this.plugins.clear();
    for (const targetPlugins of this.targetPlugins.values()) {
      targetPlugins.dispose();
    }

    this.targetPlugins.clear();
    for (const hook of this.disposeHooks.splice(0)) hook();
    this.unregisterKillListeners?.();
    this.unregisterKillListeners = null;
  }

  /**
   * Whether the type comes from the official registry plugin (`default`). Telemetry only reports these type names:
   * types of other plugins could reveal private tooling.
   */
  isOfficialResourceType(type: string): boolean {
    const pluginName = this.resourceToPluginMapping.get(type);
    return pluginName === 'default' && !this.localPluginNames.has(pluginName);
  }

  /** The version of the plugin that owns the type */
  getPluginVersion(type: string): string | undefined {
    const pluginName = this.resourceToPluginMapping.get(type);
    return pluginName ? this.plugins.get(pluginName)?.version : undefined;
  }

  async validate(project: Project): Promise<ValidateResponseData[]> {
    const { resourceConfigs } = project;
    // One request per plugin and target: each target has its own plugins
    const pluginGroupedResourceConfigs = groupBy(
      resourceConfigs,
      (item) => `${item.target ?? ''}|${this.resourceToPluginMapping.get(item.type)!}`
    );

    return Promise.all(
      Object.values(pluginGroupedResourceConfigs).map(async (configs) =>
        (await this.pluginFor(configs[0].type, configs[0].target)).validate(configs)
      )
    );
  }

  async getMultipleResourceInfo(typeIds: string[]): Promise<ResourceInfo[]> {
    return Promise.all(typeIds.map((type) => this.getResourceInfo(type)))
  }

  /**
   * The schema and details of a type. Without a target the plugins on this machine answer: they describe every type,
   * also the ones of other OSes, so WSL types are described without starting the relay.
   */
  async getResourceInfo(type: string, target?: ResourceTarget): Promise<ResourceInfo> {
    const plugin = await this.pluginFor(type, target);
    const result = await plugin.getResourceInfo(type);
    return ResourceInfo.fromResponseData(result, this.resourceDefinitions.get(type));
  }

  async match(resource: ResourceConfig, array: ResourceConfig[]): Promise<ResourceConfig | null> {
    const plugin = await this.pluginFor(resource.type, resource.target);
    const { match } = await plugin.match(resource, array);
    if (!match) {
      return null;
    }

    return ResourceConfig.fromJson(match);
  }


  /** Imports from the target's plugins (a WSL distro on Windows hosts), from this machine's without a target */
  async importResource(config: ResourceJson, autoImportAll = false, target?: ResourceTarget): Promise<ImportResponseData> {
    return (await this.pluginFor(config.core.type, target)).import(config, autoImportAll);
  }

  /**
   * Find every instance of a resource that currently exists on the system. This is discovery only (ex: used by destroy
   * to let the user pick which instance to remove) and is separate from import.
   */
  /** Suggestions from the plugin that owns `type` for one of its parameters. [] when there's no such plugin. */
  async suggest(type: string, parameter: string, query: string, parameters: Record<string, unknown>, target?: ResourceTarget): Promise<string[]> {
    try {
      const plugin = await this.pluginFor(type, target);
      return await plugin.suggest(type, parameter, query, parameters);
    } catch {
      return [];
    }
  }

  /**
   * Asks the plugin that owns a virtual resource (ResourceDefinition.virtual) which resources to plan in its place.
   * `declared`: the project's resources of its provider types.
   */
  async resolve(resource: ResourceConfig, intent: 'apply' | 'destroy', declared: ResourceConfig[]): Promise<ResolveResponseData> {
    const plugin = await this.pluginFor(resource.type, resource.target);
    return plugin.resolve({
      resource: resource.toJson(),
      intent,
      declared: declared.map((d) => d.toJson()),
    });
  }

  async findInstances(type: string, target?: ResourceTarget): Promise<FindInstancesResponseData> {
    return (await this.pluginFor(type, target)).findInstances(type);
  }

  async plan(project: Project): Promise<Plan> {
    return new Plan(await this.planResources(project, project.evaluationOrder!), project);
  }

  /**
   * Runs checks that the progress view previews like a plan's: the last commands started are shown under the spinner
   * (ex: the imports of codify init and codify import, which run in parallel).
   */
  async previewCommands<T>(run: () => Promise<T>): Promise<T> {
    const preview = commandOutputMonitor.watchCommands();
    try {
      return await run();
    } finally {
      preview.finish();
    }
  }

  /** Plans some resources of the project (ex: again, after their config changed) */
  async planResources(project: Project, ids: string[]): Promise<ResourcePlan[]> {
    // The progress view previews the commands the checks run
    return this.previewCommands(() => this.planAll(project, ids));
  }

  private planAll(project: Project, ids: string[]): Promise<ResourcePlan[]> {
    return Promise.all(
      ids.map(async (id) => {
        const planRequest = project.getPlanRequest(id)!;
        const { target } = project.findByKey(id) ?? {};

        const pluginName = this.resourceToPluginMapping.get(planRequest.core.type);
        if (!pluginName) {
          throw new InternalError(`Unable to determine plugin for validated resource: ${planRequest.core.type}`);
        }

        const resourcePlan = await (await this.pluginFor(planRequest.core.type, target)).plan(planRequest);
        resourcePlan.target = target;
        return resourcePlan;
      })
    )
  }

  async apply(project: Project, plan: Plan, options: { autoApprove?: boolean } = {}): Promise<ApplyResult> {
    const collectedErrors: PluginError[] = [];
    const skippedIds = new Set<string>();
    const succeededPlans: ResourcePlan[] = [];
    const collectedNotes: ApplyNote[] = [];
    const durations = new Map<string, number>();
    const applyStartedAt = Date.now();

    const noteListener = (_pluginName: string, data: ApplyNoteRequestData) => {
      collectedNotes.push({ message: data.message, resourceType: data.resourceType });
    };
    ctx.on(Event.APPLY_NOTE_REQUEST, noteListener);

    // A resource asks for a restart (ex: WSL needs one to be installed): the apply stops after it
    let rebootRequested: { reason?: string; resourceType?: string } | null = null;
    let reboot: RebootRequest | undefined;
    const rebootListener = (_pluginName: string, data: { reason?: string; resourceType?: string }) => {
      rebootRequested = data;
    };
    ctx.on(Event.REBOOT_REQUEST, rebootListener);

    const order = project.evaluationOrder ?? [];
    for (const [index, id] of order.entries()) {
      if (reboot) {
        reboot.notApplied.push(id);
        skippedIds.add(id);
        ctx.subprocessStarted(SubProcessName.APPLYING_RESOURCE, id);
        ctx.subprocessFinished(SubProcessName.APPLYING_RESOURCE, id, SubprocessFinishStatus.SKIPPED);
        continue;
      }

      if (skippedIds.has(id)) {
        ctx.subprocessStarted(SubProcessName.APPLYING_RESOURCE, id);
        ctx.subprocessFinished(SubProcessName.APPLYING_RESOURCE, id, SubprocessFinishStatus.SKIPPED);
        continue;
      }

      ctx.subprocessStarted(SubProcessName.APPLYING_RESOURCE, id);

      const resourcePlan = plan.getResourcePlan(id);
      if (!resourcePlan) {
        throw new InternalError(`Could not find resourcePlan: ${id}`)
      }

      const { resourceType } = resourcePlan;
      if (!this.resourceToPluginMapping.has(resourceType)) {
        throw new InternalError(`Unable to determine plugin for apply: ${resourceType}`);
      }

      // Hidden command output is shown if the apply takes a while or seems to wait for input
      const output = commandOutputMonitor.watch(id);
      const startedAt = Date.now();

      try {
        await (await this.pluginFor(resourceType, resourcePlan.target)).apply(resourcePlan);
        durations.set(resourcePlan.key, Date.now() - startedAt);
        output.finish();
        succeededPlans.push(resourcePlan);
        ctx.subprocessFinished(SubProcessName.APPLYING_RESOURCE, resourcePlan.key, SubprocessFinishStatus.SUCCESS);

        if (!rebootRequested) {
          const remaining = order.slice(index + 1).filter((key) => !skippedIds.has(key));
          for (const hook of this.afterApplyHooks) {
            // eslint-disable-next-line no-await-in-loop
            const outcome = await hook(resourcePlan, { autoApprove: options.autoApprove ?? false, plan, project, remaining });
            if (outcome?.replaced) plan.replaceResourcePlans(outcome.replaced);
            for (const key of outcome?.skip ?? []) skippedIds.add(key);
          }
        }
      } catch (err) {
        durations.set(resourcePlan.key, Date.now() - startedAt);
        const logs = output.finish();
        if (err instanceof PluginError) {
          err.logs = logs;
          collectedErrors.push(err);
          ctx.subprocessFinished(SubProcessName.APPLYING_RESOURCE, resourcePlan.key, SubprocessFinishStatus.FAILED);
          const dependents = plan.computeTransitiveDependents(id);
          for (const depId of dependents) skippedIds.add(depId);
        } else {
          ctx.emitter.removeListener(Event.APPLY_NOTE_REQUEST, noteListener);
          ctx.emitter.removeListener(Event.REBOOT_REQUEST, rebootListener);
          throw err;
        }
      }

      if (rebootRequested) {
        const { reason, resourceType: requestedBy } = rebootRequested as { reason?: string; resourceType?: string };
        reboot = { notApplied: [], reason, resourceKey: id, resourceType: requestedBy ?? resourceType };
      }
    }

    ctx.emitter.removeListener(Event.APPLY_NOTE_REQUEST, noteListener);
    ctx.emitter.removeListener(Event.REBOOT_REQUEST, rebootListener);
    const result = createApplyResult(succeededPlans, collectedErrors, skippedIds, collectedNotes, {
      durations,
      totalMs: Date.now() - applyStartedAt,
    });
    result.reboot = reboot;
    return result;
  }

  async setVerbosityLevel(verbosityLevel: number): Promise<void> {
    VerbosityLevel.set(verbosityLevel);
    for (const plugin of this.plugins.values()) {
      await plugin.setVerbosityLevel(verbosityLevel);
    }
  }

  /**
   * The plugin that applies `type` in `target`: the plugins this CLI started for its own machine (no target, or
   * windows on a Windows host), else the target's plugins (TargetPlugins, the WSL relay).
   */
  private async pluginFor(type: string, target: ResourceTarget | undefined): Promise<IPlugin> {
    const pluginName = this.resourceToPluginMapping.get(type);
    if (!pluginName) {
      throw new Error(`Unable to find plugin for resource: ${type}`);
    }

    if (isLocalTarget(target)) {
      const plugin = this.plugins.get(pluginName);
      if (!plugin) {
        throw new Error(`Unable to find plugin for resource ${type}`);
      }

      return plugin;
    }

    let targetPlugins = this.targetPlugins.get(target!);
    if (!targetPlugins) {
      if (!this.targetPluginsFactory) {
        throw new TargetNotAvailableError(target!);
      }

      targetPlugins = this.targetPluginsFactory(target!, {
        localPlugin: (name) => this.plugins.get(name),
        pluginSpec: (name) => this.pluginSpecs[name],
        secureMode: this.secureMode,
        verbosityLevel: this.verbosityLevel,
      });
      this.targetPlugins.set(target!, targetPlugins);
    }

    return targetPlugins.get(pluginName);
  }

  private async resolvePlugins(project: Project | null): Promise<Plugin[]> {
    const { isBeta } = config;

    // We handle beta plugins auto-magically currently. It will check that the version "beta" does not exist locally and
    // download every time (the intended behavior).
    const pluginDefinitions: Record<string, string> = {
      ...isBeta ? BETA_DEFAULT_PLUGINS : DEFAULT_PLUGINS,
      ...project?.projectConfig?.plugins,
    };

    this.pluginSpecs = { ...pluginDefinitions };
    for (const [name, version] of Object.entries(pluginDefinitions)) {
      if (version.endsWith('.js') || version.endsWith('.ts')) {
        this.localPluginNames.add(name);
      }
    }

    return PluginResolver.resolveAll(pluginDefinitions);
  }

  /**
   * True when every plugin drops the shell's startup output (a greeting printed by an rc file) from its commands'
   * output. Then that output can't be mistaken for a version or a package name, and the shell check lets it pass.
   */
  ignoresShellStartupOutput(): boolean {
    return [...this.plugins.keys()].every((name) => this.pluginsIgnoringStartupOutput.has(name));
  }

  private async initializePlugins(plugins: Plugin[], secureMode: boolean, verbosityLevel: number): Promise<Map<string, ResourceDefinition>> {
    const responses = await Promise.all(
      plugins.map(async (p) => {
        const initializeResult = await p.initialize(secureMode, verbosityLevel);
        // Not in @codifycli/schemas yet
        if ((initializeResult as { ignoresShellStartupOutput?: unknown }).ignoresShellStartupOutput === true) {
          this.pluginsIgnoringStartupOutput.add(p.name);
        }

        return [p.name, initializeResult.resourceDefinitions] as const
      })
    );

    const resourceMap = new Map<string, ResourceDefinition>();

    for (const [pluginName, definitions] of responses) {
      for (const definition of definitions) {
        // Build resource to plugin mapping
        if (this.resourceToPluginMapping.has(definition.type)) {
          throw new Error(`Duplicated types between plugin ${this.resourceToPluginMapping.get(definition.type)} and ${pluginName}`)
        }

        this.resourceToPluginMapping.set(definition.type, pluginName);

        // Build plugin to resource mapping
        if (!this.pluginToResourceMapping.has(pluginName)) {
          this.pluginToResourceMapping.set(pluginName, []);
        }

        this.pluginToResourceMapping.get(pluginName)!.push(definition.type);

        // Build resource dependency map
        if (resourceMap.has(definition.type)) {
          throw new Error(`Duplicated types between plugins ${this.resourceToPluginMapping.get(definition.type)} and ${pluginName}`);
        }

        resourceMap.set(definition.type, definition)
        this.resourceDefinitions.set(definition.type, definition)
      }
    }

    return resourceMap;
  }
}
