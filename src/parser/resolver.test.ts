import { vol } from 'memfs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MockReporter } from '../../test/orchestrator/mocks/reporter.js';
import type { TemplateSummary } from '../api/dashboard/types.js';

import { DashboardApiClient } from '../api/dashboard/index.js';
import { NoCodifyFilesError } from '../common/errors.js';
import { LoginHelper } from '../connect/login-helper.js';
import { CodifyResolver, CodifySourceType } from './resolver.js';

/** The source of templates passed on the command line */
const templates = (...targets: Array<[string, unknown] | string>) => ({
  type: CodifySourceType.TEMPLATE,
  targets: targets.map((t) => (typeof t === 'string' ? { resourceType: t } : { location: t[0], template: t[1] })),
  templateNameClashes: [],
});

vi.mock('node:fs/promises', async () => {
  const { fs } = await import('memfs');
  return fs.promises;
});

vi.mock('../api/dashboard/index.js', () => ({
  DashboardApiClient: {
    getTemplate: vi.fn(),
    getDefaultDocumentId: vi.fn(),
    listDocuments: vi.fn(),
  },
}));

vi.mock('../connect/login-helper.js', () => ({
  LoginHelper: { get: vi.fn(() => ({ isLoggedIn: false })) },
}));

const template = { id: 't1', name: 'nvm', displayName: 'NVM', description: null, rawConfigs: '[]' };

describe('CodifyResolver', () => {
  beforeEach(() => {
    vi.spyOn(process, 'cwd').mockReturnValue('/project');
    vol.fromJSON({ '/project/.keep': '' });
  });

  afterEach(() => {
    vol.reset();
    vi.clearAllMocks();
    vi.restoreAllMocks();
  });

  it('resolves a UUID to a remote document without touching the file system', async () => {
    const id = '3fa85f64-5717-4562-b3fc-2c963f66afa6';
    const result = await CodifyResolver.resolve({ location: id }, new MockReporter());

    expect(result).toEqual({ type: CodifySourceType.REMOTE, documentId: id });
  });

  it('resolves an explicit file path', async () => {
    vol.fromJSON({ '/project/setup.codify.jsonc': '[]' });
    const result = await CodifyResolver.resolve({ location: '/project/setup.codify.jsonc' }, new MockReporter());

    expect(result).toEqual({ type: CodifySourceType.LOCAL, path: '/project/setup.codify.jsonc' });
  });

  it('resolves the single codify file in the current directory to an absolute path', async () => {
    vol.fromJSON({ '/project/codify.jsonc': '[]', '/project/README.md': '' });
    const result = await CodifyResolver.resolve({}, new MockReporter());

    expect(result).toEqual({ type: CodifySourceType.LOCAL, path: '/project/codify.jsonc' });
  });

  it('prompts the user when a directory has multiple codify files', async () => {
    vol.fromJSON({ '/project/a.codify.jsonc': '[]', '/project/b.codify.yaml': '' });
    const promptOptions = vi.fn(() => 1);

    const result = await CodifyResolver.resolve({}, new MockReporter({ promptOptions }));

    expect(promptOptions).toHaveBeenCalledWith(expect.any(String), ['a.codify.jsonc', 'b.codify.yaml']);
    expect(result).toEqual({ type: CodifySourceType.LOCAL, path: '/project/b.codify.yaml' });
  });

  it('resolves a template by name when templates are allowed', async () => {
    vi.mocked(DashboardApiClient.getTemplate).mockResolvedValue(template);
    const result = await CodifyResolver.resolve({ location: 'nvm', allowTemplates: true }, new MockReporter());

    expect(DashboardApiClient.getTemplate).toHaveBeenCalledWith('nvm');
    expect(result).toEqual(templates(['nvm', template]));
  });

  it('prefers a local directory over a template with the same name', async () => {
    vol.fromJSON({ '/project/nvm/codify.jsonc': '[]' });
    const result = await CodifyResolver.resolve({ location: 'nvm', allowTemplates: true }, new MockReporter());

    expect(DashboardApiClient.getTemplate).not.toHaveBeenCalled();
    expect(result).toEqual({ type: CodifySourceType.LOCAL, path: '/project/nvm/codify.jsonc' });
  });

  it('does not look up templates unless allowed', async () => {
    await expect(CodifyResolver.resolve({ location: 'nvm' }, new MockReporter()))
      .rejects.toThrow(NoCodifyFilesError);
    expect(DashboardApiClient.getTemplate).not.toHaveBeenCalled();
  });

  it('throws NoCodifyFilesError when the template does not exist', async () => {
    vi.mocked(DashboardApiClient.getTemplate).mockResolvedValue(null);

    await expect(CodifyResolver.resolve({ location: 'does-not-exist', allowTemplates: true }, new MockReporter()))
      .rejects.toThrow('No Codify file, directory, or template found matching "does-not-exist"');
  });

  it('throws NoCodifyFilesError with usage help for an empty directory', async () => {
    const error = await CodifyResolver.resolve({}, new MockReporter()).catch((e) => e);

    expect(error).toBeInstanceOf(NoCodifyFilesError);
    expect(error.message).toBe('No Codify files found in /project');
    expect(error.formattedMessage()).toContain('codify apply <template name>');
  });

  it('returns null for an empty directory when allowEmpty is set', async () => {
    const result = await CodifyResolver.resolve({ allowEmpty: true }, new MockReporter());
    expect(result).toBeNull();
  });

  it('falls back to the default dashboard document when logged in', async () => {
    vi.mocked(LoginHelper.get).mockReturnValue({ isLoggedIn: true } as LoginHelper);
    vi.mocked(DashboardApiClient.getDefaultDocumentId).mockResolvedValue('doc-id');

    const result = await CodifyResolver.resolve({}, new MockReporter());

    expect(result).toEqual({ type: CodifySourceType.REMOTE, documentId: 'doc-id' });
  });

  it('opens the browser with the user\'s setups for codify apply instead of applying the default document', async () => {
    vi.mocked(LoginHelper.get).mockReturnValue({ isLoggedIn: true } as LoginHelper);
    vi.mocked(DashboardApiClient.getDefaultDocumentId).mockResolvedValue('doc-id');
    const setup = { id: 'setup-id', isDefault: false, name: 'Home Mac', owned: true, ownerName: null, resources: ['nvm'], updatedAt: null };
    const promptBrowse = vi.fn(() => [{ kind: 'setup' as const, setup }]);

    const result = await CodifyResolver.resolve({ offerBrowser: true }, new MockReporter({ promptBrowse }));

    expect(DashboardApiClient.getDefaultDocumentId).not.toHaveBeenCalled();
    expect(promptBrowse).toHaveBeenCalledWith(expect.objectContaining({
      kinds: ['setup', 'template'],
      loginHint: false,
      message: 'No Codify files found in /project. Choose one of your setups or a template instead.',
    }));
    expect(result).toEqual({ type: CodifySourceType.REMOTE, documentId: 'setup-id' });
  });

  it('never applies the default document for codify apply when the browser can\'t be shown', async () => {
    vi.mocked(LoginHelper.get).mockReturnValue({ isLoggedIn: true } as LoginHelper);
    vi.mocked(DashboardApiClient.getDefaultDocumentId).mockResolvedValue('doc-id');

    await expect(CodifyResolver.resolve({ offerBrowser: true }, new MockReporter()))
      .rejects.toThrow('No Codify files found in /project');
    expect(DashboardApiClient.getDefaultDocumentId).not.toHaveBeenCalled();
  });

  it('says where setups come from when the user is not logged in', async () => {
    vi.mocked(LoginHelper.get).mockReturnValue({ isLoggedIn: false } as LoginHelper);
    const promptBrowse = vi.fn(() => null);
    await expect(CodifyResolver.resolve({ offerBrowser: true }, new MockReporter({ promptBrowse }))).rejects.toThrow();

    expect(promptBrowse).toHaveBeenCalledWith(expect.objectContaining({ kinds: ['template'], loginHint: true }));
  });
});

describe('CodifyResolver.resolveTargets', () => {
  const resourceTypes = ['nvm', 'pyenv', 'homebrew', 'docker'];
  const jsEssentials = { ...template, id: 't2', name: '@codifycli/js-essentials' };
  let getResourceTypes: ReturnType<typeof vi.fn<() => Promise<string[]>>>;

  const resolveTargets = (targets: string[], kind?: 'resource' | 'template') =>
    CodifyResolver.resolveTargets({ targets, kind, getResourceTypes }, new MockReporter());

  beforeEach(() => {
    vi.spyOn(process, 'cwd').mockReturnValue('/project');
    vol.fromJSON({ '/project/.keep': '' });
    getResourceTypes = vi.fn(async () => resourceTypes);
    vi.mocked(DashboardApiClient.getTemplate).mockImplementation(async (name: string) => {
      if (name === 'nvm') return template;
      if (name === '@codifycli/js-essentials') return jsEssentials;
      return null;
    });
  });

  afterEach(() => {
    vol.reset();
    vi.clearAllMocks();
    vi.restoreAllMocks();
  });

  it('resolves resource types', async () => {
    const result = await resolveTargets(['pyenv', 'homebrew', 'pyenv']);

    expect(result).toEqual({ type: CodifySourceType.RESOURCES, resourceTypes: ['pyenv', 'homebrew'], templateNameClashes: [] });
  });

  it('prefers a resource type over a template with the same name and reports the clash', async () => {
    const result = await resolveTargets(['nvm', 'pyenv']);

    expect(result).toEqual({ type: CodifySourceType.RESOURCES, resourceTypes: ['nvm', 'pyenv'], templateNameClashes: ['nvm'] });
  });

  it('ignores errors of the template lookup when the targets are resource types (ex: offline)', async () => {
    vi.mocked(DashboardApiClient.getTemplate).mockRejectedValue(new Error('offline'));
    const result = await resolveTargets(['nvm']);

    expect(result).toEqual({ type: CodifySourceType.RESOURCES, resourceTypes: ['nvm'], templateNameClashes: [] });
  });

  it('resolves a scoped template without starting the plugins', async () => {
    const result = await resolveTargets(['@codifycli/js-essentials']);

    expect(getResourceTypes).not.toHaveBeenCalled();
    expect(result).toEqual(templates(['@codifycli/js-essentials', jsEssentials]));
  });

  it('resolves a bare template name that is not a resource type', async () => {
    const other = { ...template, name: 'web-dev' };
    vi.mocked(DashboardApiClient.getTemplate).mockResolvedValue(other);

    expect(await resolveTargets(['web-dev'])).toEqual(templates(['web-dev', other]));
  });

  it('prefers a directory with codify files over a resource type with the same name', async () => {
    vol.fromJSON({ '/project/nvm/codify.jsonc': '[]' });
    const result = await resolveTargets(['nvm']);

    expect(getResourceTypes).not.toHaveBeenCalled();
    expect(result).toEqual({ type: CodifySourceType.LOCAL, path: '/project/nvm/codify.jsonc' });
  });

  it('does not treat a directory without codify files as a file target', async () => {
    vol.fromJSON({ '/project/docker/Dockerfile': '' });
    const result = await resolveTargets(['docker']);

    expect(result).toMatchObject({ type: CodifySourceType.RESOURCES, resourceTypes: ['docker'] });
  });

  it('resolves paths and document ids as files', async () => {
    vol.fromJSON({ '/project/setup.codify.jsonc': '[]' });
    const id = '3fa85f64-5717-4562-b3fc-2c963f66afa6';

    expect(await resolveTargets(['./setup.codify.jsonc'])).toEqual({ type: CodifySourceType.LOCAL, path: '/project/setup.codify.jsonc' });
    expect(await resolveTargets([id])).toEqual({ type: CodifySourceType.REMOTE, documentId: id });
    await expect(resolveTargets(['./missing.jsonc'])).rejects.toThrow(NoCodifyFilesError);
    expect(getResourceTypes).not.toHaveBeenCalled();
  });

  it('applies templates and resource types together, in the order they were passed', async () => {
    const result = await resolveTargets(['pyenv', '@codifycli/js-essentials', 'homebrew']);

    expect(result).toEqual(templates('pyenv', ['@codifycli/js-essentials', jsEssentials], 'homebrew'));
  });

  it('reports resource types that are also templates when they are applied with templates', async () => {
    const result = await resolveTargets(['@codifycli/js-essentials', 'nvm']);

    expect(result).toEqual({ ...templates(['@codifycli/js-essentials', jsEssentials], 'nvm'), templateNameClashes: ['nvm'] });
  });

  it('does not combine a file with other targets', async () => {
    vol.fromJSON({ '/project/setup.codify.jsonc': '[]' });

    await expect(resolveTargets(['./setup.codify.jsonc', 'nvm']))
      .rejects.toThrow('"./setup.codify.jsonc" is a codify file and can\'t be combined with other arguments ("nvm")');
    await expect(resolveTargets(['a.jsonc', 'b.jsonc']))
      .rejects.toThrow('Only one codify file can be applied at a time. Received: "a.jsonc", "b.jsonc".');
  });

  it('applies several templates in the order they were passed', async () => {
    const one = { ...template, id: 'one' };
    const two = { ...template, id: 'two' };
    vi.mocked(DashboardApiClient.getTemplate).mockImplementation(async (name: string) => (name === '@a/one' ? one : two));

    expect(await resolveTargets(['@a/two', '@a/one'])).toEqual(templates(['@a/two', two], ['@a/one', one]));
  });

  it('reports a template that does not exist among several', async () => {
    await expect(resolveTargets(['@codifycli/js-essentials', '@a/missing'])).rejects.toThrow(NoCodifyFilesError);
  });

  it('suggests a resource type for a typo', async () => {
    await expect(resolveTargets(['pyenvv']))
      .rejects.toThrow('No Codify file, directory, resource type or template found matching "pyenvv". Did you mean "pyenv"?');
  });

  it('reports a typo before reporting a mix of kinds', async () => {
    await expect(resolveTargets(['nvm', 'pyenvv'])).rejects.toThrow('Did you mean "pyenv"?');
  });

  describe('--resource', () => {
    it('reads every target as a resource type without looking up templates or files', async () => {
      vol.fromJSON({ '/project/nvm/codify.jsonc': '[]' });
      const result = await resolveTargets(['nvm', 'pyenv'], 'resource');

      expect(DashboardApiClient.getTemplate).not.toHaveBeenCalled();
      expect(result).toEqual({ type: CodifySourceType.RESOURCES, resourceTypes: ['nvm', 'pyenv'], templateNameClashes: [] });
    });

    it('rejects unknown resource types', async () => {
      await expect(resolveTargets(['homebrw'], 'resource'))
        .rejects.toThrow('"homebrw" is not a resource type supported by the plugins. Did you mean "homebrew"?');
    });
  });

  describe('--template', () => {
    it('reads the target as a template even when it is a resource type', async () => {
      const result = await resolveTargets(['nvm'], 'template');

      expect(getResourceTypes).not.toHaveBeenCalled();
      expect(result).toEqual(templates(['nvm', template]));
    });

    it('reads several templates', async () => {
      const result = await resolveTargets(['nvm', '@codifycli/js-essentials'], 'template');

      expect(result).toEqual(templates(['nvm', template], ['@codifycli/js-essentials', jsEssentials]));
    });

    it('names every template that does not exist', async () => {
      await expect(resolveTargets(['nvm', '@a/x', '@a/y'], 'template'))
        .rejects.toThrow('No templates named "@a/x", "@a/y" were found in the Codify registry.');
    });

    it('throws when the template does not exist', async () => {
      await expect(resolveTargets(['pyenv'], 'template')).rejects.toThrow('No template named "pyenv" was found in the Codify registry.');
    });
  });
});

describe('CodifyResolver: browser instead of "not found"', () => {
  const resourceTypes = ['nvm', 'pyenv'];
  const picked = {
    id: 't3', name: 'python-data', profileName: 'codify', fullName: '@codify/python-data', displayName: 'Python data',
    description: null, category: null, tags: [], os: [], applyCount: 3, weeklyApplies: 0, ratingAvg: null,
    ratingCount: 0, scriptCount: 0, resourceTypes: ['pyenv'], version: '1.0.0',
  };
  const pickedTemplate = { ...template, id: 't3', name: 'python-data', fullName: '@codify/python-data' };
  const pickedItem = { kind: 'template' as const, template: picked };
  const definitions = new Map(resourceTypes.map((type) => [type, { type, dependencies: [], primaryParameters: ['versions'] }]));
  const getResourceDefinitions = async () => definitions as never;
  const getResourceTypes = async () => resourceTypes;

  beforeEach(() => {
    vi.spyOn(process, 'cwd').mockReturnValue('/project');
    vol.fromJSON({ '/project/.keep': '' });
    vi.mocked(DashboardApiClient.getTemplate).mockImplementation(async (name: string) =>
      name === '@codify/python-data' ? pickedTemplate : null);
    // Logged in users get their default document before the browser
    vi.mocked(LoginHelper.get).mockReturnValue({ isLoggedIn: false } as ReturnType<typeof LoginHelper.get>);
  });

  afterEach(() => {
    vol.reset();
    vi.clearAllMocks();
    vi.restoreAllMocks();
  });

  it('opens the browser with the name that was not found and applies the template the user picks', async () => {
    const promptBrowse = vi.fn(() => [pickedItem]);
    const result = await CodifyResolver.resolveTargets(
      { targets: ['pythn'], getResourceTypes, offerBrowser: true },
      new MockReporter({ promptBrowse }),
    );

    expect(promptBrowse).toHaveBeenCalledWith(expect.objectContaining({
      query: 'pythn',
      message: expect.stringContaining('No Codify file, directory, resource type or template found matching "pythn"'),
    }));
    expect(DashboardApiClient.getTemplate).toHaveBeenCalledWith('@codify/python-data');
    expect(result).toEqual(templates(['@codify/python-data', pickedTemplate]));
  });

  it('keeps the error when the user cancels the browser', async () => {
    await expect(CodifyResolver.resolveTargets(
      { targets: ['pythn'], getResourceTypes, offerBrowser: true },
      new MockReporter({ promptBrowse: () => null }),
    )).rejects.toThrow(NoCodifyFilesError);
  });

  it('keeps the error for reporters without the browser (json, plain)', async () => {
    const reporter = new MockReporter();
    // @ts-expect-error - a reporter that doesn't implement the optional method
    reporter.promptBrowse = undefined;

    await expect(CodifyResolver.resolveTargets(
      { targets: ['pythn'], getResourceTypes, offerBrowser: true },
      reporter,
    )).rejects.toThrow(NoCodifyFilesError);
  });

  it('does not open the browser unless the command asks for it', async () => {
    const promptBrowse = vi.fn(() => [pickedItem]);
    await expect(CodifyResolver.resolveTargets(
      { targets: ['pythn'], getResourceTypes },
      new MockReporter({ promptBrowse }),
    )).rejects.toThrow(NoCodifyFilesError);
    expect(promptBrowse).not.toHaveBeenCalled();
  });

  it('does not open the browser for paths: the file name is most likely misspelled', async () => {
    const promptBrowse = vi.fn(() => [pickedItem]);
    for (const target of ['./missing.codify.jsonc', 'configs/missing', 'setup.jsonc']) {
      await expect(CodifyResolver.resolveTargets(
        { targets: [target], getResourceTypes, offerBrowser: true },
        new MockReporter({ promptBrowse }),
      )).rejects.toThrow();
    }

    expect(promptBrowse).not.toHaveBeenCalled();
  });

  it('does not open the browser when there are several targets', async () => {
    const promptBrowse = vi.fn(() => [pickedItem]);
    await expect(CodifyResolver.resolveTargets(
      { targets: ['nvm', 'pythn'], getResourceTypes, offerBrowser: true },
      new MockReporter({ promptBrowse }),
    )).rejects.toThrow(NoCodifyFilesError);
    expect(promptBrowse).not.toHaveBeenCalled();
  });

  it('opens the browser for --template names that are not found', async () => {
    const promptBrowse = vi.fn(() => [pickedItem]);
    const result = await CodifyResolver.resolveTargets(
      { targets: ['pythn'], kind: 'template', getResourceTypes, offerBrowser: true },
      new MockReporter({ promptBrowse }),
    );

    expect(promptBrowse).toHaveBeenCalledWith(expect.objectContaining({ query: 'pythn' }));
    expect(result).toMatchObject({ type: CodifySourceType.TEMPLATE, targets: [{ location: '@codify/python-data' }] });
  });

  it('opens the browser when the current directory has no codify file', async () => {
    const promptBrowse = vi.fn(() => [pickedItem]);
    const result = await CodifyResolver.resolve({ offerBrowser: true }, new MockReporter({ promptBrowse }));

    expect(promptBrowse).toHaveBeenCalledWith(expect.objectContaining({
      message: expect.stringContaining('No Codify files found in /project'),
      query: undefined,
    }));
    expect(result).toMatchObject({ type: CodifySourceType.TEMPLATE, targets: [{ location: '@codify/python-data' }] });
  });

  it('does not open the browser for a directory passed with --path', async () => {
    vol.fromJSON({ '/project/other/.keep': '' });
    const promptBrowse = vi.fn(() => [pickedItem]);

    await expect(CodifyResolver.resolve(
      { location: '/project/other', offerBrowser: true },
      new MockReporter({ promptBrowse }),
    )).rejects.toThrow(NoCodifyFilesError);
    expect(promptBrowse).not.toHaveBeenCalled();
  });

  it('fails clearly if the picked template disappeared in the meantime', async () => {
    vi.mocked(DashboardApiClient.getTemplate).mockResolvedValue(null);
    await expect(CodifyResolver.resolveTargets(
      { targets: ['pythn'], getResourceTypes, offerBrowser: true },
      new MockReporter({ promptBrowse: () => [pickedItem] }),
    )).rejects.toThrow('The template "@codify/python-data" is no longer available.');
  });
  it('offers templates and resources when the plugins are available, and applies the resource the user picks', async () => {
    const promptBrowse = vi.fn(() => [{
      kind: 'resource' as const,
      resource: { asksFor: [], category: null, description: null, keywords: [], templateCount: 0, type: 'pyenv' },
    }]);
    const result = await CodifyResolver.resolveTargets(
      { targets: ['pythn'], getResourceTypes, getResourceDefinitions, offerBrowser: true },
      new MockReporter({ promptBrowse }),
    );

    expect(promptBrowse).toHaveBeenCalledWith(expect.objectContaining({
      kinds: ['template', 'resource'],
      loginHint: true,
      message: expect.stringContaining('Choose a template or a resource instead'),
    }));
    expect(result).toEqual({ type: CodifySourceType.RESOURCES, resourceTypes: ['pyenv'], templateNameClashes: [] });
  });

  it('only offers resources for --resource names that are not found', async () => {
    const promptBrowse = vi.fn(() => null);
    await expect(CodifyResolver.resolveTargets(
      { targets: ['pyenvv'], kind: 'resource', getResourceTypes, getResourceDefinitions, offerBrowser: true },
      new MockReporter({ promptBrowse }),
    )).rejects.toThrow('"pyenvv" is not a resource type supported by the plugins. Did you mean "pyenv"?');

    expect(promptBrowse).toHaveBeenCalledWith(expect.objectContaining({ kinds: ['resource'], query: 'pyenvv' }));
  });

  it('applies several picks together, in the order they were picked', async () => {
    const web = { ...template, id: 'web', name: '@codify/web' };
    vi.mocked(DashboardApiClient.getTemplate).mockImplementation(async (name) => (name === '@codify/web' ? web : null));
    const resource = (type: string) => ({
      kind: 'resource' as const,
      resource: { asksFor: [], category: null, description: null, keywords: [], templateCount: 0, type },
    });
    const summary = { fullName: '@codify/web' } as TemplateSummary;

    const mixed = await CodifyResolver.resolveTargets(
      { targets: ['pythn'], getResourceTypes, getResourceDefinitions, offerBrowser: true },
      new MockReporter({ promptBrowse: () => [resource('nvm'), { kind: 'template', template: summary }, resource('pyenv')] }),
    );
    expect(mixed).toEqual({
      type: CodifySourceType.TEMPLATE,
      targets: [{ resourceType: 'nvm' }, { location: '@codify/web', template: web }, { resourceType: 'pyenv' }],
      templateNameClashes: [],
    });

    const resourcesOnly = await CodifyResolver.resolveTargets(
      { targets: ['pythn'], getResourceTypes, getResourceDefinitions, offerBrowser: true },
      new MockReporter({ promptBrowse: () => [resource('nvm'), resource('pyenv')] }),
    );
    expect(resourcesOnly).toEqual({ type: CodifySourceType.RESOURCES, resourceTypes: ['nvm', 'pyenv'], templateNameClashes: [] });
  });
});
