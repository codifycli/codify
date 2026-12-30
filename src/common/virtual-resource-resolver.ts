import { type Project } from '../entities/project.js';
import { type ResolveResponseData } from '@codifycli/schemas';

import { ResourceConfig } from '../entities/resource-config.js';
import { ctx } from '../events/context.js';
import { type PluginManager, type ResourceDefinitionMap } from '../plugins/plugin-manager.js';
import { type MergeWarning, TemplateResourceMerger } from '../templates/template-resource-merger.js';

// Resolving can add required resources that are virtual themselves (pnpm requires node). Never more than a few rounds.
const MAX_ROUNDS = 10;

/**
 * Replaces the virtual resources of a project (ResourceDefinition.virtual, ex: node) by the resources their plugin
 * resolves them to on this machine (the `resolve` message): nothing when what they stand for is installed, else
 * resources of the installer the user has or the default one (ex: nvm with Node 22 added).
 *
 * A resolved resource that matches one the project has (the plugin's `match`) is merged into it like a template
 * resource, and the project's values win. Others are added where the virtual resource was, with its dependsOn, os,
 * distro and origins. References to the virtual resource (dependsOn, requires) point to the resources it resolved to
 * (Project.virtualResolutions).
 */
export const VirtualResourceResolver = {
  isVirtual(type: string, resourceDefinitions: ResourceDefinitionMap): boolean {
    return resourceDefinitions.get(type)?.virtual === true;
  },

  /**
   * Resolves every virtual resource. For an apply, the required resources of what they resolved to are added after each
   * round (only those: a virtual resource that is already installed adds nothing). Returns plan warnings.
   */
  async resolve(
    project: Project,
    pluginManager: PluginManager,
    resourceDefinitions: ResourceDefinitionMap,
    intent: 'apply' | 'destroy',
    options: { choose?: ChooseFromResolution } = {},
  ): Promise<string[]> {
    const warnings: string[] = [];

    for (let round = 0; round < MAX_ROUNDS; round++) {
      const virtual = project.resourceConfigs.filter((r) => VirtualResourceResolver.isVirtual(r.type, resourceDefinitions));
      if (virtual.length === 0) {
        return warnings;
      }

      // One at a time: a resource added for one can be merged into by the next (two templates both needing node)
      for (const resource of virtual) {
        warnings.push(...await resolveOne(project, pluginManager, resourceDefinitions, resource, intent, options.choose));
      }

      if (intent === 'apply') {
        project.addRequiredResources(resourceDefinitions);
      }
    }

    throw new Error(`Virtual resources kept resolving to other virtual resources: ${project.resourceConfigs.filter((r) => VirtualResourceResolver.isVirtual(r.type, resourceDefinitions)).map((r) => r.id).join(', ')}`);
  },

  /**
   * Destroy projects: the resources added for a virtual resource only remove the items it matched (ex: Node 22 from
   * nvm), never the installer. Planned as item removals (Project.setItemRemoval); resources without item parameters are
   * left out with a warning.
   */
  toItemRemovals(project: Project, resourceDefinitions: ResourceDefinitionMap): string[] {
    const warnings: string[] = [];

    for (const id of project.virtualResolutions.flatMap((v) => v.addedIds)) {
      const resource = project.stateConfigs?.find((s) => s.key === id);
      if (!resource) {
        continue;
      }

      const itemParameters = resourceDefinitions.get(resource.type)?.destroy?.itemParameters ?? [];
      if (itemParameters.every((p) => resource.parameters[p] === undefined)) {
        project.removeFromDestroy(id);
        warnings.push(`${id} is kept: Codify can't remove only what ${resource.resolvedFor.map((r) => r.id).join(', ')} needs from it.`);
        continue;
      }

      const desired = { ...resource.parameters };
      for (const parameter of itemParameters) {
        if (desired[parameter] !== undefined) {
          desired[parameter] = [];
        }
      }

      project.setItemRemoval(id, resource.parameters, desired);
    }

    return warnings;
  },
};

/**
 * Destroy only: the user picks what to remove from the resolve response's `choices`. Returns the resources to remove
 * (the response's `resources` are what the config matches). Throws to stop the destroy.
 */
export type ChooseFromResolution = (virtual: ResourceConfig, response: ResolveResponseData) => Promise<ResolveResponseData['resources']>;

async function resolveOne(
  project: Project,
  pluginManager: PluginManager,
  resourceDefinitions: ResourceDefinitionMap,
  virtual: ResourceConfig,
  intent: 'apply' | 'destroy',
  choose?: ChooseFromResolution,
): Promise<string[]> {
  const providers = resourceDefinitions.get(virtual.type)?.providers ?? [];
  const others = () => project.resourceConfigs.filter((r) => r !== virtual);
  const resolved = await pluginManager.resolve(virtual, intent, others().filter((r) => providers.includes(r.type)));
  const response = intent === 'destroy' && choose && (resolved.choices?.length ?? 0) > 0
    ? { ...resolved, resources: await choose(virtual, resolved) }
    : resolved;

  const warnings = [...response.notes ?? []];
  const added: ResourceConfig[] = [];
  const resourceIds: string[] = [];

  for (const resolved of response.resources) {
    const resource = new ResourceConfig({ ...resolved.core, ...resolved.parameters });
    // What it was resolved for: a merged resource gains the virtual resource's origins (templates), not the file's
    resource.origins = virtual.origins.map((o) => ({ templates: [...o.templates] }));
    const resolvedFor = { id: virtual.id, ...(resolved.reason && { reason: resolved.reason }) };

    // The resources it resolves to go to the virtual resource's target, and only merge with resources there
    resource.declaredTarget = virtual.declaredTarget;
    resource.target = virtual.target;
    const candidates = [...others(), ...added].filter((r) => r.type === resource.type && r.target === resource.target);
    const named = resolved.core.name ? candidates.find((c) => c.name === resolved.core.name) : undefined;
    const match = named ?? (candidates.length > 0 ? await TemplateResourceMerger.findMatch(resource, candidates, pluginManager) : null);

    if (match) {
      warnings.push(...TemplateResourceMerger.mergeInto(match, resource).map((w) => formatMergeWarning(w, virtual.id)));
      match.resolvedFor.push(resolvedFor);
      resourceIds.push(match.key);
      ctx.debug(`Resolved ${virtual.id} into ${match.id}`);
      continue;
    }

    resource.dependsOn = [...virtual.dependsOn];
    resource.inheritedDependsOn = [...virtual.inheritedDependsOn];
    resource.os = virtual.os;
    resource.distro = virtual.distro;
    resource.requiredBy = [...virtual.requiredBy];
    resource.resolvedFor.push(resolvedFor);
    // Unnamed resources of the same type are told apart by name (ex: a mise-tool for python and one for node)
    if ([...others(), ...added].some((r) => r.key === resource.key)) {
      resource.setName(virtual.name ?? virtual.type);
    }

    added.push(resource);
    resourceIds.push(resource.key);
    ctx.debug(`Resolved ${virtual.id} to ${resource.id}${resolved.reason ? ` (${resolved.reason})` : ''}`);
  }

  project.replaceVirtualResource(virtual, added, {
    id: virtual.id,
    type: virtual.type,
    resourceIds,
    addedIds: added.map((r) => r.key),
    satisfied: response.satisfied,
  });

  if (intent === 'apply' && response.satisfied.length > 0) {
    ctx.debug(`${virtual.id} is already installed: ${response.satisfied.map((s) => `${s.item} ${s.by}`).join(', ')}`);
  }

  return warnings;
}

function formatMergeWarning(warning: MergeWarning, virtualId: string): string {
  const format = (value: unknown) => JSON.stringify(value);
  return `${warning.resourceId}: "${warning.parameter}" stays ${format(warning.keptValue)}. ${virtualId} would set ${format(warning.droppedValue)}.`;
}
