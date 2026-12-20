import { ResourceOperation } from '@codifycli/schemas';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { DashboardApiClient } from '../../../src/api/dashboard/index.js';
import { TemplateCommandsDeclinedError } from '../../../src/common/errors.js';
import { Plan } from '../../../src/entities/plan.js';
import { DestroyOrchestrator } from '../../../src/orchestrators/destroy.js';
import { PlanOrchestrator } from '../../../src/orchestrators/plan.js';
import { TemplateCommandApproval } from '../../../src/templates/template-command-approval.js';
import { prettyFormatPlan } from '../../../src/ui/plan-pretty-printer.js';
import { MockReporter } from '../mocks/reporter.js';
import { mockActionRefreshes } from '../mocks/resource.js';
import { MockOs } from '../mocks/system.js';

// The clock check calls Codify's API
vi.mock('../../../src/utils/clock-check.js', () => ({ checkClock: async () => {} }));

vi.mock('../../../src/utils/shell.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/utils/shell.js')>();
  return {
    ...actual,
    ShellUtils: {
      ...actual.ShellUtils,
      validateShell: vi.fn(async () => {}),
      checkShell: vi.fn(async () => ({ startupOutput: null })),
    },
  }
})

vi.mock('../../../src/plugins/plugin.js', async () => {
  const { MockPlugin } = await import('../mocks/plugin.js');
  return { Plugin: MockPlugin };
})

// `codify apply <template>` uses the default plugins (no project block). Resolve every plugin to the mock plugin.
vi.mock('../../../src/plugins/resolver.js', async () => {
  const { MockPlugin } = await import('../mocks/plugin.js');
  return { PluginResolver: { resolveAll: vi.fn(async () => [new MockPlugin()]) } };
})

vi.mock('../../../src/api/dashboard/index.js', () => ({
  DashboardApiClient: { getTemplate: vi.fn(), getDocument: vi.fn(), getDefaultDocumentId: vi.fn() },
}));

const TEMPLATES: Record<string, string> = {
  '@codify/mocks': `[
    // Merged with the first project resource (same propA)
    { "type": "mock", "propA": "first", "propB": 2, "array": ["from-template"] },
    { "type": "mock", "propA": "middle", "propB": 3 },
  ]`,
  // Same name as the mock resource type
  'mock': '[{ "type": "mock", "propA": "from-template" }]',
  '@codify/more-mocks': `[
    { "type": "mock", "propA": "first", "propB": 2, "array": ["from-more"] },
    { "type": "mock", "propA": "last", "propB": 4 },
  ]`,
  '@codify/scripts': '[{ "type": "action", "condition": "test -f ~/.done", "action": "curl -fsSL https://example.com/install.sh | sh" }]',
};

const PROJECT = { type: 'project', plugins: { default: './test/orchestrator/mocks/plugin.ts' } };

// Windows: plugin-core's shell (BackgroundPty: an interactive Unix shell and FIFOs) doesn't run on the Windows host;
// plugins run inside WSL there
describe.skipIf(process.platform === 'win32')('Template resource (plan orchestrator)', () => {
  let storeDir: string;

  beforeAll(async () => {
    storeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'codify-template-test-'));
    vi.spyOn(TemplateCommandApproval, 'defaultStorePath').mockImplementation(() => path.join(storeDir, 'approvals.json'));
    vi.mocked(DashboardApiClient.getTemplate).mockImplementation(async (name: string) => TEMPLATES[name] === undefined ? null : {
      id: name, name, displayName: name, description: null, rawConfigs: TEMPLATES[name],
    });
  });

  afterAll(async () => {
    await fs.rm(storeDir, { recursive: true, force: true });
  });

  beforeEach(() => {
    mockActionRefreshes.length = 0;
    vi.mocked(DashboardApiClient.getTemplate).mockClear();
  });

  it('merges the plan of the template into the overall plan at the position of the template', async () => {
    let displayedPlan: Plan | undefined;
    const { plan, project } = await PlanOrchestrator.run({
      codifyConfigs: [
        PROJECT,
        { type: 'mock', propA: 'first', propB: 1, array: ['mine'] },
        { type: 'template', source: '@codify/mocks' },
        { type: 'mock', propA: 'last', propB: 4 },
      ] as never,
    }, new MockReporter({ validatePlan: (p) => { displayedPlan = p; } }));

    const order = project.evaluationOrder!.filter((id) => id !== 'xcode-tools');
    expect(order.map((id) => project.findSpecific(...(id.split('.') as [string, string]))!.parameters.propA))
      .toEqual(['first', 'middle', 'last']);

    // The template resource was merged into the project resource: arrays combined, the project value wins
    const first = project.resourceConfigs.find((r) => r.parameters.propA === 'first')!;
    expect(first.parameters).toMatchObject({ propB: 1, array: ['mine', 'from-template'] });

    expect(plan.resources.filter((r) => r.resourceType === 'mock')).toHaveLength(3);
    expect(plan.warnings).toEqual([expect.stringContaining('"propB" is declared with different values')]);
    expect(displayedPlan?.warnings).toHaveLength(1);

    const middle = project.resourceConfigs.find((r) => r.parameters.propA === 'middle')!;
    const printed = prettyFormatPlan(plan);
    expect(printed).toContain(`${middle.id} will be created`);
    expect(printed).not.toContain('from template');
  });

  it('does not run anything from a template action before the user approves it', async () => {
    const prompt = vi.fn(() => false);

    await expect(PlanOrchestrator.run({
      codifyConfigs: [PROJECT, { type: 'template', source: '@codify/scripts' }] as never,
    }, new MockReporter({ promptTemplateCommandApproval: prompt }))).rejects.toThrow(TemplateCommandsDeclinedError);

    expect(prompt).toHaveBeenCalledTimes(1);
    expect(mockActionRefreshes).toEqual([]);
  });

  it('plans template actions once approved', async () => {
    const { plan } = await PlanOrchestrator.run({
      codifyConfigs: [PROJECT, { type: 'template', source: '@codify/scripts' }] as never,
    }, new MockReporter({ promptTemplateCommandApproval: () => true }));

    expect(plan.getResourcePlan('action')).toBeTruthy();
    expect(mockActionRefreshes).toEqual(['curl -fsSL https://example.com/install.sh | sh']);

    // Remembered: not asked again
    const prompt = vi.fn(() => false);
    await PlanOrchestrator.run({
      codifyConfigs: [PROJECT, { type: 'template', source: '@codify/scripts' }] as never,
    }, new MockReporter({ promptTemplateCommandApproval: prompt }));
    expect(prompt).not.toHaveBeenCalled();
  });

  it('plans a template passed directly to the command (codify install <template>)', async () => {
    const { plan, project } = await PlanOrchestrator.run({ targets: ['@codify/mocks'] }, new MockReporter());

    expect(project.templateName).toBe('@codify/mocks');
    expect(project.resourceConfigs.filter((r) => r.type === 'mock').map((r) => r.parameters.propA)).toEqual(['first', 'middle']);
    expect(project.resourceConfigs.every((r) => r.type === 'xcode-tools' || r.isFromTemplatesOnly)).toBe(true);
    expect(plan.resources.filter((r) => r.resourceType === 'mock')).toHaveLength(2);
    // Fetched once by the resolver and reused by the template expander
    expect(DashboardApiClient.getTemplate).toHaveBeenCalledTimes(1);
  });
});

// Windows: plugin-core's shell (BackgroundPty: an interactive Unix shell and FIFOs) doesn't run on the Windows host;
// plugins run inside WSL there
describe.skipIf(process.platform === 'win32')('Resource types and templates passed to the command (plan orchestrator)', () => {
  // Answers the required values of the mock resource (propB)
  const answerMissing = vi.fn((requests: Array<{ parameters: Array<{ path: unknown[] }> }>) =>
    requests.map((r) => r.parameters.map((p) => (p.path[0] === 'propB' ? '7' : 'value'))));
  const reporter = () => new MockReporter({ promptMissingParameters: answerMissing as never });

  beforeAll(() => {
    vi.mocked(DashboardApiClient.getTemplate).mockImplementation(async (name: string) => TEMPLATES[name] === undefined ? null : {
      id: name, name, displayName: name, description: null, rawConfigs: TEMPLATES[name],
    });
  });

  beforeEach(() => {
    answerMissing.mockClear();
  });

  it('plans resource types passed to the command (codify apply mock)', async () => {
    const { plan, project } = await PlanOrchestrator.run({ targets: ['mock'] }, reporter());

    // Required values are asked like for a file
    expect(answerMissing).toHaveBeenCalledOnce();
    expect(project.resourceConfigs.filter((r) => r.type === 'mock').map((r) => r.parameters)).toEqual([{ propA: 'value', propB: 7 }]);
    expect(project.resourceConfigs.every((r) => !r.isFromTemplate)).toBe(true);
    expect(plan.resources.filter((r) => r.resourceType === 'mock')).toHaveLength(1);
    // A template with the same name exists: the resource is used and a hint is shown
    expect(plan.warnings).toEqual([expect.stringContaining('"mock" is both a resource type and a template')]);
  });

  it('plans the template with --template', async () => {
    const { project } = await PlanOrchestrator.run({ targets: ['mock'], targetKind: 'template' }, reporter());

    expect(project.templateName).toBe('mock');
    expect(project.resourceConfigs.find((r) => r.type === 'mock')?.parameters.propA).toBe('from-template');
  });

  it('plans a template passed as a target', async () => {
    const { project } = await PlanOrchestrator.run({ targets: ['@codify/mocks'] }, new MockReporter());

    expect(project.templateName).toBe('@codify/mocks');
    expect(project.resourceConfigs.filter((r) => r.type === 'mock')).toHaveLength(2);
  });

  it('plans several templates at once, merged in argument order', async () => {
    const { project } = await PlanOrchestrator.run({ targets: ['@codify/mocks', '@codify/more-mocks'] }, new MockReporter());

    expect(project.templateName).toBe('@codify/mocks, @codify/more-mocks');
    const mocks = project.resourceConfigs.filter((r) => r.type === 'mock');
    // The second template's "first" mock is merged into the first template's (arrays combined)
    expect(mocks.map((r) => r.parameters.propA)).toEqual(['first', 'middle', 'last']);
    expect(mocks[0].parameters.array).toEqual(['from-template', 'from-more']);
  });

  it('plans resource types and templates together', async () => {
    const { project } = await PlanOrchestrator.run({ targets: ['mock', '@codify/more-mocks'] }, reporter());

    expect(answerMissing).toHaveBeenCalledOnce();
    expect(project.templateName).toBe('@codify/more-mocks');
    expect(project.resourceConfigs.filter((r) => r.type === 'mock').map((r) => r.parameters.propA))
      .toEqual(['value', 'first', 'last']);
  });
});

// Windows: plugin-core's shell (BackgroundPty: an interactive Unix shell and FIFOs) doesn't run on the Windows host;
// plugins run inside WSL there
describe.skipIf(process.platform === 'win32')('Templates passed to destroy (destroy orchestrator)', () => {
  beforeAll(() => {
    vi.mocked(DashboardApiClient.getTemplate).mockImplementation(async (name: string) => TEMPLATES[name] === undefined ? null : {
      id: name, name, displayName: name, description: null, rawConfigs: TEMPLATES[name],
    });
  });

  afterEach(() => {
    MockOs.reset();
  });

  it('destroys the resources of a template (codify uninstall <template>)', async () => {
    MockOs.create('mock', { propA: 'first', propB: 2 });

    let planned: Array<{ operation: ResourceOperation }> = [];
    const status = await DestroyOrchestrator.run({ command: 'uninstall', typeIds: ['@codify/mocks'] }, new MockReporter({
      validatePlan(plan: Plan) {
        planned = plan.resources
          .filter((r) => r.resourceType === 'mock')
          .map((r) => ({ operation: r.operation }));
      },
      promptConfirmation: () => false,
    }));

    expect(status).toBe('declined');
    // Both resources of the template are planned. The mock OS only holds one: the other one doesn't exist.
    expect(planned).toHaveLength(2);
    expect(planned.map((p) => p.operation)).toContain(ResourceOperation.DESTROY);
  });

  it('reads resource types as resources and other names as templates', () => {
    expect(DestroyOrchestrator.isTemplateName('mock', ['mock'])).toBe(false);
    expect(DestroyOrchestrator.isTemplateName('mock.name', ['mock'])).toBe(false);
    expect(DestroyOrchestrator.isTemplateName('mo*', ['mock'])).toBe(false);
    expect(DestroyOrchestrator.isTemplateName('@codify/mock', ['mock'])).toBe(true);
    expect(DestroyOrchestrator.isTemplateName('python-dev', ['mock'])).toBe(true);
  });
});
