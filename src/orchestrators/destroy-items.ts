import { type ResourceDefinition, ResourceOperation, type ResourceTarget } from '@codifycli/schemas';
import { isDeepStrictEqual } from 'node:util';

import { Plan, ResourcePlan } from '../entities/plan.js';
import type { Project } from '../entities/project.js';
import { ResourceConfig } from '../entities/resource-config.js';
import { SubProcessName, ctx } from '../events/context.js';
import type { PluginManager, ResourceDefinitionMap } from '../plugins/plugin-manager.js';
import type { Reporter } from '../ui/reporters/reporter.js';

/** One item of a resource that can be removed on its own (ex: the formula `git-lfs` of homebrew) */
export interface DestroyItem {
  parameter: string;
  value: unknown;
  label: string;
  /** In the config being destroyed. Selected by default. */
  declared: boolean;
  /** Shown next to the label (ex: the version manager a Node.js version is in). Defaults to the parameter, when several */
  description?: string;
}

export interface DestroyItemsRequest {
  resourceId: string;
  /** The resource's key (its id prefixed with its target on Windows hosts). Older callers only set resourceId */
  resourceKey?: string;
  type: string;
  items: DestroyItem[];
  /** False for resources that can't be removed themselves (apt, npm): only their items can be removed */
  canDestroyResource: boolean;
  /**
   * Items installed on the system that aren't listed (ex: the other formulae of homebrew). They are removed too when
   * the resource itself is destroyed. Null when unknown.
   */
  otherItemCount: null | number;
  /** Shown above the list (ex: a Node.js that isn't in a version manager and stays) */
  notes?: string[];
}

export interface DestroyItemsSelection {
  /** Destroy the resource itself (and every item). `items` is ignored. */
  destroyResource: boolean;
  items: DestroyItem[];
}

/**
 * Resources that manage a list of items (package managers, version managers: `destroy.itemParameters` in their
 * definition) take every item with them when they are destroyed. Before a destroy, the user chooses which items to
 * remove, or to remove the resource itself.
 *
 * - Items in the config being destroyed are listed and selected. Otherwise (ex: `codify uninstall homebrew`) the items
 *   installed on the system are listed, none selected.
 * - Removing items is planned as a modify in stateful mode (state: the listed items, desired: without the selected
 *   ones), so the plugin only removes those. Selecting nothing leaves the resource out of the destroy.
 * - Resources that can't be removed themselves (`destroy.mode: 'itemsOnly'`: apt, npm) only offer their items. Their destroy plan
 *   is already a removal of the declared items (or nothing when none are declared).
 * - Runs that can't prompt (reporters without promptDestroyItems, -y) keep the destroy plan as before.
 */
export const DestroyItemSelector = {
  async select(
    plan: Plan,
    project: Project,
    pluginManager: PluginManager,
    resourceDefinitions: ResourceDefinitionMap,
    reporter: Reporter,
  ): Promise<Plan> {
    if (!reporter.promptDestroyItems) {
      return plan;
    }

    const candidates = plan.resources.filter((r) => {
      const definition = resourceDefinitions.get(r.resourceType);
      return (definition?.destroy?.itemParameters?.length ?? 0) > 0
        && (r.operation === ResourceOperation.DESTROY || definition?.destroy?.mode === 'itemsOnly');
    });
    if (candidates.length === 0) {
      return plan;
    }

    const requests = await ctx.subprocess(SubProcessName.FIND_EXISTING_RESOURCES, () => Promise.all(candidates.map((resourcePlan) => buildRequest(
      resourcePlan,
      project.stateConfigs?.find((s) => s.key === resourcePlan.key),
      resourceDefinitions.get(resourcePlan.resourceType)!,
      pluginManager,
    ))));

    const replanIds: string[] = [];
    const removedIds = new Set<string>();
    for (const request of requests) {
      // Nothing to choose from (ex: apt with nothing found)
      if (!request.canDestroyResource && request.items.length === 0) {
        continue;
      }

      const selection = await reporter.promptDestroyItems(request);
      if (!selection || (selection.destroyResource && request.canDestroyResource)) {
        continue;
      }

      // By key: the same type can be destroyed on Windows and in WSL in one run
      const key = request.resourceKey ?? request.resourceId;
      if (selection.items.length === 0) {
        project.removeFromDestroy(key);
        removedIds.add(key);
        continue;
      }

      const { state, desired } = itemRemovalConfigs(request, selection, project.stateConfigs!.find((s) => s.key === key)!);
      project.setItemRemoval(key, state, desired);
      replanIds.push(key);
    }

    if (replanIds.length === 0 && removedIds.size === 0) {
      return plan;
    }

    const replanned = replanIds.length > 0
      ? await ctx.subprocess(SubProcessName.GENERATE_PLAN, () => pluginManager.planResources(project, replanIds))
      : [];

    const result = new Plan([
      ...plan.resources.filter((r) => !removedIds.has(r.key) && !replanIds.includes(r.key)),
      ...replanned,
    ], project);
    result.warnings = plan.warnings;
    result.notices = plan.notices;
    result.sortByEvalOrder(project.evaluationOrder);

    return result;
  },
};

/**
 * Resources that Codify never removes (`destroy.mode: 'never'`: curl, cloned git repositories) are left out of a destroy.
 * Their plugin can't remove them, so planning their destroy would only fail (the check after the destroy finds them
 * still there) and skip the resources they depend on. The plan gets a warning for each one instead.
 */
export function keepNeverDestroyed(plan: Plan, project: Project, resourceDefinitions: ResourceDefinitionMap): Plan {
  const kept = plan.resources.filter((r) => r.operation === ResourceOperation.DESTROY
    && resourceDefinitions.get(r.resourceType)?.destroy?.mode === 'never');
  if (kept.length === 0) {
    return plan;
  }

  for (const r of kept) {
    project.removeFromDestroy(r.key);
  }

  const keptKeys = new Set(kept.map((r) => r.key));
  const result = new Plan(plan.resources.filter((r) => !keptKeys.has(r.key)), project);
  result.warnings = [
    ...plan.warnings,
    ...kept.map((r) => `${r.id} is kept: Codify doesn't remove it. Delete it yourself if you no longer need it.`),
  ];
  result.notices = plan.notices;
  return result;
}

async function buildRequest(
  resourcePlan: ResourcePlan,
  stateConfig: ResourceConfig | undefined,
  definition: ResourceDefinition,
  pluginManager: PluginManager,
): Promise<DestroyItemsRequest> {
  const itemParameters = definition.destroy!.itemParameters!;
  const state = stateConfig?.parameters ?? {};
  const installed = await findInstalledItems(stateConfig ?? new ResourceConfig({ type: resourcePlan.resourceType }), itemParameters, pluginManager, resourcePlan.target);
  const declaresItems = itemParameters.some((p) => Array.isArray(state[p]) && (state[p] as unknown[]).length > 0);

  const items: DestroyItem[] = itemParameters.flatMap((parameter) => {
    // The plan only keeps the declared items that are installed, in the form the plugin returns them
    const values = declaresItems
      ? asArray(resourcePlan.parameters.find((p) => p.name === parameter)?.previousValue ?? state[parameter])
      : asArray(installed?.[parameter]);

    return values.map((value) => ({ declared: declaresItems, label: itemLabel(value), parameter, value }));
  });

  const installedCount = installed
    ? itemParameters.reduce((sum, p) => sum + asArray(installed[p]).length, 0)
    : null;

  return {
    canDestroyResource: definition.destroy?.mode !== 'itemsOnly',
    items,
    otherItemCount: installedCount === null ? null : Math.max(0, installedCount - items.length),
    resourceId: resourcePlan.id,
    resourceKey: resourcePlan.key,
    type: resourcePlan.resourceType,
  };
}

/** The items installed on the system (an import of the item parameters). Null if they can't be found. */
async function findInstalledItems(
  stateConfig: ResourceConfig,
  itemParameters: string[],
  pluginManager: PluginManager,
  target?: ResourceTarget,
): Promise<null | Record<string, unknown>> {
  try {
    const response = await pluginManager.importResource({
      core: stateConfig.core(),
      parameters: {
        ...stateConfig.parameters,
        ...Object.fromEntries(itemParameters.map((p) => [p, null])),
      },
    }, false, target ?? stateConfig.target);

    return response.result?.[0]?.parameters ?? null;
  } catch (error) {
    ctx.debug(`Unable to find the installed items of ${stateConfig.id}: ${error}`);
    return null;
  }
}

/**
 * State: the listed items of the parameters with a selected item (other parameters aren't managed), plus the other
 * values of the config. Desired: the same without the selected items.
 */
export function itemRemovalConfigs(
  request: DestroyItemsRequest,
  selection: DestroyItemsSelection,
  stateConfig: ResourceConfig,
): { desired: Record<string, unknown>; state: Record<string, unknown> } {
  const itemParameters = new Set(request.items.map((i) => i.parameter));
  const others = Object.fromEntries(Object.entries(stateConfig.parameters).filter(([k]) => !itemParameters.has(k)));

  const state: Record<string, unknown> = { ...others };
  const desired: Record<string, unknown> = { ...others };

  for (const parameter of itemParameters) {
    const selected = selection.items.filter((i) => i.parameter === parameter);
    if (selected.length === 0) {
      continue;
    }

    const listed = request.items.filter((i) => i.parameter === parameter).map((i) => i.value);
    state[parameter] = listed;
    desired[parameter] = listed.filter((v) => !selected.some((s) => isDeepStrictEqual(s.value, v)));
  }

  return { desired, state };
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function itemLabel(value: unknown): string {
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const name = ['name', 'package', 'id', 'version'].map((k) => record[k]).find((v) => typeof v === 'string');
    return (name as string | undefined) ?? JSON.stringify(value);
  }

  return String(value);
}

/** One line summary of what the user chose (logged after the prompt) */
export function describeDestroySelection(request: DestroyItemsRequest, selection: DestroyItemsSelection | null): string {
  if (!selection || selection.destroyResource) {
    return `${request.type} itself`;
  }

  return selection.items.length > 0 ? selection.items.map((i) => i.label).join(', ') : 'nothing';
}

/**
 * Reads a typed answer (Plain reporter): `1` for the resource itself (when it can be destroyed, the items follow),
 * the numbers of the items, comma or space separated, `none` for nothing. An empty answer keeps the default (the items in the config). Returns an error message
 * for an invalid answer.
 */
export function parseDestroySelection(request: DestroyItemsRequest, answer: string): DestroyItemsSelection | string {
  const trimmed = answer.trim().toLowerCase();
  if (trimmed === '') {
    return { destroyResource: false, items: request.items.filter((i) => i.declared) };
  }

  if (trimmed === 'none') {
    return { destroyResource: false, items: [] };
  }

  const numbers = trimmed.split(/[\s,]+/).filter(Boolean).map(Number);
  const offset = request.canDestroyResource ? 1 : 0;
  const max = request.items.length + offset;
  if (numbers.some((n) => !Number.isInteger(n) || n < 1 || n > max)) {
    return `Enter numbers between 1 and ${max}, separated by commas`;
  }

  return {
    destroyResource: request.canDestroyResource && numbers.includes(1),
    items: request.items.filter((_, idx) => numbers.includes(idx + 1 + offset)),
  };
}

/** The choice that destroys the resource itself, with how many other items go with it */
export function destroyResourceLabel(request: DestroyItemsRequest): string {
  if (request.otherItemCount === null) {
    return `${request.type} itself, and everything it manages`;
  }

  return request.otherItemCount > 0
    ? `${request.type} itself: also removes ${request.otherItemCount} other item${request.otherItemCount === 1 ? '' : 's'}`
    : `${request.type} itself`;
}
