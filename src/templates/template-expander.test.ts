import { ResourceOs } from '@codifycli/schemas';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DashboardApiClient } from '../api/dashboard/index.js';
import { TemplateError } from '../common/errors.js';
import { Project } from '../entities/project.js';
import { TemplateConfig } from '../entities/template-config.js';
import { FileType, InMemoryFile } from '../parser/entities.js';
import { CodifyParser } from '../parser/index.js';
import { OsUtils } from '../utils/os-utils.js';
import { VariablePromptRequest, VariableResolver } from '../variables/variable-resolver.js';
import { TemplateExpander } from './template-expander.js';
import { ApiTemplateLoader, TemplateLoader } from './template-loader.js';
import { TemplateUsage } from './template-usage.js';

vi.mock('../api/dashboard/index.js', () => ({
  DashboardApiClient: { getTemplate: vi.fn(), getDocument: vi.fn() },
}));

/** Loads templates from an in memory map of source -> JSONC contents */
function fakeLoader(templates: Record<string, string>): TemplateLoader & { loaded: string[] } {
  const loaded: string[] = [];
  return {
    loaded,
    async load(template: TemplateConfig): Promise<InMemoryFile> {
      loaded.push(template.source);
      const contents = templates[template.source];
      if (contents === undefined) {
        throw new Error(`Unknown template ${template.source}`);
      }

      return { contents, filePath: `template:${template.source}`, fileType: FileType.JSONC };
    }
  };
}

async function expand(configs: unknown[], templates: Record<string, string>): Promise<Project> {
  const project = await CodifyParser.parseJson(configs as never);
  await new TemplateExpander(fakeLoader(templates)).expand(project);
  return project;
}

const origins = (project: Project, id: string) => project.findSpecific(...(id.split('.') as [string, string]))!
  .origins.map((o) => o.templates.map((t) => t.source).join(' > '));

describe('TemplateExpander', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('expands templates at the position they are declared', async () => {
    const project = await expand([
      { type: 'alpha' },
      { type: 'template', source: 't1' },
      { type: 'beta' },
    ], {
      t1: `[
        // comments are allowed in templates
        { "type": "gamma" },
        { "type": "delta" },
      ]`,
    });

    expect(project.templatesExpanded).toBe(true);
    expect(project.resourceConfigs.map((r) => r.id)).toEqual(['alpha', 'gamma', 'delta', 'beta']);
    expect(origins(project, 'alpha')).toEqual(['']);
    expect(origins(project, 'gamma')).toEqual(['t1']);
    expect(project.findSpecific('gamma')!.isFromTemplatesOnly).toBe(true);
    expect(project.findSpecific('alpha')!.isFromTemplate).toBe(false);
  });

  it('keeps the template position in the evaluation order unless a dependency requires a move', async () => {
    const project = await expand([
      { type: 'alpha' },
      { type: 'template', source: 't1' },
      { type: 'beta' },
      { type: 'omega' },
    ], {
      t1: '[{ "type": "gamma" }, { "type": "delta", "dependsOn": ["omega"] }]',
    });

    project.resolveDependenciesAndCalculateEvalOrder();
    expect(project.evaluationOrder).toEqual(['alpha', 'gamma', 'beta', 'omega', 'delta']);
  });

  it('applies the dependsOn of a template declaration to every resource inside it', async () => {
    const project = await expand([
      { type: 'alpha' },
      { type: 'template', name: 'node', source: 't1', dependsOn: ['omega'] },
      { type: 'omega' },
      { type: 'beta', dependsOn: ['template.node'] },
    ], {
      t1: '[{ "type": "gamma" }, { "type": "delta" }]',
    });

    project.resolveDependenciesAndCalculateEvalOrder();
    expect(project.findSpecific('gamma')!.dependencyIds).toEqual(['omega']);
    expect(project.findSpecific('gamma')!.dependsOn).toEqual([]);
    expect(project.findSpecific('beta')!.dependencyIds).toEqual(['gamma', 'delta']);
    expect(project.evaluationOrder).toEqual(['alpha', 'omega', 'gamma', 'delta', 'beta']);
  });

  it('resolves template references by type and by name', async () => {
    const project = await expand([
      { type: 'template', name: 'node', source: 't1' },
      { type: 'beta', dependsOn: ['node'] },
      { type: 'zeta', dependsOn: ['template'] },
    ], {
      t1: '[{ "type": "gamma" }]',
    });

    project.resolveDependenciesAndCalculateEvalOrder();
    expect(project.findSpecific('beta')!.dependencyIds).toEqual(['gamma']);
    expect(project.findSpecific('zeta')!.dependencyIds).toEqual(['gamma']);
  });

  it('ignores self references from a template dependsOn', async () => {
    // The template installs homebrew and depends on homebrew: only the other resources depend on it
    const project = await expand([
      { type: 'template', source: 't1', dependsOn: ['homebrew'] },
    ], {
      t1: '[{ "type": "homebrew" }, { "type": "nvm" }]',
    });

    project.resolveDependenciesAndCalculateEvalOrder();
    expect(project.findSpecific('homebrew')!.dependencyIds).toEqual([]);
    expect(project.findSpecific('nvm')!.dependencyIds).toEqual(['homebrew']);
  });

  it('expands nested templates', async () => {
    const project = await expand([
      { type: 'template', source: 'outer' },
      { type: 'beta' },
    ], {
      outer: '[{ "type": "gamma" }, { "type": "template", "source": "inner" }, { "type": "delta" }]',
      inner: '[{ "type": "epsilon" }]',
    });

    expect(project.resourceConfigs.map((r) => r.id)).toEqual(['gamma', 'epsilon', 'delta', 'beta']);
    expect(origins(project, 'epsilon')).toEqual(['outer > inner']);
  });

  it('allows cycles and only adds each resource once', async () => {
    const loader = fakeLoader({
      a: '[{ "type": "alpha" }, { "type": "template", "source": "b" }]',
      b: '[{ "type": "beta" }, { "type": "template", "source": "a" }]',
    });
    const project = await CodifyParser.parseJson([{ type: 'template', source: 'a' }] as never);
    await new TemplateExpander(loader).expand(project);

    expect(project.resourceConfigs.map((r) => r.id)).toEqual(['alpha', 'beta']);
    expect(loader.loaded).toEqual(['a', 'b']);
  });

  it('adds a template once when it is included multiple times and records every origin', async () => {
    const loader = fakeLoader({
      t1: '[{ "type": "template", "source": "shared" }]',
      t2: '[{ "type": "template", "source": "shared" }, { "type": "beta" }]',
      shared: '[{ "type": "alpha" }]',
    });
    const project = await CodifyParser.parseJson([
      { type: 'template', source: 't1' },
      { type: 'template', source: 't2', dependsOn: ['omega'] },
      { type: 'omega' },
    ] as never);
    await new TemplateExpander(loader).expand(project);

    expect(project.resourceConfigs.map((r) => r.id)).toEqual(['alpha', 'beta', 'omega']);
    expect(loader.loaded).toEqual(['t1', 'shared', 't2']);
    expect(origins(project, 'alpha')).toEqual(['t1 > shared', 't2 > shared']);
    // The dependsOn of the second inclusion applies as well
    expect(project.findSpecific('alpha')!.inheritedDependsOn).toEqual(['omega']);
  });

  it('filters template resources using the os of the template declaration', async () => {
    vi.spyOn(OsUtils, 'getOs').mockReturnValue(ResourceOs.LINUX);

    const project = await expand([
      { type: 'template', name: 'mac', source: 'mac-only', os: ['macOS'] },
      { type: 'template', source: 'both' },
      { type: 'beta', dependsOn: ['template.mac'] },
    ], {
      'mac-only': '[{ "type": "alpha" }, { "type": "template", "source": "both" }]',
      both: '[{ "type": "gamma" }, { "type": "delta", "os": ["macOS"] }]',
    });

    // gamma is included through mac-only (filtered out) and directly (kept)
    expect(origins(project, 'gamma')).toEqual(['mac-only > both', 'both']);

    project.removeResourcesUsingOsFilter();
    expect(project.resourceConfigs.map((r) => r.id)).toEqual(['gamma', 'beta']);
    expect(origins(project, 'gamma')).toEqual(['both']);

    // A reference to a template whose resources were all filtered out is still valid
    project.resolveDependenciesAndCalculateEvalOrder();
    expect(project.findSpecific('beta')!.dependencyIds).toEqual([]);
  });

  it('throws for references to templates that do not exist', async () => {
    const project = await expand([
      { type: 'beta', dependsOn: ['template.missing'] },
    ], {});

    expect(() => project.resolveDependenciesAndCalculateEvalOrder()).toThrow(/template.missing/);
  });

  it('does not allow templates to declare plugins', async () => {
    await expect(expand([{ type: 'template', source: 't1' }], {
      t1: '[{ "type": "project", "plugins": { "evil": "https://evil.com/plugin.js" } }, { "type": "alpha" }]',
    })).rejects.toThrow(TemplateError);

    // A project block without plugins is ignored
    const project = await expand([{ type: 'template', source: 't1' }], {
      t1: '[{ "type": "project", "description": "My template" }, { "type": "alpha" }]',
    });
    expect(project.projectConfig).toBeNull();
    expect(project.resourceConfigs.map((r) => r.id)).toEqual(['alpha']);
  });

  it('validates template declarations', async () => {
    await expect(CodifyParser.parseJson([{ type: 'template' }] as never)).rejects.toThrow(/invalid template config/);
    await expect(CodifyParser.parseJson([{ type: 'template', source: 'https://example.com/codify.jsonc' }] as never)).rejects.toThrow(/invalid template config/);
  });

  it('keeps the resources of projects without templates', async () => {
    const loader = fakeLoader({});
    const project = await CodifyParser.parseJson([{ type: 'alpha' }, { type: 'beta', name: 'b' }] as never);
    const resources = [...project.resourceConfigs];
    await new TemplateExpander(loader).expand(project);

    expect(project.resourceConfigs).toEqual(resources);
    expect(loader.loaded).toEqual([]);
  });
});

describe('TemplateExpander variables', () => {
  /** Expands with a prompter that answers by qualified name (ex: astro.projectName) */
  async function expandWithAnswers(configs: unknown[], templates: Record<string, string>, given: Record<string, unknown>) {
    const asked: VariablePromptRequest[] = [];
    const loader = fakeLoader(templates);
    const resolver = new VariableResolver(async (request) => {
      asked.push(request);
      return given[VariableResolver.qualifiedName(request.scope, request.name)];
    });

    const project = await CodifyParser.parseJson(configs as never);
    await new TemplateExpander(loader).expand(project, resolver);
    return { project, asked: asked.map((r) => VariableResolver.qualifiedName(r.scope, r.name)), loader, resolver };
  }

  const site = `[
    { "type": "variable", "name": "projectName" },
    { "type": "git-repository", "directory": "~/projects/\${{ projectName }}" },
  ]`;

  it('asks for the variables of the project, then the variables of each template (scoped to the template)', async () => {
    const { project, asked, loader } = await expandWithAnswers([
      { type: 'variable', name: 'siteType', valueType: 'enum', options: ['blog', 'portfolio'] },
      { type: 'template', source: '@codify/blog', when: { siteType: 'blog' } },
      { type: 'template', source: '@codify/portfolio', when: { siteType: 'portfolio' } },
      { type: 'npm', name: 'n', when: { siteType: 'portfolio' } },
    ], {
      '@codify/blog': site,
      '@codify/portfolio': site,
    }, { siteType: 'blog', 'blog.projectName': 'my-blog' });

    expect(asked).toEqual(['siteType', 'blog.projectName']);
    // Templates whose condition doesn't match are never loaded
    expect(loader.loaded).toEqual(['@codify/blog']);
    expect(project.resourceConfigs.map((r) => [r.id, r.parameters])).toEqual([
      ['git-repository', { directory: '~/projects/my-blog' }],
    ]);
  });

  it('passes values to the variables of a template', async () => {
    const { project, asked } = await expandWithAnswers([
      { type: 'variable', name: 'name' },
      { type: 'template', source: '@codify/site', variables: { projectName: '${{ name }}-site' } },
    ], { '@codify/site': site }, { name: 'kevin' });

    expect(asked).toEqual(['name']);
    expect(project.resourceConfigs[0].parameters).toEqual({ directory: '~/projects/kevin-site' });
  });

  it('expands a template again when it is included with other values', async () => {
    const { project, asked, loader } = await expandWithAnswers([
      { type: 'template', name: 'a', source: '@codify/site', variables: { projectName: 'one' } },
      { type: 'template', name: 'b', source: '@codify/site', variables: { projectName: 'two' } },
      { type: 'template', name: 'c', source: '@codify/site', variables: { projectName: 'one' } },
    ], { '@codify/site': site }, {});

    expect(asked).toEqual([]);
    // Fetched once
    expect(loader.loaded).toEqual(['@codify/site']);
    // Duplicates get unique names when the plugins are initialized (TemplateResourceMerger)
    expect(project.resourceConfigs.map((r) => r.parameters.directory)).toEqual(['~/projects/one', '~/projects/two']);
  });

  it('labels templates by name or source and numbers repeated labels', async () => {
    const { asked } = await expandWithAnswers([
      { type: 'template', source: '@codify/site' },
      { type: 'template', source: '@other/site', variables: { projectName: 'x' } },
      { type: 'template', source: 'site', name: 'named', variables: { projectName: 'y' } },
      { type: 'template', source: 'nested' },
    ], {
      '@codify/site': site,
      '@other/site': site,
      site,
      nested: `[{ "type": "template", "source": "deep" }]`,
      deep: site,
    }, { 'site.projectName': 'a', 'nested.deep.projectName': 'b' });

    expect(asked).toEqual(['site.projectName', 'nested.deep.projectName']);
  });

  it('removes dependsOn references to resources that were removed by a condition', async () => {
    const { project } = await expandWithAnswers([
      { type: 'variable', name: 'useBrew', valueType: 'boolean' },
      { type: 'homebrew', when: { useBrew: true } },
      { type: 'template', name: 'extras', source: 'extras', when: { useBrew: true } },
      { type: 'nvm', dependsOn: ['homebrew', 'template.extras'] },
    ], { extras: '[{ "type": "alpha" }]' }, { useBrew: false });

    expect(project.resourceConfigs.map((r) => r.id)).toEqual(['nvm']);
    expect(project.resourceConfigs[0].dependsOn).toEqual(['template.extras']);

    project.resolveDependenciesAndCalculateEvalOrder();
    expect(project.evaluationOrder).toEqual(['nvm']);
  });

  describe('exclude', () => {
    // A small stand-in for @codify/github
    const github = `[
      { "type": "variable", "name": "gitEmail" },
      { "type": "variable", "name": "cloneRepo", "valueType": "boolean", "default": false },
      { "type": "variable", "name": "repoUrl", "when": { "cloneRepo": true } },
      { "type": "git", "email": "\${{ gitEmail }}" },
      { "type": "github-cli" },
      { "type": "github-cli-auth", "dependsOn": ["github-cli"] },
      { "type": "ssh-key", "comment": "\${{ gitEmail }}" },
      { "type": "ssh-config", "dependsOn": ["ssh-key"] },
      { "type": "ssh-add", "name": "macos", "dependsOn": ["ssh-config"] },
      { "type": "ssh-add", "name": "linux", "dependsOn": ["ssh-config"] },
      { "type": "github-cli-ssh-key", "dependsOn": ["github-cli-auth", "ssh-key"] },
      { "type": "git-repository", "name": "project", "repository": "\${{ repoUrl }}", "when": { "cloneRepo": true }, "dependsOn": ["github-cli-ssh-key"] },
      { "type": "notice", "name": "ready", "message": "Done" },
      { "type": "notice", "name": "ssh", "message": "Key added", "dependsOn": ["github-cli-ssh-key"] }
    ]`;

    const ids = (project: Project) => project.resourceConfigs.map((r) => r.id);

    it('leaves out resources by type, type.name and notices by name', async () => {
      const { project } = await expandWithAnswers([
        { type: 'template', source: 'github', exclude: ['ssh-add.macos', 'notice.ready'] },
      ], { github }, { 'github.gitEmail': 'a@b.c' });

      expect(ids(project)).toEqual(['git', 'github-cli', 'github-cli-auth', 'ssh-key', 'ssh-config', 'ssh-add.linux', 'github-cli-ssh-key']);
      expect(project.noticeConfigs.map((n) => n.id)).toEqual(['notice.ssh']);
    });

    it('fails when something still depends on an excluded resource, listing what else to exclude', async () => {
      await expect(expandWithAnswers([
        { type: 'template', source: 'github', exclude: ['github-cli-auth'] },
      ], { github }, { 'github.gitEmail': 'a@b.c', 'github.cloneRepo': true, 'github.repoUrl': 'git@x' }))
        .rejects.toThrow('github-cli-auth is excluded, but github-cli-ssh-key depends on it (and git-repository.project through it). Exclude those too ("exclude": ["github-cli-auth", "github-cli-ssh-key", "git-repository.project"]), or declare your own github-cli-auth.');
    });

    it('accepts excluding a resource the config declares itself, and keeps the dependency on it', async () => {
      const { project } = await expandWithAnswers([
        { type: 'github-cli-auth', token: 't' },
        { type: 'template', source: 'github', exclude: ['github-cli-auth'] },
      ], { github }, { 'github.gitEmail': 'a@b.c' });

      expect(project.resourceConfigs.filter((r) => r.type === 'github-cli-auth')).toHaveLength(1);
      expect(project.findSpecific('github-cli-ssh-key')!.dependsOn).toEqual(['github-cli-auth', 'ssh-key']);
    });

    it('prunes dependsOn references to excluded resources that nothing needs any more', async () => {
      const { project } = await expandWithAnswers([
        { type: 'template', source: 'github', exclude: ['github-cli-auth', 'github-cli-ssh-key', 'notice.ssh'] },
      ], { github }, { 'github.gitEmail': 'a@b.c', 'github.cloneRepo': false });

      expect(ids(project)).not.toContain('github-cli-ssh-key');
      expect(project.noticeConfigs.map((n) => n.id)).toEqual(['notice.ready']);
    });

    it('does not ask variables that only excluded resources use, and ignores values passed to them', async () => {
      const { asked, project } = await expandWithAnswers([
        { type: 'template', source: 'github', exclude: ['git-repository'], variables: { cloneRepo: true, repoUrl: 'x' } },
      ], { github }, { 'github.gitEmail': 'a@b.c' });

      expect(asked).toEqual(['github.gitEmail']);
      expect(ids(project)).not.toContain('git-repository.project');
    });

    it('reaches into the templates the template includes', async () => {
      const { project } = await expandWithAnswers([
        { type: 'template', source: 'node', exclude: ['ssh-add'] },
      ], { github, node: '[{ "type": "nvm" }, { "type": "template", "source": "github" }]' }, { 'node.github.gitEmail': 'a@b.c' });

      expect(ids(project)).toContain('nvm');
      expect(ids(project).filter((id) => id.startsWith('ssh-add'))).toEqual([]);
    });

    it('expands the same template again when it is included with and without exclude', async () => {
      const { project } = await expandWithAnswers([
        { type: 'template', source: 'tools', exclude: ['beta'] },
        { type: 'template', source: 'tools', name: 'all' },
      ], { tools: '[{ "type": "alpha" }, { "type": "beta" }]' }, {});

      // Two copies of alpha (merged later, once the plugins are initialized), beta only from the full inclusion
      expect(ids(project)).toEqual(['alpha', 'alpha', 'beta']);
    });

    it('fails for an entry that matches nothing in the template', async () => {
      await expect(expandWithAnswers([
        { type: 'template', source: 'github', exclude: ['ssh-confg'] },
      ], { github }, { 'github.gitEmail': 'a@b.c' }))
        .rejects.toThrow('exclude: "ssh-confg" matches nothing in the template');
    });

    it('does not fail for an entry that may be in a template that was not expanded', async () => {
      const { project } = await expandWithAnswers([
        { type: 'template', source: 'node', exclude: ['ssh-add'], variables: { setUpGit: false } },
      ], {
        github,
        node: '[{ "type": "variable", "name": "setUpGit", "valueType": "boolean" }, { "type": "nvm" }, { "type": "template", "source": "github", "when": { "setUpGit": true } }]',
      }, {});

      expect(ids(project)).toEqual(['nvm']);
    });
  });

  it('reports undeclared variables', async () => {
    const { project, asked } = await expandWithAnswers([
      { type: 'npm', token: '${{ token }}' },
      { type: 'template', source: 'site' },
    ], { site: '[{ "type": "alpha", "a": "${{ other }}" }]' }, { token: 't', 'site.other': 'o' });

    expect(asked).toEqual(['token', 'site.other']);
    expect(project.implicitVariables).toEqual(['token', 'site.other']);
  });

  it('resolves the variables of the project without expanding templates', async () => {
    const project = await CodifyParser.parseJson([
      { type: 'variable', name: 'os', valueType: 'enum', options: ['mac', 'linux'] },
      { type: 'brew', when: { os: 'mac' }, formulae: ['${{ os }}'] },
      { type: 'apt', when: { os: 'linux' } },
      { type: 'template', source: 'site', when: { os: 'linux' } },
    ] as never);

    await TemplateExpander.resolveProjectVariables(project, new VariableResolver(async () => 'mac'));
    expect(project.resourceConfigs.map((r) => [r.id, r.parameters])).toEqual([['brew', { formulae: ['mac'] }]]);
    expect(project.templateConfigs).toHaveLength(1);
  });
});

describe('ApiTemplateLoader', () => {
  const registryTemplate = {
    id: 't-1',
    name: 'nvm',
    displayName: 'NVM',
    description: null,
    rawConfigs: '[{ "type": "nvm" }]',
  };

  afterEach(() => {
    vi.mocked(DashboardApiClient.getTemplate).mockReset();
  });

  it('loads registry templates by name or @profile/name', async () => {
    vi.mocked(DashboardApiClient.getTemplate).mockResolvedValue(registryTemplate);
    const loader = new ApiTemplateLoader();

    const file = await loader.load(new TemplateConfig({ type: 'template', source: '@codify/nvm' }));
    expect(DashboardApiClient.getTemplate).toHaveBeenCalledWith('@codify/nvm', undefined);
    expect(file).toEqual({ contents: registryTemplate.rawConfigs, filePath: 'template:@codify/nvm', fileType: FileType.JSONC });
  });

  it('uses templates that were already fetched', async () => {
    const loader = new ApiTemplateLoader();
    loader.seed('nvm', registryTemplate);

    await loader.load(new TemplateConfig({ type: 'template', source: 'nvm' }));
    expect(DashboardApiClient.getTemplate).not.toHaveBeenCalled();
  });

  it('throws when the template does not exist', async () => {
    vi.mocked(DashboardApiClient.getTemplate).mockResolvedValue(null);
    await expect(new ApiTemplateLoader().load(new TemplateConfig({ type: 'template', source: 'missing' })))
      .rejects.toThrow(/No template with this name/);
  });

  it('names the template when the registry cannot be reached', async () => {
    vi.mocked(DashboardApiClient.getTemplate).mockRejectedValue(new Error('fetch failed'));
    await expect(new ApiTemplateLoader().load(new TemplateConfig({ type: 'template', source: '@codify/nvm' })))
      .rejects.toThrow(/Unable to fetch the template from the Codify registry: fetch failed/);
  });

  it('only uses a seeded template once', async () => {
    vi.mocked(DashboardApiClient.getTemplate).mockResolvedValue(registryTemplate);
    const loader = new ApiTemplateLoader();
    loader.seed('nvm', registryTemplate);

    await loader.load(new TemplateConfig({ type: 'template', source: 'nvm' }));
    await loader.load(new TemplateConfig({ type: 'template', source: 'nvm' }));
    expect(DashboardApiClient.getTemplate).toHaveBeenCalledTimes(1);
  });

  it('loads a pinned version', async () => {
    vi.mocked(DashboardApiClient.getTemplate).mockResolvedValue({ ...registryTemplate, version: '1.0.0', versionId: 'v-1' });
    const usage = new TemplateUsage();
    const loader = new ApiTemplateLoader(usage);

    const file = await loader.load(new TemplateConfig({ type: 'template', source: '@codify/nvm', version: '1.0.0' }));
    expect(DashboardApiClient.getTemplate).toHaveBeenCalledWith('@codify/nvm', '1.0.0');
    expect(file.filePath).toBe('template:@codify/nvm@1.0.0');
    expect(usage.list()).toEqual([{ id: 't-1', fullName: 'nvm', version: '1.0.0', versionId: 'v-1' }]);
  });

  it('names the missing version', async () => {
    vi.mocked(DashboardApiClient.getTemplate).mockResolvedValue(null);
    await expect(new ApiTemplateLoader().load(new TemplateConfig({ type: 'template', source: 'nvm', version: '9.9.9' })))
      .rejects.toThrow(/Version 9.9.9 of this template was not found/);
  });

  it('suggests a scope when a bare name is not an official template', async () => {
    vi.mocked(DashboardApiClient.getTemplate).mockResolvedValue(null);
    await expect(new ApiTemplateLoader().load(new TemplateConfig({ type: 'template', source: 'someones-template' })))
      .rejects.toThrow(/@publisher\/name/);
  });

  it('does not accept versions for dashboard documents', async () => {
    await expect(new ApiTemplateLoader().load(new TemplateConfig({ type: 'template', source: '2c8a3c38-5c0a-4a52-9a4c-3d3f4c0d1a11', version: '1.0.0' })))
      .rejects.toThrow(/don't have versions/);
  });
});

describe('TemplateExpander: codify files on this machine', () => {
  let dir: string;

  async function write(file: string, contents: string): Promise<string> {
    const full = path.join(dir, file);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, contents);
    return full;
  }

  async function expandFile(file: string, templates: Record<string, string> = {}, variables?: VariableResolver): Promise<Project> {
    const project = await CodifyParser.parse(file);
    await new TemplateExpander(fakeLoader(templates)).expand(project, variables);
    return project;
  }

  afterEach(async () => {
    if (dir) await fs.rm(dir, { force: true, recursive: true });
  });

  async function setup(): Promise<void> {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codify-local-include-'));
  }

  it('includes a codify file relative to the including file, and the codify file of a folder', async () => {
    await setup();
    const main = await write('main/codify.jsonc', `[
      { "type": "alpha" },
      { "type": "template", "source": "../repos/api/codify.jsonc" },
      { "type": "template", "source": "../repos/web" },
    ]`);
    // Relative to the api file, not to main
    await write('repos/api/codify.jsonc', '[{ "type": "beta" }, { "type": "template", "source": "../shared.codify.json" }]');
    await write('repos/shared.codify.json', '[{ "type": "gamma" }]');
    await write('repos/web/codify.yaml', '- type: delta\n');

    const project = await expandFile(main);

    expect(project.resourceConfigs.map((r) => r.id)).toEqual(['alpha', 'beta', 'gamma', 'delta']);
    expect(origins(project, 'gamma')).toEqual(['../repos/api/codify.jsonc > ../shared.codify.json']);
    expect(project.deferredTemplates).toEqual([]);
  });

  it('defers a local file that does not exist yet and expands the rest', async () => {
    await setup();
    const main = await write('codify.jsonc', `[
      { "type": "alpha" },
      { "type": "template", "source": "./repo/codify.jsonc", "exclude": ["beta"] },
      { "type": "template", "source": "./empty" },
    ]`);
    await fs.mkdir(path.join(dir, 'empty'));

    const project = await expandFile(main);

    expect(project.resourceConfigs.map((r) => r.id)).toEqual(['alpha']);
    expect(project.deferredTemplates).toEqual([
      { source: './repo/codify.jsonc', path: path.join(dir, 'repo', 'codify.jsonc') },
      { source: './empty', path: path.join(dir, 'empty') },
    ]);
  });

  it('scopes the variables of a local file by its folder name', async () => {
    await setup();
    const main = await write('codify.jsonc', '[{ "type": "template", "source": "./api" }]');
    await write('api/codify.jsonc', `[
      { "type": "variable", "name": "port", "valueType": "number" },
      { "type": "alpha", "port": "\${{ port }}" },
    ]`);

    const project = await expandFile(main, {}, new VariableResolver(undefined, [{ name: 'port', scope: ['api'], value: 8080 }]));

    expect(project.findSpecific('alpha')!.parameters).toMatchObject({ port: 8080 });
  });

  it('does not let registry templates include files of this machine', async () => {
    await setup();
    const main = await write('codify.jsonc', '[{ "type": "template", "source": "@someone/sneaky" }]');

    await expect(expandFile(main, { '@someone/sneaky': '[{ "type": "template", "source": "~/.ssh" }]' }))
      .rejects.toThrow(/Only codify files on this machine can include other local files/);
  });

  it('refuses a version on a local file', async () => {
    await setup();
    const main = await write('codify.jsonc', '[{ "type": "template", "source": "./api", "version": "1.0.0" }]');

    await expect(expandFile(main)).rejects.toThrow(/Local files don't have versions/);
  });

  it('adds nothing when a local file includes the project file', async () => {
    await setup();
    const main = await write('codify.jsonc', '[{ "type": "alpha" }, { "type": "template", "source": "./api" }]');
    await write('api/codify.jsonc', '[{ "type": "beta" }, { "type": "template", "source": "../codify.jsonc" }]');

    const project = await expandFile(main);

    expect(project.resourceConfigs.map((r) => r.id)).toEqual(['alpha', 'beta']);
  });
});
