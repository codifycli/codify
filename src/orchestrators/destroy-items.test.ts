import { ParameterOperation, PlanResponseData, ResourceOperation } from '@codifycli/schemas';
import { describe, expect, it, vi } from 'vitest';

import { Plan, ResourcePlan } from '../entities/plan.js';
import { Project } from '../entities/project.js';
import { ResourceConfig } from '../entities/resource-config.js';
import type { ResourceDefinitionMap } from '../plugins/plugin-manager.js';
import {
  DestroyItemsRequest,
  DestroyItemsSelection,
  DestroyItemSelector,
  destroyResourceLabel,
  keepNeverDestroyed,
  parseDestroySelection,
} from './destroy-items.js';

const definitions: ResourceDefinitionMap = new Map([
  ['homebrew', { type: 'homebrew', dependencies: [], destroy: { itemParameters: ['formulae', 'casks'] }, requires: [] }],
  ['uv', { type: 'uv', dependencies: ['homebrew'], requires: [] }],
  ['apt', { type: 'apt', dependencies: [], destroy: { mode: 'itemsOnly', itemParameters: ['install'] }, requires: [] }],
]);

function destroyPlan(type: string, parameters: Record<string, unknown> = {}): ResourcePlan {
  return new ResourcePlan({
    isStateful: true,
    operation: ResourceOperation.DESTROY,
    parameters: Object.entries(parameters).map(([name, previousValue]) => ({
      name, newValue: null, operation: ParameterOperation.REMOVE, previousValue,
    })),
    planId: type,
    resourceType: type,
  } as PlanResponseData);
}

function setup(homebrew: Record<string, unknown>, installed: Record<string, unknown> | Error) {
  const project = new Project(null, [new ResourceConfig({ type: 'homebrew', ...homebrew }), new ResourceConfig({ type: 'uv' })], [])
    .toDestroyProject();
  project.resolveDependenciesAndCalculateEvalOrder(definitions);

  const plan = new Plan([
    destroyPlan('uv'),
    destroyPlan('homebrew', homebrew.formulae ? { formulae: homebrew.formulae } : {}),
  ], project);

  const pluginManager = {
    importResource: vi.fn(async (config: any) => {
      if (installed instanceof Error) throw installed;
      return { request: config, result: [{ core: config.core, parameters: installed }] };
    }),
    planResources: vi.fn(async (_project: Project, ids: string[]) => ids.map((id) => new ResourcePlan({
      isStateful: true, operation: ResourceOperation.MODIFY, parameters: [], planId: `replanned-${id}`, resourceType: id,
    } as PlanResponseData))),
  };

  return { plan, pluginManager, project };
}

function reporterAnswering(answer: (request: DestroyItemsRequest) => DestroyItemsSelection | null) {
  const requests: DestroyItemsRequest[] = [];
  return {
    reporter: { promptDestroyItems: vi.fn(async (request: DestroyItemsRequest) => { requests.push(request); return answer(request); }) } as any,
    requests,
  };
}

describe('DestroyItemSelector', () => {
  it('lists the declared items (selected) and counts the other installed items', async () => {
    const { plan, pluginManager, project } = setup(
      { formulae: ['git-lfs', 'jq'] },
      { casks: ['firefox'], formulae: ['git-lfs', 'jq', 'wget'] },
    );
    const { reporter, requests } = reporterAnswering(() => ({ destroyResource: true, items: [] }));

    const result = await DestroyItemSelector.select(plan, project, pluginManager as any, definitions, reporter);

    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      items: [
        { declared: true, label: 'git-lfs', parameter: 'formulae', value: 'git-lfs' },
        { declared: true, label: 'jq', parameter: 'formulae', value: 'jq' },
      ],
      otherItemCount: 2,
      resourceId: 'homebrew',
    });
    // Destroying the resource itself keeps the plan
    expect(result).toBe(plan);
    expect(pluginManager.planResources).not.toHaveBeenCalled();
  });

  it('plans a removal of only the selected items', async () => {
    const { plan, pluginManager, project } = setup(
      { formulae: ['git-lfs', 'jq'] },
      { formulae: ['git-lfs', 'jq', 'wget'] },
    );
    const { reporter } = reporterAnswering((request) => ({ destroyResource: false, items: [request.items[0]] }));

    const result = await DestroyItemSelector.select(plan, project, pluginManager as any, definitions, reporter);

    expect(project.getPlanRequest('homebrew')).toMatchObject({
      desired: { formulae: ['jq'] },
      isStateful: true,
      state: { formulae: ['git-lfs', 'jq'] },
    });
    expect(pluginManager.planResources).toHaveBeenCalledWith(project, ['homebrew']);
    expect(result.resources.map((r) => r.planId)).toEqual(['uv', 'replanned-homebrew']);
  });

  it('lists the installed items when the config declares none (codify destroy homebrew)', async () => {
    const { plan, pluginManager, project } = setup({}, { casks: ['firefox'], formulae: ['wget'] });
    const { reporter, requests } = reporterAnswering((request) => ({ destroyResource: false, items: [request.items[1]] }));

    await DestroyItemSelector.select(plan, project, pluginManager as any, definitions, reporter);

    expect(requests[0].items).toEqual([
      { declared: false, label: 'wget', parameter: 'formulae', value: 'wget' },
      { declared: false, label: 'firefox', parameter: 'casks', value: 'firefox' },
    ]);
    expect(requests[0].otherItemCount).toBe(0);
    expect(project.getPlanRequest('homebrew')).toMatchObject({ desired: { casks: [] }, state: { casks: ['firefox'] } });
  });

  it('leaves the resource out of the destroy when nothing is selected', async () => {
    const { plan, pluginManager, project } = setup({ formulae: ['jq'] }, new Error('cannot import'));
    const { reporter, requests } = reporterAnswering(() => ({ destroyResource: false, items: [] }));

    const result = await DestroyItemSelector.select(plan, project, pluginManager as any, definitions, reporter);

    expect(requests[0].otherItemCount).toBeNull();
    expect(result.resources.map((r) => r.id)).toEqual(['uv']);
    expect(project.evaluationOrder).toEqual(['uv']);
  });

  it('keeps the plan when the reporter cannot ask', async () => {
    const { plan, pluginManager, project } = setup({ formulae: ['jq'] }, { formulae: ['jq'] });

    const withoutPrompt = await DestroyItemSelector.select(plan, project, pluginManager as any, definitions, {} as any);
    const declined = await DestroyItemSelector.select(plan, project, pluginManager as any, definitions, reporterAnswering(() => null).reporter);

    expect(withoutPrompt).toBe(plan);
    expect(declined).toBe(plan);
    expect(pluginManager.importResource).toHaveBeenCalledTimes(1);
  });
});

describe('DestroyItemSelector (resources that cannot be destroyed themselves)', () => {
  function setupApt(apt: Record<string, unknown>, planOperation: ResourceOperation, installed: Record<string, unknown>) {
    const project = new Project(null, [new ResourceConfig({ type: 'apt', ...apt })], []).toDestroyProject();
    project.resolveDependenciesAndCalculateEvalOrder(definitions);

    // Their destroy plan removes the declared items (modify), or nothing (noop)
    const plan = new Plan([new ResourcePlan({
      isStateful: true,
      operation: planOperation,
      parameters: apt.install ? [{ name: 'install', newValue: null, operation: ParameterOperation.REMOVE, previousValue: apt.install }] : [],
      planId: 'apt',
      resourceType: 'apt',
    } as PlanResponseData)], project);

    const pluginManager = {
      importResource: vi.fn(async (config: any) => ({ request: config, result: [{ core: config.core, parameters: installed }] })),
      planResources: vi.fn(async (_project: Project, ids: string[]) => ids.map((id) => new ResourcePlan({
        isStateful: true, operation: ResourceOperation.MODIFY, parameters: [], planId: `replanned-${id}`, resourceType: id,
      } as PlanResponseData))),
    };

    return { plan, pluginManager, project };
  }

  it('offers only the items (codify destroy apt): one package can be removed', async () => {
    const { plan, pluginManager, project } = setupApt({}, ResourceOperation.NOOP, { install: ['curl', 'git', 'vim'] });
    const { reporter, requests } = reporterAnswering((request) => ({ destroyResource: false, items: [request.items[1]] }));

    const result = await DestroyItemSelector.select(plan, project, pluginManager as any, definitions, reporter);

    expect(requests[0]).toMatchObject({ canDestroyResource: false, otherItemCount: 0 });
    expect(requests[0].items.map((i) => i.value)).toEqual(['curl', 'git', 'vim']);
    expect(project.getPlanRequest('apt')).toMatchObject({
      desired: { install: ['curl', 'vim'] },
      state: { install: ['curl', 'git', 'vim'] },
    });
    expect(result.resources.map((r) => r.planId)).toEqual(['replanned-apt']);
  });

  it('lists the declared items of a file and ignores a request to destroy the resource itself', async () => {
    const { plan, pluginManager, project } = setupApt({ install: ['curl', 'git'] }, ResourceOperation.MODIFY, { install: ['curl', 'git', 'vim'] });
    const { reporter, requests } = reporterAnswering(() => ({ destroyResource: true, items: [] }));

    const result = await DestroyItemSelector.select(plan, project, pluginManager as any, definitions, reporter);

    expect(requests[0].items.map((i) => [i.value, i.declared])).toEqual([['curl', true], ['git', true]]);
    // Can't destroy apt itself: nothing selected leaves it out
    expect(result.resources).toEqual([]);
  });

  it('does not ask when there is nothing to choose from', async () => {
    const { plan, pluginManager, project } = setupApt({}, ResourceOperation.NOOP, {});
    const { reporter, requests } = reporterAnswering(() => null);

    const result = await DestroyItemSelector.select(plan, project, pluginManager as any, definitions, reporter);

    expect(requests).toHaveLength(0);
    expect(result).toBe(plan);
  });
});

describe('parseDestroySelection', () => {
  const request: DestroyItemsRequest = {
    items: [
      { declared: true, label: 'git-lfs', parameter: 'formulae', value: 'git-lfs' },
      { declared: false, label: 'jq', parameter: 'formulae', value: 'jq' },
    ],
    canDestroyResource: true,
    otherItemCount: 3,
    resourceId: 'homebrew',
    type: 'homebrew',
  };

  it('reads numbers, the resource itself, none and the default', () => {
    expect(parseDestroySelection(request, '')).toEqual({ destroyResource: false, items: [request.items[0]] });
    expect(parseDestroySelection(request, 'none')).toEqual({ destroyResource: false, items: [] });
    expect(parseDestroySelection(request, '2, 3')).toEqual({ destroyResource: false, items: request.items });
    expect(parseDestroySelection(request, '1')).toMatchObject({ destroyResource: true });
    expect(parseDestroySelection(request, '4')).toMatch(/between 1 and 3/);
    expect(parseDestroySelection(request, 'abc')).toMatch(/between 1 and 3/);

    // Resources that can't be destroyed themselves have no extra number
    const itemsOnly = { ...request, canDestroyResource: false };
    expect(parseDestroySelection(itemsOnly, '2')).toEqual({ destroyResource: false, items: [request.items[1]] });
    expect(parseDestroySelection(itemsOnly, '3')).toMatch(/between 1 and 2/);
  });

  it('labels the resource itself with the other items', () => {
    expect(destroyResourceLabel(request)).toBe('homebrew itself: also removes 3 other items');
    expect(destroyResourceLabel({ ...request, otherItemCount: 0 })).toBe('homebrew itself');
    expect(destroyResourceLabel({ ...request, otherItemCount: null })).toBe('homebrew itself, and everything it manages');
  });
});

describe('keepNeverDestroyed', () => {
  const neverDefinitions: ResourceDefinitionMap = new Map([
    ['git-repository', { type: 'git-repository', dependencies: [], destroy: { mode: 'never' }, requires: [] }],
    ['apt', { type: 'apt', dependencies: [], destroy: { mode: 'itemsOnly', itemParameters: ['install'] }, requires: [] }],
  ]);

  it('leaves resources Codify never removes out of the destroy, with a warning', () => {
    const project = new Project(null, [new ResourceConfig({ type: 'git-repository' }), new ResourceConfig({ type: 'apt' })], [])
      .toDestroyProject();
    project.resolveDependenciesAndCalculateEvalOrder(neverDefinitions);
    const plan = new Plan([destroyPlan('git-repository'), destroyPlan('apt')], project);

    const result = keepNeverDestroyed(plan, project, neverDefinitions);

    expect(result.resources.map((r) => r.resourceType)).toEqual(['apt']);
    expect(project.stateConfigs?.map((c) => c.type)).toEqual(['apt']);
    expect(project.evaluationOrder).not.toContain('git-repository');
    expect(result.warnings).toEqual([expect.stringContaining('git-repository is kept')]);
  });

  it('returns the same plan when nothing is kept', () => {
    const project = new Project(null, [new ResourceConfig({ type: 'apt' })], []).toDestroyProject();
    project.resolveDependenciesAndCalculateEvalOrder(neverDefinitions);
    const plan = new Plan([destroyPlan('apt')], project);

    expect(keepNeverDestroyed(plan, project, neverDefinitions)).toBe(plan);
  });
});
