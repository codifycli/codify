import { Config } from '@codifycli/schemas';

import { PluginInitOrchestrator } from '../common/initialize-plugins.js';
import { MissingParametersResolver, ResolvedParameter } from '../common/resolve-missing-parameters.js';
import { VirtualResourceResolver } from '../common/virtual-resource-resolver.js';
import { Plan } from '../entities/plan.js';
import { Project } from '../entities/project.js';
import { ProcessName, SubProcessName, ctx } from '../events/context.js';
import { NoticeEvaluator } from '../notices/notice-evaluator.js';
import { PluginManager, ResourceDefinitionMap } from '../plugins/plugin-manager.js';
import { displayPath } from '../templates/local-template.js';
import { TemplateCommandApproval } from '../templates/template-command-approval.js';
import { MergeWarning } from '../templates/template-resource-merger.js';
import { Reporter } from '../ui/reporters/reporter.js';
import { createStartupShellScriptsIfNotExists } from '../utils/file.js';
import { RunStats } from '../telemetry/run-stats.js';
import { ValidateOrchestrator } from './validate.js';
import { type CodifySource, CodifySourceType, type TargetKind } from '../parser/resolver.js';
import type { BrowseKind } from '../browse/browser.js';
import type { ResolvedVariable } from '../variables/variable-resolver.js';

export interface PlanArgs {
  path?: string;
  // codify install: resource types and templates. Used instead of path.
  targets?: string[];
  // --resource / --template: how every target is read. Detected otherwise.
  targetKind?: TargetKind;
  secureMode?: boolean;
  verbosityLevel?: number;
  codifyConfigs?: Config[];
  noProgress?: boolean;
  // Approve commands (actions) that come from templates without prompting
  autoApproveTemplateCommands?: boolean;
  /** Values to use instead of prompting for missing values (ex: forwarded by `codify test`) */
  presetParameterValues?: ResolvedParameter[];
  // Values for variables (--var). Used instead of asking.
  variableValues?: ResolvedVariable[];
  // Offer the answers of previous runs as defaults and remember the answers (interactive only)
  rememberAnswers?: boolean;
  // The dashboard document being run and the saved secrets approved on the dashboard (codify connect)
  documentId?: string;
  approvedSecrets?: string[];
  // False for configs written by the Codify agent: they can't use saved variables or secrets
  allowSavedValues?: boolean;
  // Instead of failing (interactive only): an install target that isn't found opens the browser, no codify file in the
  // current directory lets the user pick one of their setups
  offerBrowser?: boolean;
  // Open the browser right away (codify browse, codify install without arguments)
  browse?: { kinds: BrowseKind[]; query?: string };
  // Where the config comes from, already resolved (the next round of an apply). Used instead of path, targets and browse.
  source?: CodifySource;
}

export interface PlanOrchestratorResponse {
  plan: Plan,
  pluginManager: PluginManager;
  project: Project;
  // What was asked while planning: forwarded to the next round of an apply so nothing is asked twice
  resolvedParameters: ResolvedParameter[];
  resolvedVariables: ResolvedVariable[];
}

export class PlanOrchestrator {
  static async run(args: PlanArgs, reporter: Reporter): Promise<PlanOrchestratorResponse> {
    if (!args.noProgress) ctx.processStarted(ProcessName.PLAN);

    const initializationResult = await PluginInitOrchestrator.run({
      ...args,
      expandTemplates: true,
    }, reporter);
    const { resourceDefinitions, pluginManager, project, templateMergeWarnings, resolvedVariables } = initializationResult;

    await createStartupShellScriptsIfNotExists();

    // Ex: a macOS app in a setup tested on Linux: left out with a warning, the rest is planned. Before the required
    // resources are added and values are asked, so nothing is added or asked for it
    const unsupportedWarnings = await project.removeUnsupportedResources(resourceDefinitions);

    // Ex: homebrew for resources installed with brew, xcode-tools for resources that need git or a compiler on macOS.
    // Added first so they are prompted for and validated like the resources of the config.
    project.addRequiredResources(resourceDefinitions);

    // Prompt for missing required values and dashboard placeholders. Must happen before validation.
    const resolvedParameters = await MissingParametersResolver.run(initializationResult, reporter, args.presetParameterValues);

    // Ex: node becomes nvm with Node 22 added, or nothing when Node 22 is installed. Adds the required resources of
    // what they resolve to.
    const virtualWarnings = await PlanOrchestrator.resolveVirtualResources(project, pluginManager, resourceDefinitions, args.noProgress);
    await ValidateOrchestrator.run({ existing: initializationResult, noProgress: args.noProgress }, reporter);
    project.resolveDependenciesAndCalculateEvalOrder(resourceDefinitions);

    // Also validates the dependsOn of every notice before planning
    const planNotices = NoticeEvaluator.forPlan(project);

    // Must happen before planning: the condition of an action runs during the plan
    await TemplateCommandApproval.ensureApproved(project, reporter, { autoApproveAll: args.autoApproveTemplateCommands });

    const plan = await PlanOrchestrator.plan(project, pluginManager, args.noProgress);
    plan.warnings = [
      // Windows hosts: why the WSL distro isn't the default one
      ...(project.wslDistro?.reason ? [project.wslDistro.reason] : []),
      ...PlanOrchestrator.templateNameClashWarnings(project),
      ...PlanOrchestrator.implicitVariablesWarning(project),
      ...PlanOrchestrator.deferredTemplateWarnings(project),
      ...PlanOrchestrator.renamedParameterWarnings(project),
      ...templateMergeWarnings.map((w) => PlanOrchestrator.formatMergeWarning(w)),
      ...virtualWarnings,
      ...unsupportedWarnings,
    ];
    plan.notices = planNotices;
    PlanOrchestrator.markSensitiveVariables(plan, project);
    plan.sortByEvalOrder(project.evaluationOrder);
    project.removeNoopFromEvaluationOrder(plan);
    RunStats.recordPlan(plan, pluginManager, project.source?.type);

    if (!args.noProgress) ctx.processFinished(ProcessName.PLAN)

    await reporter.hide();
    await reporter.displayPlan(plan);

    return {
      plan,
      pluginManager,
      project,
      resolvedParameters,
      resolvedVariables,
    };
  }

  /** `codify install nvm` applies the resource when a template has the same name */
  static templateNameClashWarnings(project: Project): string[] {
    if (project.source?.type !== CodifySourceType.RESOURCES && project.source?.type !== CodifySourceType.TEMPLATE) {
      return [];
    }

    return project.source.templateNameClashes.map((name) =>
      `"${name}" is both a resource type and a template. Using the resource. Pass --template to use the template instead (ex: codify install --template ${name}).`
    );
  }

  /** Local includes whose file doesn't exist yet: `codify apply` plans them in another round, after these changes */
  static deferredTemplateWarnings(project: Project): string[] {
    return project.deferredTemplates.map(({ path, source }) => {
      const where = displayPath(path);
      return `${source}: there is no codify file at ${where} yet. It is planned after these changes are applied (ex: once the repository that holds it is cloned).`;
    });
  }

  static renamedParameterWarnings(project: Project): string[] {
    return project.resourceConfigs.flatMap((resource) => resource.renamedParameters.map(({ from, to }) =>
      `${resource.id}: "${from}" is now called "${to}" (${from} says where a resource goes on Windows). Rename it in your config.`
    ));
  }

  static implicitVariablesWarning(project: Project): string[] {
    if (project.implicitVariables.length === 0) {
      return [];
    }

    const names = project.implicitVariables.map((n) => `"${n}"`).join(', ');
    return [`${names} ${project.implicitVariables.length === 1 ? 'is' : 'are'} used but not declared. Declare ${project.implicitVariables.length === 1 ? 'it' : 'them'} with a variable block ({ "type": "variable", "name": "..." }) to add a type, a default and a description.`];
  }

  /** Values that come from sensitive variables are shown as [Sensitive] */
  static markSensitiveVariables(plan: Plan, project: Project): void {
    for (const resource of project.resourceConfigs) {
      if (resource.sensitiveParameterKeys.size === 0) {
        continue;
      }

      for (const parameter of plan.getResourcePlan(resource.key)?.parameters ?? []) {
        if (resource.sensitiveParameterKeys.has(parameter.name)) {
          parameter.isSensitive = true;
        }
      }
    }
  }

  static formatMergeWarning(warning: MergeWarning): string {
    const format = (value: unknown) => JSON.stringify(value);
    return `${warning.resourceId}: "${warning.parameter}" is declared with different values. Using ${format(warning.keptValue)} and ignoring ${format(warning.droppedValue)} (from a template).`;
  }

  static async resolveVirtualResources(
    project: Project,
    pluginManager: PluginManager,
    resourceDefinitions: ResourceDefinitionMap,
    silent?: boolean,
  ): Promise<string[]> {
    if (!project.resourceConfigs.some((r) => VirtualResourceResolver.isVirtual(r.type, resourceDefinitions))) {
      return [];
    }

    if (!silent) ctx.subprocessStarted(SubProcessName.RESOLVE_VIRTUAL_RESOURCES)
    const warnings = await VirtualResourceResolver.resolve(project, pluginManager, resourceDefinitions, 'apply');
    if (!silent) ctx.subprocessFinished(SubProcessName.RESOLVE_VIRTUAL_RESOURCES)

    return warnings;
  }

  private static async plan(project: Project, pluginManager: PluginManager, silent?: boolean): Promise<Plan> {
    if (!silent) ctx.subprocessStarted(SubProcessName.GENERATE_PLAN)
    const plan = await pluginManager.plan(project);
    if (!silent) ctx.subprocessFinished(SubProcessName.GENERATE_PLAN)

    return plan;
  }
}
