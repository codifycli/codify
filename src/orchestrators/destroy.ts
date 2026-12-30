import { InitializationResult, PluginInitOrchestrator } from '../common/initialize-plugins.js';
import { RunStats } from '../telemetry/run-stats.js';
import { Plan } from '../entities/plan.js';
import { Project } from '../entities/project.js';
import { ResourceConfig } from '../entities/resource-config.js';
import { ResourceInfo } from '../entities/resource-info.js';
import { ProcessName, SubProcessName, ctx } from '../events/context.js';
import { CodifySourceType, sourceTemplates } from '../parser/entities.js';
import { PluginManager, ResourceDefinitionMap } from '../plugins/plugin-manager.js';
import { type ChooseFromResolution, VirtualResourceResolver } from '../common/virtual-resource-resolver.js';
import { DestroyItemSelector, keepNeverDestroyed } from './destroy-items.js';
import { chooseVirtualDestroy } from './virtual-destroy-choices.js';
import { UninstallScan } from './uninstall-scan.js';
import { TemplateCommandApproval } from '../templates/template-command-approval.js';
import { DefaultReporter } from '../ui/reporters/default-reporter.js';
import { PromptType, Reporter } from '../ui/reporters/reporter.js';
import { SleepInhibitor } from '../utils/sleep-inhibitor.js';
import { wildCardMatch } from '../utils/wild-card-match.js';
import type { ResolvedVariable } from '../variables/variable-resolver.js';
import { checkClock } from '../utils/clock-check.js';
import type { RunRecorder } from '../runs/last-run.js';

export interface DestroyArgs {
  // codify destroy: every resource of the codify file (no typeIds). codify uninstall: the resource types and templates
  // in typeIds (a codify file here, if any, gives the values that identify them).
  command: 'destroy' | 'uninstall';
  // Saves the run for `codify retry`
  recorder?: RunRecorder;
  typeIds: string[];
  // After failures, offer to diagnose them with the Codify agent (the destroy command, interactive only)
  offerDiagnosis?: boolean;
  path?: string;
  secureMode?: boolean;
  verbosityLevel?: number;
  autoApprove?: boolean;
  // Also approve commands (actions) that come from templates (--auto-approve-all)
  autoApproveAll?: boolean;
  allowSleep?: boolean;
  // Values for variables (--var). Used instead of asking.
  variableValues?: ResolvedVariable[];
  // Offer the answers of previous runs as defaults and remember the answers (interactive only)
  rememberAnswers?: boolean;
  // The dashboard document being run and the saved secrets approved on the dashboard (codify connect)
  documentId?: string;
  approvedSecrets?: string[];
}

export class DestroyOrchestrator {

  /** Returns how the destroy ended. The command maps it to the exit code. */
  static async run(args: DestroyArgs, reporter: Reporter): Promise<'declined' | 'destroyed' | 'failed' | 'no-changes'> {
    // Destroying runs package managers too (uninstalls): warn about a clock that is behind first
    await checkClock(reporter, { autoApprove: args.autoApprove || args.autoApproveAll });

    const allIds = args.typeIds?.filter(Boolean) ?? [];

    // codify uninstall without targets: scan the machine and let the user pick what to uninstall (interactive only)
    const scanForTargets = args.command === 'uninstall' && allIds.length === 0;
    if (scanForTargets) {
      const approved = reporter.promptUninstallSelection ? (await reporter.promptUninstallScan?.()) ?? null : null;
      if (approved === null) {
        throw new Error('Name the resource types or templates to uninstall. Ex: codify uninstall nvm, codify uninstall @codify/python-data');
      }

      if (!approved) {
        await reporter.hide();
        await reporter.displayMessage('Nothing was scanned.');
        return 'declined';
      }
    }

    ctx.processStarted(ProcessName.PLAN)

    const initializationResult = await PluginInitOrchestrator.run({
      ...args,
      // uninstall works without a codify file; destroy needs one (NoCodifyFilesError says what to do instead)
      allowEmptyProject: args.command === 'uninstall',
      expandTemplates: true,
      // codify uninstall <template>: the resources of the template (with the same variable values as the apply)
      templateTargets: (resourceTypes) => allIds.filter((id) => DestroyOrchestrator.isTemplateName(id, resourceTypes)),
    }, reporter);
    const { pluginManager, project } = initializationResult;

    if (scanForTargets) {
      const picked = await DestroyOrchestrator.pickFromScan(initializationResult, reporter);
      if (picked.length === 0) {
        return 'declined';
      }

      allIds.push(...picked);
    }

    const templateNames = new Set(project.source?.type === CodifySourceType.TEMPLATE
      ? sourceTemplates(project.source).map((t) => t.location)
      : []);
    const typeIds = allIds.filter((id) => !templateNames.has(id));

    if (typeIds.length === 0 && templateNames.size === 0 && project.isEmpty()) {
      throw new Error('The codify file declares no resources. To remove a tool or a template without a codify file, use codify uninstall (ex: codify uninstall nvm).')
    }

    // Virtual resources (node): which of the installs that have it to remove
    const choose = chooseVirtualDestroy(reporter, Boolean(args.autoApprove || args.autoApproveAll));
    const { plan: fullPlan, destroyProject } = (typeIds.length === 0)
      ? await DestroyOrchestrator.destroyExistingProject(reporter, initializationResult, choose, args.autoApproveAll)
      : (templateNames.size > 0
        ? await DestroyOrchestrator.destroyExistingProject(reporter, initializationResult, choose, args.autoApproveAll,
          await DestroyOrchestrator.specificResources(typeIds, reporter, initializationResult))
        : await DestroyOrchestrator.destroySpecificResources(typeIds, reporter, initializationResult, choose))

    // Resources Codify never removes (curl, cloned repositories) are kept, with a warning
    const destroyablePlan = keepNeverDestroyed(fullPlan, destroyProject, initializationResult.resourceDefinitions);
    destroyablePlan.sortByEvalOrder(destroyProject.evaluationOrder);

    // Package managers and version managers: which of their items to remove, or the resource itself. Runs that don't
    // ask (-y, Json) destroy the resource as before.
    const plan = (args.autoApprove || args.autoApproveAll)
      ? destroyablePlan
      : await DestroyItemSelector.select(destroyablePlan, destroyProject, pluginManager, initializationResult.resourceDefinitions, reporter);

    ctx.processFinished(ProcessName.DESTROY)

    destroyProject.removeNoopFromEvaluationOrder(plan);
    RunStats.recordPlan(plan, pluginManager, project.source?.type);

    await reporter.displayPlan(plan);

    // Short circuit and exit if every change is NOOP
    if (plan.isEmpty()) {
      console.log('No changes necessary. Exiting');
      return 'no-changes';
    }

    if (!args.autoApprove && !args.autoApproveAll) {
      const changes = plan.filterNoopResources().resources.length;
      const confirm = await reporter.promptConfirmation(`Destroy ${changes} ${changes === 1 ? 'resource' : 'resources'}?`)
      if (!confirm) {
        return 'declined';
      }
    }

    ctx.processStarted(ProcessName.DESTROY)

    const filteredPlan = plan.filterNoopResources()

    const inhibitor = args.allowSleep ? null : SleepInhibitor.start();
    if (inhibitor && reporter instanceof DefaultReporter) {
      reporter.setSleepPrevented(true);
    }

    try {
      await reporter.displayProgress();
      args.recorder?.started();
      const applyResult = await ctx.process(ProcessName.DESTROY, () =>
        pluginManager.apply(destroyProject, filteredPlan)
      )
      args.recorder?.finished(applyResult);

      await reporter.displayApplyComplete(applyResult);
      RunStats.recordApplyResult(filteredPlan, applyResult, pluginManager);

      if (args.offerDiagnosis && applyResult.isPartialFailure()) {
        inhibitor?.stop();
        const { DiagnoseOffer } = await import('../diagnose/diagnose-offer.js');
        await DiagnoseOffer.run({ operation: 'destroy', plan: filteredPlan, pluginManager, reporter, result: applyResult });
      }

      return applyResult.isPartialFailure() ? 'failed' : 'destroyed';
    } finally {
      inhibitor?.stop();
    }
  }

  /**
   * codify uninstall without targets: imports every resource type that can be destroyed here, lists what exists and
   * resolves the types the user ticks (empty when nothing was found or ticked, after saying so).
   */
  private static async pickFromScan(initializationResult: InitializationResult, reporter: Reporter): Promise<string[]> {
    const { pluginManager, resourceDefinitions } = initializationResult;
    const candidates = await UninstallScan.scan(pluginManager, resourceDefinitions);
    if (candidates.length === 0) {
      await reporter.hide();
      await reporter.displayMessage('Codify found nothing on this machine that it can uninstall.');
      return [];
    }

    const picked = await reporter.promptUninstallSelection!(candidates);
    if (picked.length === 0) {
      await reporter.hide();
      await reporter.displayMessage('Nothing selected.');
    }

    return picked;
  }

  /**
   * A template (not a resource type): `@profile/name` always, a bare name when it isn't a resource type, a wildcard or
   * `type.name`. Resource types win over templates with the same name, like for apply.
   */
  static isTemplateName(id: string, resourceTypes: string[]): boolean {
    if (id.startsWith('@')) {
      return true;
    }

    if (id.includes('*') || id.includes('?')) {
      return false;
    }

    return !resourceTypes.includes(id.split('.').at(0) ?? '');
  }

  /** This method is responsible for generating a plan for specific resources specified by the user */
  private static async destroySpecificResources(
    typeIds: string[],
    reporter: Reporter,
    initializeResult: InitializationResult,
    choose: ChooseFromResolution,
  ): Promise<{ plan: Plan, destroyProject: Project }> {
    const { project, pluginManager, resourceDefinitions } = initializeResult;
    const resourcesToDestroy = await DestroyOrchestrator.specificResources(typeIds, reporter, initializeResult);

    const toDestroy = new Project(
      null,
      resourcesToDestroy,
      project.codifyFiles
    );
    const resolveWarnings = await VirtualResourceResolver.resolve(toDestroy, pluginManager, resourceDefinitions, 'destroy', { choose });
    const destroyProject = toDestroy.toDestroyProject();
    const itemWarnings = VirtualResourceResolver.toItemRemovals(destroyProject, resourceDefinitions);

    destroyProject.resolveDependenciesAndCalculateEvalOrder(resourceDefinitions);
    const plan = await ctx.subprocess(ProcessName.PLAN, () =>
      pluginManager.plan(destroyProject)
    )
    plan.warnings.push(...resolveWarnings, ...itemWarnings);

    return { plan, destroyProject };
  }

  /** The resources of the resource types specified by the user, with the values that identify them */
  private static async specificResources(
    typeIds: string[],
    reporter: Reporter,
    initializeResult: InitializationResult
  ): Promise<ResourceConfig[]> {
    const { project, pluginManager, resourceDefinitions } = initializeResult;

    // TODO: In the future if a user supplies resourceId.name (naming a specific resource) destroy that resource instead of stripping the name out.
    const matchedTypes = this.matchTypeIds(typeIds.map((id) => id.split('.').at(0) ?? ''), [...resourceDefinitions.keys()])
    await DestroyOrchestrator.validateTypeIds(matchedTypes, project, pluginManager, resourceDefinitions);

    const resourceInfoList = (await pluginManager.getMultipleResourceInfo(matchedTypes));
    return DestroyOrchestrator.getDestroyParameters(reporter, initializeResult, resourceInfoList);
  }

  /**
   * This method is responsible for generating the plan when no args are specified (ie: destroy all resources inside a
   * codify.json file), or for templates (every resource of the templates, plus the resource types also specified).
   */
  private static async destroyExistingProject(
    reporter: Reporter,
    initializeResult: InitializationResult,
    choose: ChooseFromResolution,
    autoApproveAll?: boolean,
    additionalResources: ResourceConfig[] = [],
  ): Promise<{ plan: Plan, destroyProject: Project }> {
    const { pluginManager, project, resourceDefinitions } = initializeResult;

    await ctx.subprocess(SubProcessName.VALIDATE, async () => {
      project.validateTypeIds(resourceDefinitions);
      const validationResults = await pluginManager.validate(project);
      project.handlePluginResourceValidationResults(validationResults);
    })

    // Must happen before planning: the condition of an action from a template runs during the plan
    await TemplateCommandApproval.ensureApproved(project, reporter, { autoApproveAll });

    const toDestroy = additionalResources.length > 0
      ? Object.assign(new Project(project.projectConfig, [...project.resourceConfigs, ...additionalResources], project.codifyFiles, project.sourceMaps), { source: project.source })
      : project;
    // Ex: node becomes the Node versions it matches in nvm, fnm or mise (never the version managers themselves)
    const resolveWarnings = await VirtualResourceResolver.resolve(toDestroy, pluginManager, resourceDefinitions, 'destroy', { choose });
    const destroyProject = toDestroy.toDestroyProject();
    const itemWarnings = VirtualResourceResolver.toItemRemovals(destroyProject, resourceDefinitions);
    destroyProject.resolveDependenciesAndCalculateEvalOrder(resourceDefinitions);

    const plan = await ctx.subprocess(ProcessName.PLAN, () =>
      pluginManager.plan(destroyProject)
    )
    plan.warnings.push(...resolveWarnings, ...itemWarnings);

    return { plan, destroyProject };
  }

  private static matchTypeIds(typeIds: string[], validTypeIds: string[]): string[] {
    const result: string[] = [];
    const unsupportedTypeIds: string[] = [];

    for (const typeId of typeIds) {
      if (!typeId.includes('*') && !typeId.includes('?')) {
        const matched = validTypeIds.includes(typeId);
        if (!matched) {
          unsupportedTypeIds.push(typeId);
          continue;
        }

        result.push(typeId)
        continue;
      }

      const matched = validTypeIds.filter((valid) => wildCardMatch(valid, typeId))
      if (matched.length === 0) {
        unsupportedTypeIds.push(typeId);
        continue;
      }

      result.push(...matched);
    }

    if (unsupportedTypeIds.length > 0) {
      throw new Error(`The following resources cannot be destroyed. No plugins found that support the following types:
${JSON.stringify(unsupportedTypeIds)}`);
    }

    return result;
  }

  private static async validateTypeIds(typeIds: string[], project: Project, pluginManager: PluginManager, resourceDefinitions: ResourceDefinitionMap): Promise<void> {
    project.validateTypeIds(resourceDefinitions);

    const unsupportedTypeIds = typeIds.filter((type) => !resourceDefinitions.has(type));
    if (unsupportedTypeIds.length > 0) {
      throw new Error(`The following resources cannot be destroyed. No plugins found that support the following types:
${JSON.stringify(unsupportedTypeIds)}`);
    }
  }

  /**
   * Resources that support multiple instances need identifying values before they can be destroyed (ex: which git
   * repository). Instead of asking for raw values, existing instances are found on the system (same as import all) and
   * the user picks one. The user can always choose to enter the values manually instead.
   */
  private static async getDestroyParameters(
    reporter: Reporter,
    initializeResult: InitializationResult,
    resourceInfoList: ResourceInfo[],
  ): Promise<Array<ResourceConfig>> {
    const { project, pluginManager, resourceDefinitions } = initializeResult;

    // Figure out which resources we need to prompt the user for additional info (based on the resource info)
    const [noPrompt, askPrompt] = resourceInfoList.reduce((result, info) => {
      info.getRequiredParameters().length === 0 ? result[0].push(info) : result[1].push(info);
      return result;
    }, [<ResourceInfo[]>[], <ResourceInfo[]>[]])

    const existingInstances = askPrompt.length > 0
      ? await ctx.subprocess(SubProcessName.FIND_EXISTING_RESOURCES, () => Promise.all(askPrompt.map((info) =>
        DestroyOrchestrator.findExistingInstances(pluginManager, info, resourceDefinitions.get(info.type)?.sensitiveParameters ?? [])
      )))
      : [];

    const selected: ResourceConfig[] = [];
    const enterManually: ResourceInfo[] = [];
    for (const [idx, info] of askPrompt.entries()) {
      const instances = existingInstances[idx];
      if (instances.length === 0) {
        enterManually.push(info);
        continue;
      }

      const choice = await reporter.promptOptions(
        `Multiple instances of "${info.type}" can exist. Which one would you like to destroy?`,
        [...instances.map((i) => i.label), 'Enter the values manually'],
      );

      if (choice < instances.length) {
        selected.push(instances[choice].resource);
      } else {
        enterManually.push(info);
      }
    }

    let userSupplied: ResourceConfig[] = [];
    if (enterManually.length > 0) {
      enterManually.forEach((info) => {
        const matchedResources = project.findAll(info.type);
        if (matchedResources.length > 0) {
          info.attachDefaultValues(matchedResources[0]);
        }
      })

      await reporter.displayImportWarning(enterManually.map((r) => r.type), noPrompt.map((r) => r.type));
      userSupplied = await reporter.promptUserForValues(enterManually, PromptType.DESTROY);
    }

    return [
      ...noPrompt.map((info) => new ResourceConfig({ type: info.type })),
      ...selected,
      ...userSupplied,
    ]
  }

  /**
   * Find the instances of a resource that exist on the system using the plugin's findInstances (discovery only, separate
   * from import so resources that can't be imported can still be discovered). Each instance is labelled by the values
   * required to identify it. Returns an empty list if no instances are found or the plugin doesn't support discovery.
   */
  private static async findExistingInstances(
    pluginManager: PluginManager,
    info: ResourceInfo,
    sensitiveParameters: string[],
  ): Promise<Array<{ label: string; resource: ResourceConfig }>> {
    // Never list the values of a resource that is entirely sensitive
    if (sensitiveParameters.includes('*')) {
      return [];
    }

    let imported: ResourceConfig[];
    try {
      const response = await pluginManager.findInstances(info.type);
      imported = (response.result ?? []).map((r) => ResourceConfig.fromJson(r));
    } catch (error) {
      ctx.debug(`Unable to find existing instances of ${info.type}: ${error}`);
      return [];
    }

    const requiredNames = info.getRequiredParameters().map((p) => p.name);
    const seen = new Set<string>();
    const labelCounts = new Map<string, number>();

    return imported
      // The imported instance is used as is: it contains every value the plugin needs to match it on the system
      .filter((resource) => {
        const key = JSON.stringify(resource.parameters);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .map((resource) => {
        const baseLabel = requiredNames
          .filter((name) => resource.parameters[name] !== undefined)
          .map((name) => `${name}: ${sensitiveParameters.includes(name) ? '********' : JSON.stringify(resource.parameters[name])}`)
          .join(', ') || resource.type;

        // Keep labels unique when instances only differ in values that aren't shown
        const count = (labelCounts.get(baseLabel) ?? 0) + 1;
        labelCounts.set(baseLabel, count);

        return { label: count > 1 ? `${baseLabel} (${count})` : baseLabel, resource };
      });
  }

}
