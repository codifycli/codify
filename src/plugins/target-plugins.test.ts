import { ResourceOperation, ResourceOs } from '@codifycli/schemas';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ResourcePlan } from '../entities/plan.js';
import { Project } from '../entities/project.js';
import { ResourceConfig } from '../entities/resource-config.js';
import { Host } from '../targets/host.js';
import { type IPlugin } from './plugin.js';
import { PluginManager } from './plugin-manager.js';
import { TargetNotAvailableError, isLocalTarget } from './target-plugins.js';

function fakePlugin(name: string): IPlugin & { planned: string[] } {
  const planned: string[] = [];
  return {
    planned,
    async plan(request) {
      planned.push(request.core.type);
      return new ResourcePlan({
        planId: name, resourceType: request.core.type, operation: ResourceOperation.CREATE, isStateful: false, parameters: [],
      });
    },
    async validate() {
      return { resourceValidations: [] };
    },
    kill: vi.fn(),
  } as unknown as IPlugin & { planned: string[] };
}

/** A manager whose `default` plugin owns git and vscode, without starting processes */
function manager(local: IPlugin): PluginManager {
  const pluginManager = new PluginManager();
  const internals = pluginManager as unknown as { plugins: Map<string, IPlugin>; resourceToPluginMapping: Map<string, string> };
  internals.plugins.set('default', local);
  internals.resourceToPluginMapping.set('git', 'default');
  internals.resourceToPluginMapping.set('vscode', 'default');
  return pluginManager;
}

function windowsProject(): Project {
  Host.simulate(ResourceOs.WINDOWS);
  const vscode = new ResourceConfig({ type: 'vscode' });
  vscode.target = 'windows';
  const git = new ResourceConfig({ type: 'git' });
  git.target = 'wsl';
  const project = new Project(null, [vscode, git], []);
  project.resolveDependenciesAndCalculateEvalOrder();
  return project;
}

describe('Plugins per target', () => {
  afterEach(() => {
    Host.use(null);
  });

  it('runs local targets with the local plugins', () => {
    expect(isLocalTarget(undefined)).toBe(true);
    expect(isLocalTarget('windows')).toBe(true);
    expect(isLocalTarget('wsl')).toBe(false);
    expect(isLocalTarget('wsl:Ubuntu')).toBe(false);
  });

  it('plans WSL resources with the plugins of their target and Windows ones locally', async () => {
    const local = fakePlugin('local');
    const wsl = fakePlugin('wsl');
    const factory = vi.fn(() => ({ get: async () => wsl, dispose: vi.fn() }));
    const pluginManager = manager(local);
    pluginManager.setTargetPluginsFactory(factory);

    const plan = await pluginManager.plan(windowsProject());

    expect(local.planned).toEqual(['vscode']);
    expect(wsl.planned).toEqual(['git']);
    expect(factory).toHaveBeenCalledWith('wsl', expect.objectContaining({ secureMode: false }));
    expect(plan.resources.map((r) => r.key)).toEqual(['windows:vscode', 'wsl:git']);
  });

  it("fails for WSL resources while there's no way to reach WSL", async () => {
    await expect(manager(fakePlugin('local')).plan(windowsProject())).rejects.toThrow(TargetNotAvailableError);
  });

  it('plans everything locally off Windows', async () => {
    const local = fakePlugin('local');
    const project = new Project(null, [new ResourceConfig({ type: 'git' }), new ResourceConfig({ type: 'vscode' })], []);
    project.resolveDependenciesAndCalculateEvalOrder();

    const plan = await manager(local).plan(project);
    expect(local.planned).toEqual(['git', 'vscode']);
    expect(plan.resources.map((r) => [r.key, r.target])).toEqual([['git', undefined], ['vscode', undefined]]);
  });
});
