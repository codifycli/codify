import { ParameterOperation, ResourceOperation } from '@codifycli/schemas';
import { stripVTControlCharacters } from 'node:util';
import { describe, expect, it } from 'vitest';

import { Plan, ResourcePlan } from '../entities/plan.js';
import { Project } from '../entities/project.js';
import { ResourceConfig } from '../entities/resource-config.js';
import { prettyFormatPlan } from './plan-pretty-printer.js';

describe('prettyFormatPlan', () => {
  it('says which virtual resource a resource was resolved for and what is already installed', () => {
    const fnm = new ResourceConfig({ type: 'fnm', nodeVersions: ['22'] } as never);
    fnm.resolvedFor.push({ id: 'node', reason: 'fnm is installed' });
    const project = Project.create([fnm], ['codify.jsonc']);
    project.virtualResolutions.push({
      id: 'python',
      type: 'python',
      resourceIds: [],
      addedIds: [],
      satisfied: [{ item: 'python', by: '3.13.1 (/opt/homebrew/bin/python3)' }],
    });

    const plan = new Plan([new ResourcePlan({
      planId: '1',
      operation: ResourceOperation.MODIFY,
      resourceType: 'fnm',
      isStateful: false,
      parameters: [{ name: 'nodeVersions', operation: ParameterOperation.MODIFY, previousValue: ['20.11.1'], newValue: ['20.11.1', '22'] }],
    })], project);

    const output = stripVTControlCharacters(prettyFormatPlan(plan));
    expect(output).toContain('fnm will be modified\n  ↳ for node: fnm is installed\n');
    expect(output).toContain('Already installed\n  python  3.13.1 (/opt/homebrew/bin/python3)');
  });
});
