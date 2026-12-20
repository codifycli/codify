import { ResourceOperation, ResourceOs } from '@codifycli/schemas';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ResourcePlan } from '../entities/plan.js';
import { Project } from '../entities/project.js';
import { ResourceConfig } from '../entities/resource-config.js';
import { ctx } from '../events/context.js';
import { Host } from '../targets/host.js';
import { type IPlugin } from './plugin.js';
import { PluginManager } from './plugin-manager.js';

function resourcePlan(type: string, operation = ResourceOperation.CREATE): ResourcePlan {
  return new ResourcePlan({ isStateful: false, operation, parameters: [], planId: type, resourceType: type });
}

function fakePlugin(onApply: (plan: ResourcePlan) => void = () => {}): IPlugin & { applied: string[]; imported: string[] } {
  const applied: string[] = [];
  const imported: string[] = [];
  return {
    applied,
    async apply(plan: ResourcePlan) {
      applied.push(plan.resourceType);
      onApply(plan);
    },
    async import(config: { core: { type: string } }) {
      imported.push(config.core.type);
      return { request: config, result: [] };
    },
    imported,
    kill: vi.fn(),
    async plan(request: { core: { type: string } }) {
      return resourcePlan(request.core.type);
    },
  } as unknown as IPlugin & { applied: string[]; imported: string[] };
}

function manager(local: IPlugin, types: string[]): PluginManager {
  const pluginManager = new PluginManager();
  const internals = pluginManager as unknown as { plugins: Map<string, IPlugin>; resourceToPluginMapping: Map<string, string> };
  internals.plugins.set('default', local);
  for (const type of types) internals.resourceToPluginMapping.set(type, 'default');
  return pluginManager;
}

function project(types: string[]): Project {
  const result = new Project(null, types.map((type) => new ResourceConfig({ type })), []);
  result.resolveDependenciesAndCalculateEvalOrder();
  return result;
}

describe('PluginManager.apply', () => {
  afterEach(() => Host.use(null));

  it('stops after a resource that asks for a restart', async () => {
    const plugin = fakePlugin((plan) => {
      if (plan.resourceType === 'wsl') ctx.rebootRequested('default', { reason: 'WSL needs a restart.', resourceType: 'wsl' });
    });
    const pluginManager = manager(plugin, ['wsl', 'git', 'nvm']);
    const p = project(['wsl', 'git', 'nvm']);
    const plan = await pluginManager.plan(p);

    const result = await pluginManager.apply(p, plan);

    expect(plugin.applied).toEqual(['wsl']);
    expect(result.reboot).toEqual({ notApplied: ['git', 'nvm'], reason: 'WSL needs a restart.', resourceKey: 'wsl', resourceType: 'wsl' });
    expect(result.entries.map((e) => [e.id, e.status])).toEqual([['wsl', 'success'], ['git', 'skipped'], ['nvm', 'skipped']]);
  });

  it('lets a hook plan the remaining resources again or skip them', async () => {
    const plugin = fakePlugin();
    const pluginManager = manager(plugin, ['wsl', 'git', 'nvm']);
    const p = project(['wsl', 'git', 'nvm']);
    const plan = await pluginManager.plan(p);

    const hook = vi.fn(async (applied: ResourcePlan, run: { remaining: string[] }) => applied.resourceType === 'wsl'
      ? { replaced: [resourcePlan('git', ResourceOperation.NOOP)], skip: ['nvm'] }
      : undefined);
    pluginManager.onResourceApplied(hook);

    const result = await pluginManager.apply(p, plan);

    expect(hook.mock.calls[0][1].remaining).toEqual(['git', 'nvm']);
    expect(plan.getResourcePlan('git')!.operation).toBe(ResourceOperation.NOOP);
    expect(plugin.applied).toEqual(['wsl', 'git']);
    expect(result.entries.find((e) => e.id === 'nvm')?.status).toBe('skipped');
  });
});

describe('Routing by target', () => {
  afterEach(() => Host.use(null));

  it('imports from the plugins of the target', async () => {
    Host.simulate(ResourceOs.WINDOWS);
    const local = fakePlugin();
    const wsl = fakePlugin();
    const pluginManager = manager(local, ['git']);
    pluginManager.setTargetPluginsFactory(() => ({ dispose: vi.fn(), get: async () => wsl }));

    await pluginManager.importResource({ core: { type: 'git' }, parameters: {} }, false, 'wsl:Ubuntu');
    await pluginManager.importResource({ core: { type: 'git' }, parameters: {} }, false, 'windows');

    expect(wsl.imported).toEqual(['git']);
    expect(local.imported).toEqual(['git']);
  });

  it('drops the plugins of a target when it is reset', async () => {
    const disposed = vi.fn();
    const factory = vi.fn(() => ({ dispose: disposed, get: async () => fakePlugin() }));
    const pluginManager = manager(fakePlugin(), ['git']);
    pluginManager.setTargetPluginsFactory(factory);

    await pluginManager.importResource({ core: { type: 'git' }, parameters: {} }, false, 'wsl:Ubuntu');
    pluginManager.resetTarget('wsl:Ubuntu');
    await pluginManager.importResource({ core: { type: 'git' }, parameters: {} }, false, 'wsl:Ubuntu');

    expect(disposed).toHaveBeenCalledTimes(1);
    expect(factory).toHaveBeenCalledTimes(2);
  });
});
