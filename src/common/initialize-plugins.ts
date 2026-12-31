import { Config } from '@codifycli/schemas';

import { Project } from '../entities/project.js';
import { parseTemplateRef } from '../templates/template-ref.js';
import { TemplateConfig } from '../entities/template-config.js';
import { SubProcessName, ctx } from '../events/context.js';
import { CodifyParser } from '../parser/index.js';
import { ResourceConfig } from '../entities/resource-config.js';
import { CodifyResolver, type CodifySource, CodifySourceType, type TargetKind } from '../parser/resolver.js';
import { useNamesOfPlugin } from '../parser/renamed-parameters.js';
import type { BrowseKind } from '../browse/browser.js';
import { NothingSelectedError, ShellValidationError } from './errors.js';
import { WslSession } from '../wsl/wsl-session.js';
import { PluginManager, ResourceDefinitionMap } from '../plugins/plugin-manager.js';
import { Reporter } from '../ui/reporters/reporter.js';
import { TemplateExpander, templateExpander, templateLoader } from '../templates/template-expander.js';
import { MergeWarning, TemplateResourceMerger } from '../templates/template-resource-merger.js';
import { ShellUtils } from '../utils/shell.js';
import { SavedValuesLoader } from '../variables/saved-values.js';
import { Settings } from '../settings/settings.js';
import { RememberedAnswers } from '../variables/remembered-answers.js';
import { type ParameterRulesLookup, ResolvedVariable, VariableResolver } from '../variables/variable-resolver.js';
import { schemaAtPath } from '../utils/missing-parameters.js';
import { valueRules } from '../utils/value-rules.js';

type SchemaLookup = (project: Project, type: string) => Promise<Record<string, unknown> | undefined>;
import { TemplateOsCheck } from '../templates/template-os-check.js';

export interface InitializeArgs {
  path?: string;
  // The arguments of `codify install`: resource types and templates. Used instead of path.
  targets?: string[];
  // --resource / --template: how every target is read. Detected otherwise.
  targetKind?: TargetKind;
  secure?: boolean;
  verbosityLevel?: number;
  transformProject?: (project: Project) => Project | Promise<Project>;
  allowEmptyProject?: boolean;
  forceEmptyProject?: boolean;
  codifyConfigs?: Config[];
  noProgress?: boolean;
  // Expand template declarations into their resources (plan, apply and destroy). Resolves the variables as well.
  expandTemplates?: boolean;
  // Resolve the variables of the project file without expanding templates (import and refresh)
  resolveVariables?: boolean;
  // Values for variables (--var flags, values forwarded by the dashboard or by codify test). Used instead of asking.
  variableValues?: ResolvedVariable[];
  // Offer the answers of previous runs as defaults and remember the answers (apply, plan, destroy; interactive only)
  rememberAnswers?: boolean;
  // codify uninstall <template>: picks the arguments that are templates, given the resource types of the plugins. When
  // there are any, the project is made of these templates instead of the resources of the file (which still declares
  // the plugins).
  templateTargets?: (resourceTypes: string[]) => string[];
  // Saved variables and secrets (${{ secrets.user.NAME }}) can be used. False for configs written by the Codify agent.
  allowSavedValues?: boolean;
  // The dashboard document being run (for secrets.file.*). Defaults to the document of a remote project.
  documentId?: string;
  // Saved secrets approved on the dashboard for this run: not asked again
  approvedSecrets?: string[];
  // Instead of failing, interactive only: an install target that isn't found lets the user pick a template or a
  // resource (codify install), no codify file in the current directory lets them pick a setup (codify apply / plan)
  offerBrowser?: boolean;
  // Open the browser right away and install what the user picks (codify browse, codify install). Used instead of
  // targets. Throws NothingSelectedError when the user cancels.
  browse?: { kinds: BrowseKind[]; query?: string };
  // --auto-approve-all: approves template commands and saved secrets
  autoApproveTemplateCommands?: boolean;
  autoApproveAll?: boolean;
  // Where the config comes from, already resolved (the next round of an apply). Used instead of path, targets and browse.
  source?: CodifySource;
}

export interface InitializationResult {
  resourceDefinitions: ResourceDefinitionMap
  pluginManager: PluginManager,
  project: Project,
  // Values that could not be merged when merging duplicate resources from templates
  templateMergeWarnings: MergeWarning[],
  // The values of the variables that were used
  resolvedVariables: ResolvedVariable[],
}

export class PluginInitOrchestrator {
  static async run(
    args: InitializeArgs,
    reporter: Reporter,
  ): Promise<InitializationResult> {
    // Waiting for input fails right away. What the shell prints on startup only fails with plugins that would get it
    // in their commands' output (checked once they are started).
    const { startupOutput } = await ShellUtils.checkShell();
    const checkStartupOutput = () => {
      if (startupOutput === null) return;
      if (!pluginManager.ignoresShellStartupOutput()) {
        throw new ShellValidationError(false, startupOutput, ShellUtils.getShellRcFiles());
      }

      ctx.debug(`The shell prints this on startup. The plugins ignore it:\n${startupOutput}`);
    };

    const pluginManager = new PluginManager();
    let resourceDefinitions: ResourceDefinitionMap | null = null;
    // Started for the default project (no file yet): resource type targets and the browser
    let startedWithoutProject = false;
    // Shared while it runs: callers that ask at the same time (the variable form looks up several schemas at once)
    // wait for the same start instead of each starting the plugins
    let initializing: Promise<ResourceDefinitionMap> | null = null;
    const initializePlugins = async (project: Project | null): Promise<ResourceDefinitionMap> => {
      if (resourceDefinitions) {
        return resourceDefinitions;
      }

      initializing ??= (async () => {
        if (!args.noProgress) ctx.subprocessStarted(SubProcessName.INITIALIZE_PLUGINS)
        startedWithoutProject = project === null;
        const definitions = await pluginManager.initialize(project, args.secure, args.verbosityLevel);
        checkStartupOutput();
        if (!args.noProgress) ctx.subprocessFinished(SubProcessName.INITIALIZE_PLUGINS)
        resourceDefinitions = definitions;
        return definitions;
      })().finally(() => {
        initializing = null;
      });

      return initializing;
    };

    // Targets that can be resource types need the plugins before the project exists. The plugins don't depend on the
    // project in that case: only a codify file can declare plugins (templates can't) and files never need them.
    // The schema of a resource type, for the variable form to check answers against the parameters they go into
    const schemaOf = async (project: Project, type: string) => {
      await initializePlugins(project);
      return (await pluginManager.getResourceInfo(type)).schema;
    };

    const { project, resolvedVariables } = await PluginInitOrchestrator.parseProject(
      args,
      reporter,
      initializePlugins,
      schemaOf,
    );

    // The browser started the default plugins before the user picked a setup: a setup that declares its own plugins
    // needs them instead
    if (resourceDefinitions && startedWithoutProject && Object.keys(project.projectConfig?.plugins ?? {}).length > 0) {
      pluginManager.dispose();
      resourceDefinitions = null;
    }

    const definitions = await initializePlugins(project);

    // Where each resource goes (Windows hosts), or whether it applies at all (target: windows off Windows)
    project.resolveTargets(definitions);
    // Windows hosts with WSL resources: picks the distro (`wsl` becomes `wsl:<distro>`) and reaches it through the relay
    await WslSession.prepare(project, pluginManager, reporter);
    project.removeResourcesUsingOsFilter();
    await project.removeResourcesUsingDistroFilter();

    // Merging duplicates asks the plugins (match), so it runs after plugin initialization and after the os/distro
    // filters so that resources that don't apply to this machine are not merged.
    const templateMergeWarnings = project.templatesExpanded
      ? await TemplateResourceMerger.merge(project, pluginManager, definitions)
      : [];

    await useNamesOfPlugin(project.resourceConfigs, async (type) => definitions.has(type)
      ? (await pluginManager.getResourceInfo(type)).schema?.properties as Record<string, unknown> | undefined
      : undefined);

    return { resourceDefinitions: definitions, pluginManager, project, templateMergeWarnings, resolvedVariables };
  }

  private static async parseProject(
    args: InitializeArgs,
    reporter: Reporter,
    getResourceDefinitions: (project: Project | null) => Promise<ResourceDefinitionMap>,
    schemaOf?: SchemaLookup,
  ): Promise<{ project: Project; resolvedVariables: ResolvedVariable[] }> {
    const getResourceTypes = async (project: Project | null) => [...(await getResourceDefinitions(project)).keys()];
    if (args.forceEmptyProject) {
      return { project: Project.empty(), resolvedVariables: [] };
    }

    if (args.codifyConfigs) {
      const project = await CodifyParser.parseJson(args.codifyConfigs);
      const resolvedVariables = await PluginInitOrchestrator.resolveVariables(project, args, reporter, schemaOf);
      return { project, resolvedVariables };
    }

    // Only the plugins of the default project: a target that isn't found has no file to declare plugins
    const defaultDefinitions = () => getResourceDefinitions(null);
    const source = await PluginInitOrchestrator.resolveSource(args, reporter, defaultDefinitions);
    await TemplateOsCheck.confirm(source, reporter);

    ctx.subprocessStarted(SubProcessName.PARSE);
    let project = await PluginInitOrchestrator.parseSource(source);
    project.source = source;
    ctx.subprocessFinished(SubProcessName.PARSE);

    const templateNames = args.templateTargets?.(await getResourceTypes(project)) ?? [];
    if (templateNames.length > 0) {
      const templates = await CodifyResolver.resolveTargets({
        targets: templateNames,
        kind: 'template',
        getResourceTypes: () => getResourceTypes(project),
      }, reporter);
      if (templates?.type !== CodifySourceType.TEMPLATE) {
        throw new Error(`Expected templates: ${templateNames.join(', ')}`);
      }

      const fileProject = project;
      project = PluginInitOrchestrator.projectOf(templates);
      // The plugins declared by the file are still used (templates can't declare plugins)
      project.projectConfig = fileProject.projectConfig;
      project.source = templates;
    }

    const resolvedVariables = await PluginInitOrchestrator.resolveVariables(project, args, reporter, schemaOf);

    return {
      project: args.transformProject ? await args.transformProject(project) : project,
      resolvedVariables,
    };
  }

  private static async resolveSource(
    args: InitializeArgs,
    reporter: Reporter,
    getResourceDefinitions: () => Promise<ResourceDefinitionMap>,
  ): Promise<CodifySource | null> {
    if (args.source) {
      return args.source;
    }

    if (args.browse) {
      const source = await CodifyResolver.browse({ getResourceDefinitions, kinds: args.browse.kinds, reporter }, { query: args.browse.query });
      if (!source) {
        throw new NothingSelectedError(args.browse.kinds.length === 1 ? `No ${args.browse.kinds[0]} selected.` : undefined);
      }

      return source;
    }

    if (args.targets && args.targets.length > 0) {
      return CodifyResolver.resolveTargets({
        targets: args.targets,
        kind: args.targetKind,
        getResourceTypes: async () => [...(await getResourceDefinitions()).keys()],
        getResourceDefinitions,
        offerBrowser: args.offerBrowser,
      }, reporter);
    }

    return CodifyResolver.resolve({
      location: args.path,
      allowEmpty: args.allowEmptyProject,
      offerBrowser: args.offerBrowser,
    }, reporter);
  }

  /**
   * Loads the saved variables and secrets of the project file, asks for the values of the variables (while nothing
   * else is shown) and expands the templates. Returns the values that were used.
   */
  /** The rules of a resource parameter, from its type's schema (fetched once per type). Unknown types have none. */
  private static rulesLookup(schemaOf: (type: string) => Promise<Record<string, unknown> | undefined>): ParameterRulesLookup {
    const schemas = new Map<string, Promise<Record<string, unknown> | undefined>>();
    return async (type, path) => {
      if (!schemas.has(type)) {
        schemas.set(type, schemaOf(type).catch(() => undefined));
      }

      return valueRules(schemaAtPath(await schemas.get(type), path));
    };
  }

  private static async resolveVariables(
    project: Project,
    args: InitializeArgs,
    reporter: Reporter,
    schemaOf?: SchemaLookup,
  ): Promise<ResolvedVariable[]> {
    if (!args.expandTemplates && !args.resolveVariables) {
      return [];
    }

    const presets = args.variableValues ?? [];
    const saved = await SavedValuesLoader.load(project, {
      allowed: args.allowSavedValues ?? true,
      documentId: args.documentId ?? (project.source?.type === CodifySourceType.REMOTE ? project.source.documentId : undefined),
      configKey: project.codifyFiles[0] ?? 'inline config',
      presetKeys: SavedValuesLoader.presetKeys(presets),
      approvedSecrets: args.approvedSecrets,
      autoApproveAll: args.autoApproveAll ?? args.autoApproveTemplateCommands,
      reporter,
    });

    // Scripts (json output, no terminal) always get the same defaults. Off with the Remember answers setting.
    const memory = args.rememberAnswers && reporter.asksUserInTerminal?.() && Settings.get('remember-answers') !== 'off'
      ? await RememberedAnswers.load()
      : undefined;

    // Reporters that can show a form ask for the variables of a file on one screen
    const variables = new VariableResolver(
      (request) => reporter.promptVariable(request),
      [...presets, ...saved.presets],
      reporter.promptVariableForm ? (form) => reporter.promptVariableForm!(form) : undefined,
      { sensitiveKeys: saved.sensitiveKeys, hints: saved.hints },
      memory,
      schemaOf ? PluginInitOrchestrator.rulesLookup((type) => schemaOf(project, type)) : undefined,
    );

    await (args.expandTemplates
      ? templateExpander.expand(project, variables)
      : TemplateExpander.resolveProjectVariables(project, variables));
    await memory?.save();

    return variables.resolved;
  }

  /**
   * `codify install <template> [<template>|<type>...]` is a project with a template declaration per template and a
   * resource per resource type, in the order they were passed (like a file declaring them). The templates were already
   * fetched by the resolver. A pinned version (`@codify/nvm@1.2.0`) becomes the declaration's `version`.
   */
  private static projectOf(source: Extract<CodifySource, { type: CodifySourceType.TEMPLATE }>): Project {
    return Project.create(source.targets.map((target) => {
      if ('resourceType' in target) {
        return ResourceConfig.namedOnCommandLine(target.resourceType);
      }

      const ref = parseTemplateRef(target.location);
      const declaration = new TemplateConfig({ type: 'template', source: ref.source, version: ref.version });
      templateLoader.seed(declaration.sourceKey, target.template);
      return declaration;
    }), []);
  }

  private static async parseSource(source: CodifySource | null): Promise<Project> {
    switch (source?.type) {
      case CodifySourceType.LOCAL: {
        return CodifyParser.parse(source.path);
      }

      case CodifySourceType.REMOTE: {
        return CodifyParser.parse(source.documentId);
      }

      case CodifySourceType.TEMPLATE: {
        return PluginInitOrchestrator.projectOf(source);
      }

      case CodifySourceType.RESOURCES: {
        // `codify install nvm pyenv` is a project with just these resources. Required values are asked later
        // (MissingParametersResolver).
        return Project.create(source.resourceTypes.map((type) => ResourceConfig.namedOnCommandLine(type)), []);
      }

      default: {
        return Project.empty();
      }
    }
  }
}
