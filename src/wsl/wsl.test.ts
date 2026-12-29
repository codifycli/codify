import { OS, ResourceDefinition, ResourceOperation, ResourceOs } from '@codifycli/schemas';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ResourcePlan } from '../entities/plan.js';
import { Project } from '../entities/project.js';
import { ResourceConfig } from '../entities/resource-config.js';
import type { IPlugin } from '../plugins/plugin.js';
import { PluginManager, ResourceDefinitionMap } from '../plugins/plugin-manager.js';
import { Host } from '../targets/host.js';
import { markNewDistro, targetLabel } from '../targets/target.js';
import { StubReporter } from '../ui/reporters/stub-reporter.js';
import { installKind, needsUpdate, parseDistroInfo, distroUncPath } from './codify-in-distro.js';
import { DistroNotUsableError, selectDistro } from './distro-selection.js';
import { OptimisticPlugin } from './optimistic-plugins.js';
import { decodeWslOutput, type DistroProbe, parseProbe, parseWslList, type WslDistroEntry, WslExe } from './wsl-exe.js';
import { VERSION } from '../config.js';
import { Settings } from '../settings/settings.js';
import { WslSession } from './wsl-session.js';
import { ensureCodifyInDistro, windowsPathToWsl } from './wsl-target-plugins.js';

const UBUNTU: DistroProbe = { hasBash: true, osRelease: { id: 'ubuntu', idLike: ['debian'] } };
const DOCKER: DistroProbe = { hasBash: false, osRelease: { id: 'docker-desktop', idLike: [] } };
const ALPINE: DistroProbe = { hasBash: true, osRelease: { id: 'alpine', idLike: [] }, prettyName: 'Alpine Linux v3.20' };

function entry(name: string, extra: Partial<WslDistroEntry> = {}): WslDistroEntry {
  return { isDefault: false, name, state: 'Stopped', version: 2, ...extra };
}

describe('wsl.exe output', () => {
  it('decodes UTF-16LE and UTF-8', () => {
    expect(decodeWslOutput(Buffer.from('\uFEFFUbuntu', 'utf16le'))).toBe('Ubuntu');
    expect(decodeWslOutput(Buffer.from('  NAME  STATE', 'utf16le'))).toBe('  NAME  STATE');
    expect(decodeWslOutput(Buffer.from('Ubuntu ü', 'utf8'))).toBe('Ubuntu ü');
  });

  it('parses the distro list, whatever the language of its header', () => {
    const text = [
      '  NOM                   ÉTAT            VERSION',
      '* Ubuntu-24.04           Running         2',
      '  docker-desktop         Stopped         2',
      '  Legacy                 Stopped         1',
      '',
    ].join('\r\n');
    expect(parseWslList(text)).toEqual([
      { isDefault: true, name: 'Ubuntu-24.04', state: 'Running', version: 2 },
      { isDefault: false, name: 'docker-desktop', state: 'Stopped', version: 2 },
      { isDefault: false, name: 'Legacy', state: 'Stopped', version: 1 },
    ]);
  });

  it('reads the os-release and bash from the probe', () => {
    expect(parseProbe('NAME="Ubuntu"\nID=ubuntu\nID_LIKE=debian\nPRETTY_NAME="Ubuntu 24.04 LTS"\n__CODIFY_BASH__\n/usr/bin/bash\n'))
      .toEqual({ hasBash: true, osRelease: { id: 'ubuntu', idLike: ['debian'] }, prettyName: 'Ubuntu 24.04 LTS' });
    expect(parseProbe('ID=docker-desktop\n__CODIFY_BASH__\n').hasBash).toBe(false);
  });
});

describe('Choosing the distro', () => {
  const probes: Record<string, DistroProbe> = { Alpine: ALPINE, Debian: { hasBash: true, osRelease: { id: 'debian', idLike: [] } }, Ubuntu: UBUNTU, 'docker-desktop': DOCKER };
  const probe = async (name: string) => probes[name];

  it('uses the default distro when it is a full Linux distribution', async () => {
    const selection = await selectDistro({ distros: [entry('Debian'), entry('Ubuntu', { isDefault: true })], probe });
    expect(selection).toEqual({ distro: 'Ubuntu', exists: true, osRelease: UBUNTU.osRelease, reason: undefined });
  });

  it('skips docker-desktop and distributions of other families, and says why', async () => {
    const selection = await selectDistro({ distros: [entry('docker-desktop', { isDefault: true }), entry('Alpine'), entry('Debian')], probe });
    expect(selection.distro).toBe('Debian');
    expect(selection.reason).toContain('docker-desktop (the default): it has no bash');
    expect(selection.reason).toContain('Alpine Linux v3.20 isn\'t Debian, Red Hat or Arch based');
  });

  it('refuses WSL 1 distros', async () => {
    await expect(selectDistro({ configured: 'Ubuntu', distros: [entry('Ubuntu', { version: 1 })], probe }))
      .rejects.toThrow(/WSL 1/);
  });

  it('installs Ubuntu when nothing can be used', async () => {
    expect(await selectDistro({ distros: [], probe })).toEqual({ distro: 'Ubuntu', exists: false, reason: undefined });
    const selection = await selectDistro({ distros: [entry('docker-desktop', { isDefault: true })], probe });
    expect(selection).toMatchObject({ distro: 'Ubuntu', exists: false });
    expect(selection.reason).toContain('Ubuntu will be installed');
  });

  it("can't install Ubuntu over an Ubuntu that can't be used", async () => {
    await expect(selectDistro({ distros: [entry('Ubuntu', { isDefault: true, version: 1 })], probe })).rejects.toBeInstanceOf(DistroNotUsableError);
  });

  it('uses the configured distro, created by the wsl resource when missing', async () => {
    expect(await selectDistro({ configured: 'debian', distros: [entry('Ubuntu', { isDefault: true }), entry('Debian')], probe }))
      .toMatchObject({ distro: 'Debian', exists: true });
    expect(await selectDistro({ configured: 'Ubuntu-24.04', distros: [entry('Ubuntu', { isDefault: true })], probe }))
      .toEqual({ distro: 'Ubuntu-24.04', exists: false });
  });
});

describe('Codify in the distro', () => {
  it('reads what the distro has', () => {
    const output = 'Welcome!\n__CODIFY_INFO__\nhome=/home/kevin\narch=aarch64\npath=/home/kevin/.local/bin/codify\nversion=codify/2.3.0 linux-arm64 node-v22.12.0\n';
    expect(parseDistroInfo(output)).toEqual({ arch: 'arm64', home: '/home/kevin', kind: 'tarball', path: '/home/kevin/.local/bin/codify', version: '2.3.0' });
    expect(parseDistroInfo('__CODIFY_INFO__\nhome=/root\narch=x86_64\n')).toEqual({ arch: 'x64', home: '/root', kind: undefined, path: undefined, version: undefined });
    expect(parseDistroInfo('nothing')).toBeUndefined();
  });

  it('knows which installs update themselves', () => {
    expect(installKind('/usr/bin/codify')).toBe('apt');
    expect(installKind('/home/linuxbrew/.linuxbrew/bin/codify')).toBe('brew');
    expect(installKind('/usr/local/bin/codify')).toBe('tarball');
  });

  it('updates installs older than the host', () => {
    expect(needsUpdate('2.2.0', '2.3.0')).toBe(true);
    expect(needsUpdate('2.3.0', '2.3.0')).toBe(false);
    expect(needsUpdate('2.4.0', '2.3.0')).toBe(false);
    expect(needsUpdate(undefined, '2.3.0')).toBe(true);
  });

  it('reaches the distro through its share', () => {
    expect(distroUncPath('Ubuntu', '/home/kevin/a.tar.gz')).toBe(String.raw`\\wsl.localhost\Ubuntu\home\kevin\a.tar.gz`);
    expect(windowsPathToWsl(String.raw`C:\Users\kevin\plugin\index.js`)).toBe('/mnt/c/Users/kevin/plugin/index.js');
  });
});

describe('Optimistic plan', () => {
  const host = {
    async getResourceInfo(type: string) {
      return {
        allowMultiple: false, plugin: 'default', refreshInput: { requiredParameters: null }, type,
        schema: { $schema: 'http://json-schema.org/draft-07/schema#', additionalProperties: false, properties: { nodeVersions: { items: { type: 'string' }, type: 'array' } }, type: 'object' },
      };
    },
  } as unknown as IPlugin;

  it('plans every resource as a create', async () => {
    const plugin = new OptimisticPlugin('Ubuntu', host);
    const plan = await plugin.plan({ core: { type: 'nvm' }, desired: { global: null, nodeVersions: ['lts'] }, isStateful: false });
    expect(plan.operation).toBe(ResourceOperation.CREATE);
    expect(plan.parameters).toEqual([{ name: 'nodeVersions', newValue: ['lts'], operation: 'add', previousValue: null }]);
    await expect(plugin.apply(plan)).rejects.toThrow(/before the WSL distro Ubuntu exists/);
  });

  it('has nothing to destroy in a distro that does not exist', async () => {
    const plugin = new OptimisticPlugin('Ubuntu', host);
    const plan = await plugin.plan({ core: { type: 'nvm' }, isStateful: true, state: { nodeVersions: ['lts'] } });
    expect(plan.operation).toBe(ResourceOperation.NOOP);
    expect(plan.parameters).toEqual([]);
  });

  it('checks parameters against the schema of the host plugin', async () => {
    const plugin = new OptimisticPlugin('Ubuntu', host);
    const { resourceValidations } = await plugin.validate([
      new ResourceConfig({ type: 'nvm', nodeVersions: ['lts'] }),
      new ResourceConfig({ type: 'nvm', name: 'bad', nodeVersion: 'lts' }),
    ]);
    expect(resourceValidations.map((v) => v.isValid)).toEqual([true, false]);
  });
});

describe('WslSession', () => {
  afterEach(() => {
    Host.use(null);
    markNewDistro('Ubuntu', false);
  });

  const DEFS: ResourceDefinitionMap = new Map([
    ['wsl', { dependencies: [], operatingSystems: [OS.Windows], type: 'wsl' } as ResourceDefinition],
    ['git', { dependencies: [], operatingSystems: [OS.Linux, OS.Windows], type: 'git' } as ResourceDefinition],
    ['nvm', { dependencies: [], operatingSystems: [OS.Linux], linuxDistros: ['debian-based'], type: 'nvm' } as ResourceDefinition],
  ] as never);

  function windowsProject(configs: Array<ConstructorParameters<typeof ResourceConfig>[0]>): Project {
    Host.simulate(ResourceOs.WINDOWS);
    const project = new Project(null, configs.map((c) => new ResourceConfig(c)), []);
    project.resolveTargets(DEFS);
    return project;
  }

  function localPlugin(): IPlugin & { planned: string[] } {
    const planned: string[] = [];
    return {
      async getResourceInfo(type: string) {
        return { allowMultiple: false, plugin: 'default', refreshInput: { requiredParameters: null }, type };
      },
      kill: vi.fn(),
      async plan(request: { core: { type: string } }) {
        planned.push(request.core.type);
        return new ResourcePlan({ isStateful: false, operation: ResourceOperation.CREATE, parameters: [], planId: 'x', resourceType: request.core.type });
      },
      async apply() {},
      planned,
    } as unknown as IPlugin & { planned: string[] };
  }

  function manager(local: IPlugin): PluginManager {
    const pluginManager = new PluginManager();
    const internals = pluginManager as unknown as { plugins: Map<string, IPlugin>; resourceToPluginMapping: Map<string, string> };
    internals.plugins.set('default', local);
    for (const type of DEFS.keys()) internals.resourceToPluginMapping.set(type, 'default');
    return pluginManager;
  }

  it('sends WSL resources to the default distro through its relay', async () => {
    const project = windowsProject([{ type: 'nvm' }]);
    const connector = vi.fn();
    const pluginManager = manager(localPlugin());

    await WslSession.prepare(project, pluginManager, new StubReporter(), {
      connector,
      listDistros: async () => [entry('Ubuntu', { isDefault: true })],
      probeDistro: async () => UBUNTU,
    });

    expect(project.resourceConfigs[0].key).toBe('wsl:Ubuntu:nvm');
    expect(project.addRequiredResources(DEFS)).toEqual([]);
    await expect(Host.osReleaseOf('wsl:Ubuntu')).resolves.toEqual(UBUNTU.osRelease);
    expect(targetLabel('wsl:Ubuntu')).toBe('Ubuntu (WSL)');
    pluginManager.dispose();
  });

  it('plans a distro that doesn\'t exist as creates, then plans it for real once the wsl resource created it', async () => {
    const project = windowsProject([{ type: 'nvm' }, { type: 'git', target: 'wsl' }]);
    const local = localPlugin();
    const relayed = localPlugin();
    let created = false;
    // Applying the wsl resource creates the distro
    local.apply = async () => {
      created = true;
    };
    const pluginManager = manager(local);
    const connector = vi.fn(async () => ({}) as never);

    await WslSession.prepare(project, pluginManager, new StubReporter(), {
      connector,
      listDistros: async () => (created ? [entry('Ubuntu', { isDefault: true })] : []),
      probeDistro: async () => UBUNTU,
    });
    // The relay's plugins, once the distro exists
    (pluginManager as unknown as { targetPluginsFactory: unknown }).targetPluginsFactory = ((original) => (target: never, context: never) => {
      const plugins = (original as (t: never, c: never) => { get(name: string): Promise<IPlugin> })(target, context);
      return created ? { dispose: vi.fn(), get: async () => relayed } : plugins;
    })((pluginManager as unknown as { targetPluginsFactory: unknown }).targetPluginsFactory);

    const added = project.addRequiredResources(DEFS);
    expect(added.map((r) => [r.key, r.parameters.distribution])).toEqual([['windows:wsl', 'Ubuntu']]);
    expect(targetLabel('wsl:Ubuntu')).toBe('Ubuntu (new)');
    project.resolveDependenciesAndCalculateEvalOrder(DEFS);

    const plan = await pluginManager.plan(project);
    expect(plan.resources.map((r) => [r.key, r.operation])).toEqual([
      ['windows:wsl', 'create'], ['wsl:Ubuntu:nvm', 'create'], ['wsl:Ubuntu:git', 'create'],
    ]);
    expect(relayed.planned).toEqual([]);

    const result = await pluginManager.apply(project, plan, {});
    expect(result.errors).toEqual([]);
    expect(relayed.planned).toEqual(['nvm', 'git']);
    expect(targetLabel('wsl:Ubuntu')).toBe('Ubuntu (WSL)');
    pluginManager.dispose();
  });
});

describe('ensureCodifyInDistro', () => {
  afterEach(() => {
    WslExe.use(undefined);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  /** A distro with an old codify. `published`: the version each channel has. Returns the updates that ran. */
  function distroWith(codifyPath: string, published: Record<string, string>) {
    let version = '1.0.0';
    const updates: string[] = [];
    vi.spyOn(Settings, 'isSaved').mockReturnValue(true);
    vi.spyOn(Settings, 'get').mockReturnValue('beta');
    WslExe.use(async (args) => {
      const command = args.at(-1)!;
      const update = /" update ?(\w*)$/.exec(command);
      if (update || command.includes('apt-get')) {
        updates.push(command);
        version = published[update?.[1] || 'stable'];
      }

      return { code: 0, stderr: '', stdout: `__CODIFY_INFO__\nhome=/home/me\narch=x86_64\npath=${codifyPath}\nversion=codify/${version} linux-x64\n` };
    });
    return updates;
  }

  it('updates on the distro\'s own channel when that is new enough', async () => {
    const updates = distroWith('/usr/local/bin/codify', { stable: VERSION });
    await expect(ensureCodifyInDistro('Ubuntu', async () => true)).resolves.toMatchObject({ version: VERSION });
    expect(updates).toEqual(['"/usr/local/bin/codify" update']);
  });

  it('switches to the host\'s channel when the distro\'s is still older', async () => {
    const updates = distroWith('/usr/local/bin/codify', { beta: VERSION, stable: '1.1.0' });
    await expect(ensureCodifyInDistro('Ubuntu', async () => true)).resolves.toMatchObject({ version: VERSION });
    expect(updates).toEqual(['"/usr/local/bin/codify" update', '"/usr/local/bin/codify" update beta']);
  });

  it('installs from the host\'s channel when apt only has an older version', async () => {
    distroWith('/usr/bin/codify', { stable: '1.1.0' });
    const fetchMock = vi.fn(async (_url: string) => new Response('', { status: 404 }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(ensureCodifyInDistro('Ubuntu', async () => true)).rejects.toThrow('on the beta channel');
    expect(fetchMock.mock.calls[0][0]).toContain('/channels/beta/codify-linux-x64');
  });
});
