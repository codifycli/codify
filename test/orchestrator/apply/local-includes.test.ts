import * as fs from 'node:fs/promises';
import { mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ResourceOperation } from '@codifycli/schemas';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Plan } from '../../../src/entities/plan.js';
import { ApplyOrchestrator } from '../../../src/orchestrators/apply.js';
import { MockReporter } from '../mocks/reporter.js';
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

const PLUGIN = path.resolve('test/orchestrator/mocks/plugin.ts');

// Windows: plugin-core's shell (BackgroundPty) doesn't run on the Windows host
describe.skipIf(process.platform === 'win32')('Apply: local files that are created by the apply', () => {
  let dir: string;
  let mainFile: string;

  beforeEach(async () => {
    MockOs.reset();
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codify-rounds-'));
    mainFile = path.join(dir, 'codify.jsonc');
    // The repo's file asks for its own variable and adds to the mock resource of the main file
    await fs.writeFile(mainFile, JSON.stringify([
      { type: 'project', plugins: { default: PLUGIN } },
      { type: 'variable', name: 'count', valueType: 'number' },
      { type: 'mock', propA: 'main', propB: '${{ count }}' },
      { type: 'template', source: './repo' },
    ]));
  });

  afterEach(async () => {
    await fs.rm(dir, { force: true, recursive: true });
  });

  /** What a git-repository resource would do: the repository and its codify file appear during the apply */
  function cloneRepo(): void {
    mkdirSync(path.join(dir, 'repo'), { recursive: true });
    writeFileSync(path.join(dir, 'repo', 'codify.jsonc'), JSON.stringify([
      { type: 'variable', name: 'tag', valueType: 'text' },
      { type: 'mock', propA: 'main', propB: 3, array: ['${{ tag }}'] },
    ]));
  }

  it('applies the file in a second round once it exists, without asking again', async () => {
    const plans: Plan[] = [];
    const messages: string[] = [];
    const asked: string[] = [];
    const reporter = new MockReporter({
      validatePlan: (plan) => { plans.push(plan); },
      validateMessage: (message) => { messages.push(message); },
      promptVariable: (request) => {
        asked.push(request.name);
        return request.name === 'count' ? 3 : 'from-repo';
      },
      promptConfirmation: () => {
        if (plans.length === 1) {
          cloneRepo();
        }

        return true;
      },
    });
    const confirmSpy = vi.spyOn(reporter, 'promptConfirmation');

    const outcome = await ApplyOrchestrator.run({ path: mainFile }, reporter);

    expect(outcome.status).toBe('applied');
    expect(confirmSpy).toHaveBeenCalledTimes(2);
    expect(plans).toHaveLength(2);
    expect(plans[0].getResourcePlan('mock')).toMatchObject({ operation: ResourceOperation.CREATE });
    expect(plans[0].warnings.join('\n')).toContain('./repo: there is no codify file at');
    expect(plans[1].getResourcePlan('mock')).toMatchObject({ operation: ResourceOperation.MODIFY });
    expect(plans[1].warnings).toEqual([]);
    expect(messages.join('\n')).toContain('./repo is there now.');

    // count was asked once, in the first round. tag is a variable of the new file.
    expect(asked).toEqual(['count', 'tag']);
    expect(MockOs.get('mock')).toMatchObject({ propA: 'main', propB: 3, array: ['from-repo'] });
    outcome.pluginManager.dispose();
  });

  it('stops after one round when nothing creates the file', async () => {
    const plans: Plan[] = [];
    const messages: string[] = [];
    const reporter = new MockReporter({
      validatePlan: (plan) => { plans.push(plan); },
      validateMessage: (message) => { messages.push(message); },
      promptVariable: () => 3,
      promptConfirmation: () => true,
    });

    const outcome = await ApplyOrchestrator.run({ path: mainFile }, reporter);

    expect(outcome.status).toBe('applied');
    expect(plans).toHaveLength(1);
    expect(messages.join('\n')).toContain('./repo (');
    expect(messages.join('\n')).toContain('still not there after the apply');
    outcome.pluginManager.dispose();
  });
});
