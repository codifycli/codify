import { ParameterOperation, PlanResponseData, ResourceOperation, type ResourceTarget } from '@codifycli/schemas';
import { Console } from 'node:console';
import { stripVTControlCharacters } from 'node:util';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Plan, ResourcePlan } from '../../src/entities/plan.js';
import { Project } from '../../src/entities/project.js';
import { ResourceConfig } from '../../src/entities/resource-config.js';
import { PlanComponent } from '../../src/ui/components/plan/plan.js';
import { prettyFormatPlan } from '../../src/ui/plan-pretty-printer.js';
import { JsonReporter } from '../../src/ui/reporters/json-reporter.js';
import { cleanup, render } from '../utils/helpers/ink-testing-library.js';

if (!console.Console) {
  // @ts-expect-error - Polyfilling console.Console for test environment (required by patch-console/Ink)
  console.Console = Console;
}

function resourcePlan(resourceType: string, target: ResourceTarget | undefined, operation = ResourceOperation.CREATE): ResourcePlan {
  const parameters: PlanResponseData['parameters'] = [
    { name: 'version', operation: ParameterOperation.ADD, previousValue: null, newValue: '1.0' },
  ];
  const plan = new ResourcePlan({ planId: resourceType, resourceType, operation, isStateful: false, parameters });
  plan.target = target;
  return plan;
}

function config(type: string, target?: ResourceTarget): ResourceConfig {
  const resource = new ResourceConfig({ type });
  resource.target = target;
  return resource;
}

/** A Windows host: vscode on Windows, the wsl resource added for WSL, git and nvm in WSL */
function windowsPlan(): Plan {
  const wsl = config('wsl', 'windows');
  wsl.requiredBy = ['git', 'nvm'];
  const project = new Project(null, [wsl, config('vscode', 'windows'), config('git', 'wsl'), config('nvm', 'wsl')], ['C:\\codify.jsonc']);
  // Execution order interleaves the targets: the groups keep the order inside each one
  return new Plan([
    resourcePlan('wsl', 'windows'),
    resourcePlan('git', 'wsl', ResourceOperation.MODIFY),
    resourcePlan('vscode', 'windows'),
    resourcePlan('nvm', 'wsl:Ubuntu'),
  ], project);
}

describe('Plan grouped by target', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('groups resources by environment, Windows first, with their own counts', () => {
    const plan = windowsPlan();
    expect(plan.hasMultipleTargets).toBe(true);
    expect(plan.groupByTarget().map((g) => [g.target, g.resources.map((r) => r.key)])).toEqual([
      ['windows', ['windows:wsl', 'windows:vscode']],
      ['wsl', ['wsl:git']],
      ['wsl:Ubuntu', ['wsl:Ubuntu:nvm']],
    ]);
  });

  it('shows the groups in the plan screen and counts everything in the title', () => {
    const { lastFrame } = render(<PlanComponent plan={windowsPlan()} />);
    // Without the step's gutter
    const lines = stripVTControlCharacters(lastFrame()!).split('\n').map((l) => l.replace(/^[│|]/, '').trim());

    expect(lines.find((l) => l.includes('Plan'))).toMatch(/Plan\s+3 to create, 1 to modify/);
    const windows = lines.findIndex((l) => l.startsWith('Windows'));
    const wsl = lines.findIndex((l) => l.startsWith('WSL'));
    const ubuntu = lines.findIndex((l) => l.startsWith('Ubuntu (WSL)'));
    expect(lines[windows]).toMatch(/Windows\s+2 to create$/);
    expect(lines[wsl]).toMatch(/WSL\s+1 to modify$/);
    expect(lines[ubuntu]).toMatch(/Ubuntu \(WSL\)\s+1 to create$/);
    expect(windows).toBeLessThan(lines.findIndex((l) => l.includes('vscode will be created')));
    expect(lines.findIndex((l) => l.includes('vscode will be created'))).toBeLessThan(wsl);
    expect(wsl).toBeLessThan(lines.findIndex((l) => l.includes('git will be modified')));
    expect(ubuntu).toBeLessThan(lines.findIndex((l) => l.includes('nvm will be created')));
    // The auto-added wsl resource keeps its badge
    expect(lines.find((l) => l.includes('wsl will be created'))).toContain('AUTO-ADDED');
  });

  it('shows the groups in plain output', () => {
    const output = stripVTControlCharacters(prettyFormatPlan(windowsPlan()));
    const index = (text: string) => output.indexOf(text);

    expect(output).toContain('Windows  2 to create');
    expect(output).toContain('WSL  1 to modify');
    expect(output).toContain('Ubuntu (WSL)  1 to create');
    expect(index('Windows  2 to create')).toBeLessThan(index('vscode will be created'));
    expect(index('vscode will be created')).toBeLessThan(index('WSL  1 to modify'));
    expect(index('WSL  1 to modify')).toBeLessThan(index('git will be modified'));
  });

  it('looks like today when every resource goes to the same place', () => {
    const project = new Project(null, [config('git', 'wsl'), config('nvm', 'wsl')], []);
    const plan = new Plan([resourcePlan('git', 'wsl'), resourcePlan('nvm', 'wsl')], project);
    expect(plan.hasMultipleTargets).toBe(false);

    const { lastFrame } = render(<PlanComponent plan={plan} />);
    const frame = stripVTControlCharacters(lastFrame()!);
    expect(frame).not.toMatch(/^\s*WSL/m);
    expect(stripVTControlCharacters(prettyFormatPlan(plan))).not.toMatch(/^WSL/m);

    const offWindows = new Plan([resourcePlan('git', undefined)], new Project(null, [config('git')], []));
    expect(stripVTControlCharacters(prettyFormatPlan(offWindows))).not.toContain('This machine');
  });

  it('adds the target of each resource to the JSON output', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await new JsonReporter().displayPlan(windowsPlan());

    const output = JSON.parse(log.mock.calls[0][0] as string) as Array<{ resourceType: string; target?: string }>;
    expect(output.map((r) => [r.resourceType, r.target])).toEqual([
      ['wsl', 'windows'], ['git', 'wsl'], ['vscode', 'windows'], ['nvm', 'wsl:Ubuntu'],
    ]);

    log.mockClear();
    await new JsonReporter().displayPlan(new Plan([resourcePlan('git', undefined)], new Project(null, [config('git')], [])));
    expect(JSON.parse(log.mock.calls[0][0] as string)[0]).not.toHaveProperty('target');
  });
});
