import { ParameterOperation, PlanResponseData, ResourceOperation } from '@codifycli/schemas';
import { describe, expect, it, vi } from 'vitest';

import { Plan, ResourcePlan } from '../entities/plan.js';
import { Project } from '../entities/project.js';
import { ResourceConfig } from '../entities/resource-config.js';
import {
  DestroyItemsRequest,
  DestroyItemsSelection,
  DestroyItemSelector,
  destroyResourceLabel,
  parseDestroySelection,
} from './destroy-items.js';

const definitions = new Map([
  ['homebrew', { type: 'homebrew', dependencies: [], destroyItemParameters: ['formulae', 'casks'], requires: [] }],
  ['uv', { type: 'uv', dependencies: ['homebrew'], requires: [] }],
]) as any;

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

describe('parseDestroySelection', () => {
  const request: DestroyItemsRequest = {
    items: [
      { declared: true, label: 'git-lfs', parameter: 'formulae', value: 'git-lfs' },
      { declared: false, label: 'jq', parameter: 'formulae', value: 'jq' },
    ],
    otherItemCount: 3,
    resourceId: 'homebrew',
    type: 'homebrew',
  };

  it('reads numbers, the resource itself, none and the default', () => {
    expect(parseDestroySelection(request, '')).toEqual({ destroyResource: false, items: [request.items[0]] });
    expect(parseDestroySelection(request, 'none')).toEqual({ destroyResource: false, items: [] });
    expect(parseDestroySelection(request, '1, 2')).toEqual({ destroyResource: false, items: request.items });
    expect(parseDestroySelection(request, '3')).toMatchObject({ destroyResource: true });
    expect(parseDestroySelection(request, '4')).toMatch(/between 1 and 3/);
    expect(parseDestroySelection(request, 'abc')).toMatch(/between 1 and 3/);
  });

  it('labels the resource itself with the other items', () => {
    expect(destroyResourceLabel(request)).toBe('homebrew itself: also removes 3 other items');
    expect(destroyResourceLabel({ ...request, otherItemCount: 0 })).toBe('homebrew itself');
    expect(destroyResourceLabel({ ...request, otherItemCount: null })).toBe('homebrew itself, and everything it manages');
  });
});
