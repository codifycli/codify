import { OS, ResourceDefinition, ResourceOs } from '@codifycli/schemas';
import { afterEach, describe, expect, it } from 'vitest';

import { LinuxDistroNotSupportedError, OperatingSystemNotSupportedError } from '../common/errors.js';
import { ResourceDefinitionMap } from '../plugins/plugin-manager.js';
import { Host } from '../targets/host.js';
import { NoticeConfig } from './notice-config.js';
import { Project } from './project.js';
import { ResourceConfig, TemplateRef } from './resource-config.js';

type Def = Partial<ResourceDefinition> & { operatingSystems?: OS[] };

function definitions(defs: Record<string, Def>): ResourceDefinitionMap {
  return new Map(Object.entries(defs).map(([type, d]) => [type, { type, dependencies: [], requires: [], ...d } as ResourceDefinition]));
}

const ALL = [OS.Darwin, OS.Linux, OS.Windows];
const DEFS = definitions({
  winget: { operatingSystems: [OS.Windows] },
  vscode: { operatingSystems: ALL },
  git: { operatingSystems: ALL, requires: ['winget'], requiresByOs: { windows: ['winget'], linux: [] } },
  nvm: { operatingSystems: [OS.Darwin, OS.Linux], requires: ['curl'], requiresByOs: { linux: ['curl'], macOS: ['homebrew'] } },
  curl: { operatingSystems: [OS.Darwin, OS.Linux] },
  homebrew: { operatingSystems: [OS.Darwin] },
  wsl: { operatingSystems: [OS.Windows] },
  pyenv: { operatingSystems: [OS.Darwin, OS.Linux], linuxDistros: ['debian-based'] as never },
});

function templateRef(source: string, extra: Partial<TemplateRef> = {}): TemplateRef {
  return { id: `template.${source}`, name: source, source, sourceKey: source, dependsOn: [], ...extra };
}

function fromTemplate(config: ConstructorParameters<typeof ResourceConfig>[0], ref: TemplateRef): ResourceConfig {
  const resource = new ResourceConfig(config);
  resource.origins = [{ templates: [ref] }];
  return resource;
}

/** Parses, resolves targets and filters like PluginInitOrchestrator, then adds the required resources and orders them */
async function prepare(host: ResourceOs, configs: Array<ResourceConfig | ConstructorParameters<typeof ResourceConfig>[0]>, allDefs = DEFS) {
  // Plugins send `requires` for the OS they run on
  const defs: ResourceDefinitionMap = new Map([...allDefs].map(([type, d]) => [type, { ...d, requires: d.requiresByOs?.[host] ?? d.requires }]));
  Host.simulate(host);
  const project = new Project(null, configs.map((c) => c instanceof ResourceConfig ? c : new ResourceConfig(c)), []);
  project.resolveTargets(defs);
  project.removeResourcesUsingOsFilter();
  await project.removeResourcesUsingDistroFilter();
  const added = project.addRequiredResources(defs);
  project.resolveDependenciesAndCalculateEvalOrder(defs);
  return { added, project };
}

const keys = (project: Project) => project.resourceConfigs.map((r) => r.key);
const dependencyKeys = (project: Project, key: string) => project.resourceConfigs.find((r) => r.key === key)!.dependencyIds;

describe('Targets', () => {
  afterEach(() => {
    Host.use(null);
  });

  describe('off Windows', () => {
    it('leaves target windows resources out on Linux and keeps wsl ones on this machine', async () => {
      const { project } = await prepare(ResourceOs.LINUX, [
        { type: 'vscode', target: 'windows' },
        { type: 'git', target: 'wsl' },
        { type: 'nvm', dependsOn: ['vscode', 'wsl:git', 'windows:winget'] },
      ]);

      expect(keys(project)).toEqual(['curl', 'git', 'nvm']);
      expect(project.resourceConfigs.every((r) => r.target === undefined)).toBe(true);
      // Pointing to a resource left out like an os filter; wsl: means this machine
      expect(project.resourceConfigs.find((r) => r.type === 'nvm')!.dependsOn).toEqual(['git']);
      expect(dependencyKeys(project, 'nvm')).toEqual(['git', 'curl']);
      expect(project.removedResourceIds.has('vscode')).toBe(true);
    });

    it('leaves wsl and windows resources out on macOS', async () => {
      const { project } = await prepare(ResourceOs.MACOS, [
        { type: 'vscode', target: 'windows' },
        { type: 'git', target: 'wsl:Ubuntu' },
        { type: 'nvm' },
      ]);

      expect(keys(project)).toEqual(['homebrew', 'nvm']);
    });

    it('applies the target of a template declaration through origins, resources and notices', async () => {
      const windowsTemplate = templateRef('windows-dev', { target: 'windows' });
      const notice = new NoticeConfig({ type: 'notice', message: 'Restart your terminal' });
      notice.origins = [{ templates: [windowsTemplate] }];

      Host.simulate(ResourceOs.LINUX);
      const project = new Project(null, [
        fromTemplate({ type: 'vscode' }, windowsTemplate),
        // Its own target wins over the template's
        fromTemplate({ type: 'git', target: 'wsl' }, windowsTemplate),
      ], []);
      project.noticeConfigs = [notice];
      project.resolveTargets(DEFS);

      expect(keys(project)).toEqual(['git']);
      expect(project.noticeConfigs).toEqual([]);
    });

    it('keeps keys equal to ids', async () => {
      const { project } = await prepare(ResourceOs.LINUX, [{ type: 'git' }, { type: 'nvm', dependsOn: ['git'] }]);
      expect(project.evaluationOrder).toEqual(['curl', 'git', 'nvm']);
    });
  });

  describe('on Windows', () => {
    it('resolves targets: declared, Windows only definitions, then WSL', async () => {
      const { project } = await prepare(ResourceOs.WINDOWS, [
        { type: 'vscode' },
        { type: 'winget' },
        { type: 'git', target: 'windows' },
        { type: 'nvm' },
      ], definitions({ ...Object.fromEntries(DEFS), vscode: { operatingSystems: [OS.Windows] } } as never));

      expect(Object.fromEntries(project.resourceConfigs.map((r) => [r.id, r.target]))).toMatchObject({
        vscode: 'windows',
        winget: 'windows',
        git: 'windows',
        nvm: 'wsl',
      });
    });

    it('gives a template target to the resources of the template', async () => {
      const { project } = await prepare(ResourceOs.WINDOWS, [
        fromTemplate({ type: 'git' }, templateRef('python', { target: 'wsl:Debian' })),
        fromTemplate({ type: 'vscode' }, templateRef('outer', { target: 'windows' })),
      ]);

      expect(project.resourceConfigs.find((r) => r.type === 'git')!.target).toBe('wsl:Debian');
      expect(project.resourceConfigs.find((r) => r.type === 'vscode')!.target).toBe('windows');
    });

    it('keeps the same type once per target and keys them by target', async () => {
      const { project } = await prepare(ResourceOs.WINDOWS, [
        { type: 'git', target: 'windows' },
        { type: 'git' },
      ]);

      const gits = project.resourceConfigs.filter((r) => r.type === 'git');
      expect(gits.map((g) => g.id)).toEqual(['git', 'git']);
      expect(gits.map((g) => g.key)).toEqual(['windows:git', 'wsl:git']);
      expect(project.evaluationOrder).toContain('windows:git');
      expect(project.evaluationOrder).toContain('wsl:git');
      expect(project.getPlanRequest('wsl:git')?.core).toEqual({ type: 'git' });
    });

    it('names duplicates within one target', async () => {
      const { project } = await prepare(ResourceOs.WINDOWS, [
        { type: 'git', target: 'wsl' },
        { type: 'git' },
      ]);

      expect(project.resourceConfigs.filter((r) => r.type === 'git').map((g) => g.key)).toEqual(['wsl:git.0', 'wsl:git.1']);
    });

    it('resolves plain dependsOn in the same target first, qualified ones in the named target', async () => {
      const { project } = await prepare(ResourceOs.WINDOWS, [
        { type: 'git', target: 'windows' },
        { type: 'git' },
        { type: 'nvm', dependsOn: ['git'] },
        { type: 'vscode', target: 'windows', name: 'a', dependsOn: ['git'] },
        { type: 'vscode', target: 'windows', name: 'b', dependsOn: ['wsl:git'] },
        { type: 'vscode', name: 'c', dependsOn: ['windows:git'] },
      ]);

      expect(dependencyKeys(project, 'wsl:nvm')).toContain('wsl:git');
      expect(dependencyKeys(project, 'wsl:nvm')).not.toContain('windows:git');
      expect(dependencyKeys(project, 'windows:vscode.a')).toContain('windows:git');
      expect(dependencyKeys(project, 'windows:vscode.a')).not.toContain('wsl:git');
      expect(dependencyKeys(project, 'windows:vscode.b')).toContain('wsl:git');
      expect(dependencyKeys(project, 'wsl:vscode.c')).toContain('windows:git');
    });

    it('falls back to any target for a plain dependsOn, and fails for a qualified one that matches nothing', async () => {
      const { project } = await prepare(ResourceOs.WINDOWS, [
        { type: 'winget' },
        { type: 'nvm', dependsOn: ['winget'] },
      ]);
      expect(dependencyKeys(project, 'wsl:nvm')).toContain('windows:winget');

      await expect(prepare(ResourceOs.WINDOWS, [
        { type: 'git', target: 'windows' },
        { type: 'nvm', dependsOn: ['wsl:git'] },
      ])).rejects.toThrow('wsl:git');
    });

    it('adds required resources in the target of the resource that requires them, with its requires for that OS', async () => {
      const { added, project } = await prepare(ResourceOs.WINDOWS, [
        { type: 'nvm' },
        { type: 'git', target: 'windows' },
      ]);

      expect(added.map((r) => r.key).sort()).toEqual(['wsl:curl', 'windows:winget', 'windows:wsl'].sort());
      expect(project.resourceConfigs.find((r) => r.key === 'wsl:curl')!.requiredBy).toEqual(['nvm']);
      expect(project.resourceConfigs.find((r) => r.key === 'windows:winget')!.requiredBy).toEqual(['git']);
      // nvm in WSL needs curl (requiresByOs.linux), not homebrew
      expect(keys(project)).not.toContain('wsl:homebrew');
    });

    it('adds a wsl resource required by the resources going to WSL, and makes them wait for it', async () => {
      const { added, project } = await prepare(ResourceOs.WINDOWS, [
        { type: 'vscode', target: 'windows' },
        { type: 'nvm' },
        { type: 'git' },
      ]);

      const wsl = added.find((r) => r.type === 'wsl')!;
      expect(wsl.key).toBe('windows:wsl');
      expect(wsl.requiredBy).toEqual(['nvm', 'git']);
      expect(dependencyKeys(project, 'wsl:nvm')).toContain('windows:wsl');
      expect(dependencyKeys(project, 'wsl:curl')).toContain('windows:wsl');
      expect(dependencyKeys(project, 'windows:vscode')).not.toContain('windows:wsl');
      const order = project.evaluationOrder!;
      expect(order.indexOf('windows:wsl')).toBeLessThan(order.indexOf('wsl:nvm'));
      expect(order.indexOf('windows:wsl')).toBeLessThan(order.indexOf('wsl:git'));
    });

    it('uses a declared wsl resource instead of adding one', async () => {
      const { added, project } = await prepare(ResourceOs.WINDOWS, [{ type: 'wsl' }, { type: 'git' }]);
      expect(added.map((r) => r.type)).not.toContain('wsl');
      expect(dependencyKeys(project, 'wsl:git')).toContain('windows:wsl');
    });

    it("doesn't add a wsl resource while no plugin defines one", async () => {
      const defs = new Map(DEFS);
      defs.delete('wsl');
      const { added } = await prepare(ResourceOs.WINDOWS, [{ type: 'git' }], defs);
      expect(added.map((r) => r.type)).toEqual([]);
    });

    it('evaluates os filters per target: a WSL resource sees linux', async () => {
      const { project } = await prepare(ResourceOs.WINDOWS, [
        { type: 'git', os: ['linux'] as never },
        { type: 'git', target: 'windows', name: 'host', os: ['linux'] as never },
        { type: 'vscode', target: 'windows', os: ['windows'] as never },
      ]);

      expect(keys(project).filter((k) => !k.endsWith(':wsl'))).toEqual(['wsl:git', 'windows:vscode']);
    });

    it('checks OS support against the target: a Windows only resource sent to WSL fails validation', async () => {
      const { project } = await prepare(ResourceOs.WINDOWS, [{ type: 'winget', target: 'wsl' }]);
      await expect(project.validateOsAndDistro(DEFS)).rejects.toThrow(OperatingSystemNotSupportedError);

      const ok = await prepare(ResourceOs.WINDOWS, [{ type: 'nvm' }, { type: 'winget' }]);
      await expect(ok.project.validateOsAndDistro(DEFS)).resolves.toBeUndefined();
    });

    it('leaves out resources that don\'t run on their target, with a warning, and keeps those named on the command line', async () => {
      const { project } = await prepare(ResourceOs.WINDOWS, [{ type: 'winget', target: 'wsl' }, { type: 'nvm' }]);
      const warnings = await project.removeUnsupportedResources(DEFS);
      expect(keys(project)).not.toContain('wsl:winget');
      expect(keys(project)).toContain('wsl:nvm');
      expect(warnings).toEqual(['winget was skipped: winget doesn\'t run on Linux.']);
      await expect(project.validateOsAndDistro(DEFS)).resolves.toBeUndefined();

      const named = await prepare(ResourceOs.WINDOWS, [{ type: 'winget', target: 'wsl' }]);
      named.project.resourceConfigs.find((r) => r.type === 'winget')!.namedOnCommandLine = true;
      expect(await named.project.removeUnsupportedResources(DEFS)).toEqual([]);
      await expect(named.project.validateOsAndDistro(DEFS)).rejects.toThrow(OperatingSystemNotSupportedError);
    });

    it("skips distro checks for WSL resources until the distro's os-release is known", async () => {
      const { project } = await prepare(ResourceOs.WINDOWS, [
        { type: 'pyenv' },
        { type: 'git', distro: ['arch'] as never },
      ]);
      expect(keys(project)).toContain('wsl:git');
      await expect(project.validateOsAndDistro(DEFS)).resolves.toBeUndefined();
    });

    it('applies distro checks for WSL resources once the host knows the distro', async () => {
      Host.simulate(ResourceOs.WINDOWS, () => ({ id: 'arch', idLike: [] }));
      const project = new Project(null, [
        new ResourceConfig({ type: 'pyenv' }),
        new ResourceConfig({ type: 'git', distro: ['ubuntu'] as never }),
        new ResourceConfig({ type: 'nvm', distro: ['arch'] as never }),
      ], []);
      project.resolveTargets(DEFS);
      await project.removeResourcesUsingDistroFilter();

      expect(keys(project)).toEqual(['wsl:pyenv', 'wsl:nvm']);
      await expect(project.validateOsAndDistro(DEFS)).rejects.toThrow(LinuxDistroNotSupportedError);
    });

    it('keeps notices of WSL templates (os linux) and of the config', async () => {
      Host.simulate(ResourceOs.WINDOWS);
      const linuxNotice = new NoticeConfig({ type: 'notice', message: 'linux only', os: ['linux'] as never });
      const macNotice = new NoticeConfig({ type: 'notice', message: 'mac only', os: ['macOS'] as never });
      const project = new Project(null, [new ResourceConfig({ type: 'git' })], []);
      project.noticeConfigs = [linuxNotice, macNotice];
      project.resolveTargets(DEFS);
      project.removeResourcesUsingOsFilter();

      expect(project.noticeConfigs.map((n) => n.message)).toEqual(['linux only']);
    });
  });
});

describe('Target parsing', () => {
  it('keeps target out of what plugins receive', () => {
    const resource = new ResourceConfig({ type: 'git', target: 'windows', userName: 'me' } as never);
    expect(resource.declaredTarget).toBe('windows');
    expect(resource.parameters).toEqual({ userName: 'me' });
    expect(resource.core()).toEqual({ type: 'git' });
  });
});

describe('Project windows settings', () => {
  it('parses windows.distro on the project block and target on resources and templates', async () => {
    const { CodifyParser } = await import('../parser/index.js');
    const project = await CodifyParser.parseJson([
      { type: 'project', windows: { distro: 'Ubuntu-24.04' } },
      { type: 'git', target: 'wsl:Ubuntu-24.04' },
      { type: 'template', source: 'python', target: 'wsl' },
    ] as never);

    expect(project.projectConfig?.windows).toEqual({ distro: 'Ubuntu-24.04' });
    expect(project.resourceConfigs[0].declaredTarget).toBe('wsl:Ubuntu-24.04');
    expect(project.templateConfigs[0].target).toBe('wsl');
  });
});
