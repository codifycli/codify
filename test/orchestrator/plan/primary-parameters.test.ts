import { describe, expect, it, vi } from 'vitest';

import { InitializationResult } from '../../../src/common/initialize-plugins.js';
import { MissingParametersResolver } from '../../../src/common/resolve-missing-parameters.js';
import { ResourceMissingParameters } from '../../../src/entities/missing-parameter.js';
import { Project } from '../../../src/entities/project.js';
import { ResourceConfig } from '../../../src/entities/resource-config.js';
import { ResourceInfo } from '../../../src/entities/resource-info.js';
import { MockReporter } from '../mocks/reporter.js';

const schema = {
  type: 'object',
  properties: {
    formulae: { type: 'array', items: { type: 'string' }, description: 'Formulae to install.' },
    casks: { type: 'array', items: { type: 'string' }, title: 'Casks (apps)' },
    directory: { type: 'string' },
  },
};

function initializationResult(resources: ResourceConfig[], primaryParameters?: string[], resourceSchema: Record<string, unknown> = schema): InitializationResult {
  return {
    project: new Project(null, resources, []),
    resourceDefinitions: new Map([['homebrew', { type: 'homebrew', dependencies: [], primaryParameters }]]),
    pluginManager: {
      getMultipleResourceInfo: async (types: string[]) => types.map((type) => ResourceInfo.fromResponseData({
        plugin: 'default', type, schema: resourceSchema, allowMultiple: false,
      })),
    },
  } as unknown as InitializationResult;
}

function terminalReporter(promptMissingParameters: (requests: ResourceMissingParameters[]) => unknown[][]) {
  const reporter = new MockReporter({ promptMissingParameters });
  reporter.asksUserInTerminal = () => true;
  return reporter;
}

describe('Optional parameters of resources applied by name (primaryParameters)', () => {
  it('asks for them with readable labels and suggestions, and keeps what was typed', async () => {
    const resource = ResourceConfig.namedOnCommandLine('homebrew');
    let requests: ResourceMissingParameters[] = [];
    const reporter = terminalReporter((r) => {
      requests = r;
      return [['git jq', 'visual-studio-code']];
    });

    await MissingParametersResolver.run(initializationResult([resource], ['formulae', 'casks']), reporter);

    expect(requests[0].parameters.filter((p) => !p.more).map((p) => ({ label: p.label, reason: p.reason, completions: p.completions }))).toEqual([
      { label: 'Formulae', reason: 'optional', completions: { resourceType: 'homebrew', parameter: 'formulae', local: expect.any(Function) } },
      { label: 'Casks (apps)', reason: 'optional', completions: { resourceType: 'homebrew', parameter: 'casks', local: expect.any(Function) } },
    ]);
    expect(requests[0].parameters[0].description).toBe('Formulae to install.');
    expect(resource.parameters).toEqual({ formulae: ['git', 'jq'], casks: ['visual-studio-code'] });
  });

  it('leaves out values left empty', async () => {
    const resource = ResourceConfig.namedOnCommandLine('homebrew');
    const reporter = terminalReporter(() => [['', '  ']]);

    await MissingParametersResolver.run(initializationResult([resource], ['formulae', 'casks']), reporter);

    expect(resource.parameters).toEqual({});
  });

  it('only asks for resources named on the command line, when someone can answer', async () => {
    const promptMissingParameters = vi.fn(() => []);

    // A resource from a config file
    await MissingParametersResolver.run(
      initializationResult([new ResourceConfig({ type: 'homebrew' })], ['formulae']),
      terminalReporter(promptMissingParameters),
    );

    // No terminal (ex: -o json, the agent's tools)
    await MissingParametersResolver.run(
      initializationResult([ResourceConfig.namedOnCommandLine('homebrew')], ['formulae']),
      new MockReporter({ promptMissingParameters }),
    );

    expect(promptMissingParameters).not.toHaveBeenCalled();
  });

  it('skips parameters that already have a value (ex: merged from a template)', async () => {
    const resource = ResourceConfig.namedOnCommandLine('homebrew');
    resource.setParameter('formulae', ['git']);
    let requests: ResourceMissingParameters[] = [];

    await MissingParametersResolver.run(initializationResult([resource], ['formulae', 'casks']), terminalReporter((r) => {
      requests = r;
      return [['']];
    }));

    expect(requests[0].parameters.filter((p) => !p.more).map((p) => p.path)).toEqual([['casks']]);
    expect(resource.parameters).toEqual({ formulae: ['git'] });
  });

  it('asks objects and lists of objects as groups and skips settings files and documents', async () => {
    const groupSchema = {
      type: 'object',
      properties: {
        aliases: {
          type: 'array',
          items: { type: 'object', properties: { alias: { type: 'string' }, value: { type: 'string' } }, required: ['alias', 'value'] },
        },
        env: { type: 'object', additionalProperties: { type: 'string' } },
        settings: { type: 'object', additionalProperties: {} },
        claudeMd: { type: 'string', contentMediaType: 'text/markdown' },
      },
    };
    const resource = ResourceConfig.namedOnCommandLine('homebrew');
    let requests: ResourceMissingParameters[] = [];

    await MissingParametersResolver.run(
      initializationResult([resource], ['aliases', 'env', 'settings', 'claudeMd'], groupSchema),
      terminalReporter((r) => {
        requests = r;
        return [[JSON.stringify([{ alias: 'll', value: 'ls -l' }]), 'EDITOR=vim PAGER="less -R"']];
      }),
    );

    expect(requests[0].parameters.map((p) => [p.path[0], p.form?.kind])).toEqual([['aliases', 'list'], ['env', 'keyValue']]);
    expect(resource.parameters).toEqual({
      aliases: [{ alias: 'll', value: 'ls -l' }],
      env: { EDITOR: 'vim', PAGER: 'less -R' },
    });
  });

  it('offers the other optional parameters under More options, with their defaults', async () => {
    const moreSchema = {
      type: 'object',
      properties: {
        formulae: { type: 'array', items: { type: 'string' } },
        directory: { type: 'string', description: 'Where to install.' },
        skipCasks: { type: 'boolean', default: true },
        settings: { type: 'object', additionalProperties: true },
        os: { type: 'array', items: { type: 'string' } },
        token: { type: 'string' },
      },
      required: ['token'],
    };
    const resource = ResourceConfig.namedOnCommandLine('homebrew');
    let requests: ResourceMissingParameters[] = [];
    await MissingParametersResolver.run(initializationResult([resource], ['formulae'], moreSchema), terminalReporter((r) => {
      requests = r;
      return [['abc', 'git', '', 'no']];
    }));

    // Required first, then primary, then the rest (settings objects and core keys are left out)
    expect(requests[0].parameters.map((p) => ({ path: p.path, more: p.more, default: p.default }))).toEqual([
      { path: ['token'], more: undefined, default: undefined },
      { path: ['formulae'], more: undefined, default: undefined },
      { path: ['directory'], more: true, default: undefined },
      { path: ['skipCasks'], more: true, default: true },
    ]);
    expect(resource.parameters).toEqual({ token: 'abc', formulae: ['git'], skipCasks: false });
  });

  it('offers More options for a resource without other values to ask', async () => {
    let requests: ResourceMissingParameters[] = [];
    const resource = ResourceConfig.namedOnCommandLine('homebrew');
    await MissingParametersResolver.run(initializationResult([resource], []), terminalReporter((r) => {
      requests = r;
      return [['', '', '']];
    }));

    expect(requests[0].parameters.map((p) => [p.path[0], p.more])).toEqual([['formulae', true], ['casks', true], ['directory', true]]);
    expect(resource.parameters).toEqual({});
  });
});
