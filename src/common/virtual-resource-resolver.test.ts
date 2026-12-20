import { ResolveResponseData, ResourceDefinition } from '@codifycli/schemas';
import { describe, expect, it } from 'vitest';

import { Project } from '../entities/project.js';
import { ResourceConfig } from '../entities/resource-config.js';
import { PluginManager } from '../plugins/plugin-manager.js';
import { VirtualResourceResolver } from './virtual-resource-resolver.js';

const definitions = new Map<string, ResourceDefinition>([
  ['node', { type: 'node', dependencies: [], virtual: true, providers: ['nvm', 'fnm', 'mise-tool'], requires: [] }],
  ['nvm', { type: 'nvm', dependencies: [], requires: [], destroy: { itemParameters: ['nodeVersions'] } }],
  ['fnm', { type: 'fnm', dependencies: [], requires: ['homebrew'], destroy: { itemParameters: ['nodeVersions'] } }],
  ['mise-tool', { type: 'mise-tool', dependencies: [], requires: [], destroy: { itemParameters: ['versions'] } }],
  ['homebrew', { type: 'homebrew', dependencies: [], requires: [] }],
  ['pnpm', { type: 'pnpm', dependencies: [], requires: ['node'] }],
  ['curl', { type: 'curl', dependencies: [], requires: [] }],
]);

interface ResolveCall {
  declared: string[];
  intent: string;
  type: string;
}

/**
 * A plugin manager whose resolve answers with `answer` and records the calls. match: every resource of the same type
 * matches, except mise-tool (allowMultiple: same tool).
 */
function pluginManager(answer: (resource: ResourceConfig) => Partial<ResolveResponseData>, calls: ResolveCall[] = []): PluginManager {
  return {
    async resolve(resource: ResourceConfig, intent: string, declared: ResourceConfig[]) {
      calls.push({ type: resource.type, intent, declared: declared.map((d) => d.id) });
      return { satisfied: [], resources: [], notes: [], ...answer(resource) };
    },
    async match(resource: ResourceConfig, array: ResourceConfig[]) {
      const match = array.find((r) => r.type === resource.type
        && (r.type !== 'mise-tool' || r.parameters.tool === resource.parameters.tool));
      return match ? ResourceConfig.fromJson(match.toJson()) : null;
    },
  } as unknown as PluginManager;
}

function project(...configs: Array<Record<string, unknown>>): Project {
  return Project.create(configs.map((c) => new ResourceConfig(c as never)), []);
}

const ids = (p: Project) => p.resourceConfigs.map((r) => r.id);

describe('VirtualResourceResolver', () => {
  it('removes a virtual resource that is already installed, and what depends on it depends on nothing', async () => {
    const p = project({ type: 'curl' }, { type: 'node', version: '>=22' }, { type: 'pnpm', dependsOn: ['node'] });

    const warnings = await VirtualResourceResolver.resolve(p, pluginManager(() => ({
      satisfied: [{ item: 'node', by: '24.1.0 (~/.local/share/mise/installs/node/24/bin/node)' }],
    })), definitions, 'apply');

    expect(warnings).toEqual([]);
    expect(ids(p)).toEqual(['curl', 'pnpm']);
    expect(p.virtualResolutions).toEqual([{
      id: 'node',
      type: 'node',
      resourceIds: [],
      addedIds: [],
      satisfied: [{ item: 'node', by: '24.1.0 (~/.local/share/mise/installs/node/24/bin/node)' }],
    }]);

    // pnpm requires node: it isn't added again
    p.addRequiredResources(definitions);
    expect(ids(p)).toEqual(['curl', 'pnpm']);

    p.resolveDependenciesAndCalculateEvalOrder(definitions);
    expect(p.resourceConfigs.find((r) => r.id === 'pnpm')!.dependencyIds).toEqual([]);
  });

  it('adds the resource it resolves to where it was, with its dependsOn and os, and adds what that one requires', async () => {
    const p = project({ type: 'curl' }, { type: 'node', version: '22', dependsOn: ['curl'], os: ['macOS'] }, { type: 'pnpm' });

    await VirtualResourceResolver.resolve(p, pluginManager(() => ({
      resources: [{ core: { type: 'fnm' }, parameters: { nodeVersions: ['22'], global: 'current' }, reason: 'fnm is installed' }],
    })), definitions, 'apply');

    expect(ids(p)).toEqual(['homebrew', 'curl', 'fnm', 'pnpm']);
    const fnm = p.resourceConfigs.find((r) => r.id === 'fnm')!;
    expect(fnm.parameters).toEqual({ nodeVersions: ['22'], global: 'current' });
    expect(fnm.dependsOn).toEqual(['curl']);
    expect(fnm.os).toEqual(['macOS']);
    expect(fnm.resolvedFor).toEqual([{ id: 'node', reason: 'fnm is installed' }]);
    expect(p.resourceConfigs.find((r) => r.id === 'homebrew')!.requiredBy).toEqual(['fnm']);

    // pnpm requires node: it depends on fnm
    p.resolveDependenciesAndCalculateEvalOrder(definitions);
    expect(p.resourceConfigs.find((r) => r.id === 'pnpm')!.dependencyIds).toEqual(['fnm']);
    expect(p.evaluationOrder!.indexOf('fnm')).toBeLessThan(p.evaluationOrder!.indexOf('pnpm'));
  });

  it('merges into a declared provider, whose values win', async () => {
    const calls: ResolveCall[] = [];
    const p = project(
      { type: 'nvm', nodeVersions: ['20'], global: '20' },
      { type: 'node', version: '>=22' },
      { type: 'curl', dependsOn: ['node'] },
    );

    const warnings = await VirtualResourceResolver.resolve(p, pluginManager(() => ({
      resources: [{ core: { type: 'nvm' }, parameters: { nodeVersions: ['>=22'], global: 'current' }, reason: 'nvm is in your config' }],
      notes: ['node >=22 is added to your nvm config, which keeps 20 as the default.'],
    }), calls), definitions, 'apply');

    expect(calls).toEqual([{ type: 'node', intent: 'apply', declared: ['nvm'] }]);
    expect(ids(p)).toEqual(['nvm', 'curl']);
    expect(p.resourceConfigs[0].parameters).toEqual({ nodeVersions: ['20', '>=22'], global: '20' });
    expect(p.resourceConfigs[0].resolvedFor).toEqual([{ id: 'node', reason: 'nvm is in your config' }]);
    expect(warnings).toEqual([
      'node >=22 is added to your nvm config, which keeps 20 as the default.',
      'nvm: "global" stays "20". node would set "current".',
    ]);

    p.resolveDependenciesAndCalculateEvalOrder(definitions);
    expect(p.resourceConfigs.find((r) => r.id === 'curl')!.dependencyIds).toEqual(['nvm']);
  });

  it('merges a second virtual resource into what the first one added', async () => {
    const p = project({ type: 'node', name: 'site', version: '22' }, { type: 'node', name: 'docs', version: '24' });

    await VirtualResourceResolver.resolve(p, pluginManager((r) => ({
      resources: [{ core: { type: 'nvm' }, parameters: { nodeVersions: [r.parameters.version] } }],
    })), definitions, 'apply');

    expect(ids(p)).toEqual(['nvm']);
    expect(p.resourceConfigs[0].parameters).toEqual({ nodeVersions: ['22', '24'] });
    expect(p.resourceConfigs[0].resolvedFor.map((r) => r.id)).toEqual(['node.site', 'node.docs']);
  });

  it('names a resource that would share its id with an unrelated one', async () => {
    const p = project({ type: 'mise-tool', tool: 'python', versions: ['3.12'] }, { type: 'node' });

    await VirtualResourceResolver.resolve(p, pluginManager(() => ({
      resources: [{ core: { type: 'mise-tool' }, parameters: { tool: 'node', versions: ['current'] } }],
    })), definitions, 'apply');

    expect(ids(p)).toEqual(['mise-tool', 'mise-tool.node']);
  });

  it('resolves a virtual resource that another resource requires', async () => {
    const p = project({ type: 'pnpm' });
    p.addRequiredResources(definitions);
    expect(ids(p)).toEqual(['node', 'pnpm']);

    await VirtualResourceResolver.resolve(p, pluginManager(() => ({
      resources: [{ core: { type: 'fnm' }, parameters: { nodeVersions: ['current'] } }],
    })), definitions, 'apply');

    expect(ids(p)).toEqual(['homebrew', 'fnm', 'pnpm']);
    const fnm = p.resourceConfigs.find((r) => r.id === 'fnm')!;
    expect(fnm.requiredBy).toEqual(['pnpm']);
    expect(fnm.resolvedFor).toEqual([{ id: 'node' }]);
  });

  it('only removes the matched items from what a destroy resolves to, never the installer', async () => {
    const p = project({ type: 'node', version: '22' }, { type: 'curl' });

    const warnings = await VirtualResourceResolver.resolve(p, pluginManager(() => ({
      resources: [
        { core: { type: 'fnm' }, parameters: { nodeVersions: ['22'] } },
        { core: { type: 'homebrew' }, parameters: {} },
      ],
    })), definitions, 'destroy');
    expect(warnings).toEqual([]);

    const destroyProject = p.toDestroyProject();
    const itemWarnings = VirtualResourceResolver.toItemRemovals(destroyProject, definitions);

    expect(itemWarnings).toEqual(['homebrew is kept: Codify can\'t remove only what node needs from it.']);
    expect(destroyProject.stateConfigs!.map((r) => [r.id, r.parameters])).toEqual([
      ['fnm', { nodeVersions: ['22'] }],
      ['curl', {}],
    ]);
    expect(destroyProject.resourceConfigs.map((r) => [r.id, r.parameters])).toEqual([['fnm', { nodeVersions: [] }]]);
  });

  it('lets the user choose from what a destroy offers', async () => {
    const p = project({ type: 'node' });
    const choices = [{ resource: { core: { type: 'fnm' }, parameters: {} }, parameter: 'nodeVersions', items: [{ value: '20.1.0', selected: false }] }];
    const seen: unknown[] = [];

    await VirtualResourceResolver.resolve(p, pluginManager(() => ({ choices })), definitions, 'destroy', {
      async choose(virtual, response) {
        seen.push([virtual.id, response.choices]);
        return [{ core: { type: 'fnm' }, parameters: { nodeVersions: ['20.1.0'] } }];
      },
    });

    expect(seen).toEqual([['node', choices]]);
    expect(p.resourceConfigs.map((r) => [r.id, r.parameters])).toEqual([['fnm', { nodeVersions: ['20.1.0'] }]]);
  });

  it('does nothing without virtual resources', async () => {
    const calls: ResolveCall[] = [];
    const p = project({ type: 'curl' }, { type: 'nvm' });

    await VirtualResourceResolver.resolve(p, pluginManager(() => ({}), calls), definitions, 'apply');
    expect(calls).toEqual([]);
    expect(ids(p)).toEqual(['curl', 'nvm']);
  });
});
