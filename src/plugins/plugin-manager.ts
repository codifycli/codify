import {
  ApplyNoteRequestData,
  FindInstancesResponseData,
  ImportResponseData, ResourceDefinition,
  ResolveResponseData,
  ResourceJson,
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
import { Plugin } from './plugin.js';
import { PluginResolver } from './resolver.js';
import { Settings } from '../settings/settings.js';
import { VerbosityLevel } from '../utils/verbosity-level.js';
import { commandOutputMonitor } from './command-output-monitor.js';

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

  async initialize(project: Project | null, secureMode = false, verbosityLevel = 0): Promise<ResourceDefinitionMap> {
    // The "Verbose" command output setting is --verbose on every run
    if (verbosityLevel === 0 && Settings.get('command-output') === 'verbose') verbosityLevel = 3;
    // The CLI decides what command output to show (CommandOutputMonitor): --verbose must reach it, not only the plugins
    VerbosityLevel.set(verbosityLevel);
    const plugins = await this.resolvePlugins(project);

    for (const plugin of plugins) {
      this.plugins.set(plugin.name, plugin)
    }

    this.unregisterKillListeners = registerKillListeners(() => {
      for (const plugin of plugins) {
        plugin.kill()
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
    const pluginGroupedResourceConfigs = groupBy(
      resourceConfigs,
      (item) => this.resourceToPluginMapping.get(item.type)!
    );

    return Promise.all(
      Object.entries(pluginGroupedResourceConfigs).map(([pluginName, configs]) =>
        this.plugins.get(pluginName)!.validate(configs)
      )
    );
  }

  async getMultipleResourceInfo(typeIds: string[]): Promise<ResourceInfo[]> {
    return Promise.all(typeIds.map((type) => this.getResourceInfo(type)))
  }

  async getResourceInfo(type: string): Promise<ResourceInfo> {
    const pluginName = this.resourceToPluginMapping.get(type);
    if (!pluginName) {
      throw new Error(`Unable to find plugin for resource: ${type}`);
    }

    const plugin = this.plugins.get(pluginName)
    if (!plugin) {
      throw new Error(`Unable to find plugin for resource ${type}`);
    }

    const result = await plugin.getResourceInfo(type);
    return ResourceInfo.fromResponseData(result, this.resourceDefinitions.get(type));
  }

  async match(resource: ResourceConfig, array: ResourceConfig[]): Promise<ResourceConfig | null> {
    const pluginName = this.resourceToPluginMapping.get(resource.type);
    if (!pluginName) {
      throw new Error(`Unable to find plugin for resource: ${resource.type}`);
    }

    const plugin = this.plugins.get(pluginName)
    if (!plugin) {
      throw new Error(`Unable to find plugin for resource ${resource.type}`);
    }

    const { match } = await plugin.match(resource, array);
    if (!match) {
      return null;
    }

    return ResourceConfig.fromJson(match);
  }


  async importResource(config: ResourceJson, autoImportAll = false): Promise<ImportResponseData> {
    const pluginName = this.resourceToPluginMapping.get(config.core.type);
    if (!pluginName) {
      throw new Error(`Unable to find plugin for resource: ${config.core.type}`);
    }

    const plugin = this.plugins.get(pluginName)
    if (!plugin) {
      throw new Error(`Unable to find plugin for resource ${config.core.type}`);
    }

    return plugin.import(config, autoImportAll);
  }

  /**
   * Find every instance of a resource that currently exists on the system. This is discovery only (ex: used by destroy
   * to let the user pick which instance to remove) and is separate from import.
   */
  /** Suggestions from the plugin that owns `type` for one of its parameters. [] when there's no such plugin. */
  async suggest(type: string, parameter: string, query: string, parameters: Record<string, unknown>): Promise<string[]> {
    const plugin = this.plugins.get(this.resourceToPluginMapping.get(type) ?? '');
    return plugin ? plugin.suggest(type, parameter, query, parameters) : [];
  }

  /**
   * Asks the plugin that owns a virtual resource (ResourceDefinition.virtual) which resources to plan in its place.
   * `declared`: the project's resources of its provider types.
   */
  async resolve(resource: ResourceConfig, intent: 'apply' | 'destroy', declared: ResourceConfig[]): Promise<ResolveResponseData> {
    const plugin = this.plugins.get(this.resourceToPluginMapping.get(resource.type) ?? '');
    if (!plugin) {
      throw new Error(`Unable to find plugin for resource: ${resource.type}`);
    }

    return plugin.resolve({
      resource: resource.toJson(),
      intent,
      declared: declared.map((d) => d.toJson()),
    });
  }

  async findInstances(type: string): Promise<FindInstancesResponseData> {
    const pluginName = this.resourceToPluginMapping.get(type);
    if (!pluginName) {
      throw new Error(`Unable to find plugin for resource: ${type}`);
    }

    const plugin = this.plugins.get(pluginName)
    if (!plugin) {
      throw new Error(`Unable to find plugin for resource ${type}`);
    }

    return plugin.findInstances(type);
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

        const pluginName = this.resourceToPluginMapping.get(planRequest.core.type);
        if (!pluginName) {
          throw new InternalError(`Unable to determine plugin for validated resource: ${planRequest.core.type}`);
        }

        return this.plugins.get(pluginName)!.plan(planRequest);
      })
    )
  }

  async apply(project: Project, plan: Plan): Promise<ApplyResult> {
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

    for (const id of project.evaluationOrder ?? []) {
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
      const pluginName = this.resourceToPluginMapping.get(resourceType);
      if (!pluginName) {
        throw new InternalError(`Unable to determine plugin for apply: ${resourceType}`);
      }

      // Hidden command output is shown if the apply takes a while or seems to wait for input
      const output = commandOutputMonitor.watch(id);
      const startedAt = Date.now();

      try {
        await this.plugins.get(pluginName)!.apply(resourcePlan);
        durations.set(resourcePlan.id, Date.now() - startedAt);
        output.finish();
        succeededPlans.push(resourcePlan);
        ctx.subprocessFinished(SubProcessName.APPLYING_RESOURCE, resourcePlan.id, SubprocessFinishStatus.SUCCESS);
      } catch (err) {
        durations.set(resourcePlan.id, Date.now() - startedAt);
        const logs = output.finish();
        if (err instanceof PluginError) {
          err.logs = logs;
          collectedErrors.push(err);
          ctx.subprocessFinished(SubProcessName.APPLYING_RESOURCE, resourcePlan.id, SubprocessFinishStatus.FAILED);
          const dependents = plan.computeTransitiveDependents(id);
          for (const depId of dependents) skippedIds.add(depId);
        } else {
          throw err;
        }
      }
    }

    ctx.emitter.removeListener(Event.APPLY_NOTE_REQUEST, noteListener);
    return createApplyResult(succeededPlans, collectedErrors, skippedIds, collectedNotes, {
      durations,
      totalMs: Date.now() - applyStartedAt,
    });
  }

  async setVerbosityLevel(verbosityLevel: number): Promise<void> {
    VerbosityLevel.set(verbosityLevel);
    for (const plugin of this.plugins.values()) {
      await plugin.setVerbosityLevel(verbosityLevel);
    }
  }

  private async resolvePlugins(project: Project | null): Promise<Plugin[]> {
    const { isBeta } = config;

    // We handle beta plugins auto-magically currently. It will check that the version "beta" does not exist locally and
    // download every time (the intended behavior).
    const pluginDefinitions: Record<string, string> = {
      ...isBeta ? BETA_DEFAULT_PLUGINS : DEFAULT_PLUGINS,
      ...project?.projectConfig?.plugins,
    };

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
