import { describe, it, expect, vi, afterEach } from 'vitest';
import * as fs from 'node:fs';
import os from 'node:os';

import { MockOs } from '../mocks/system';
import { PluginInitOrchestrator } from '../../../src/common/initialize-plugins';
import path from 'node:path';
import { MockReporter } from '../mocks/reporter';
import { MockResource, MockResourceConfig } from '../mocks/resource';
import { MockPlugin } from '../mocks/plugin';
import { ShellUtils } from '../../../src/utils/shell';
import { ShellValidationError } from '../../../src/common/errors';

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

vi.mock('../mocks/get-mock-resources.js', async () => {
  return {
    getMockResources: () => ([
      new class extends MockResource {
        getSettings(){
          return { id: 'customType1' }
        }
      },
      new class extends MockResource {
        getSettings(){
          return { id: 'customType2' }
        }
      }
    ])
  }
})

vi.mock('node:fs/promises', async () => {
  const { fs } = await import('memfs');
  return fs.promises;
})

vi.mock('fs', async () => {
  const { fs } = await import('memfs');
  return fs;
})

vi.mock('../../../src/plugins/plugin.js', async () => {
  const { MockPlugin } = await import('../mocks/plugin.js');
  return { Plugin: MockPlugin };
})

vi.mock('../../../src/api/backend/index.js', async () => {
  const { fs } = await import('memfs');
  const path = await import('node:path');
  return {
    ApiClient: {
      searchPlugins: vi.fn(async () => ({
        default: { name: 'default', version: '1.0.0', downloadLink: 'https://fake/plugin.js' }
      })),
      downloadPlugin: vi.fn(async (filePath: string) => {
        const dir = path.default.dirname(filePath);
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(filePath, 'export default {}');
      }),
    }
  }
})

// Windows: plugin-core's shell (BackgroundPty: an interactive Unix shell and FIFOs) doesn't run on the Windows host;
// plugins run inside WSL there
describe.skipIf(process.platform === 'win32')('Parser integration tests', () => {
  describe('shell startup output', () => {
    const setup = () => {
      const folder = path.resolve(os.homedir(), 'startup-output');
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(path.resolve(folder, 'codify.json'), '[{ "type": "customType1" }]');
      vi.spyOn(process, 'cwd').mockReturnValue(folder);
      vi.mocked(ShellUtils.checkShell).mockResolvedValueOnce({ startupOutput: 'Welcome back!' });
    };

    afterEach(() => {
      MockPlugin.ignoresShellStartupOutput = false;
    });

    it('fails when a plugin would get what the shell prints on startup in its output', async () => {
      setup();
      await expect(PluginInitOrchestrator.run({}, new MockReporter({}))).rejects.toBeInstanceOf(ShellValidationError);
    });

    it('lets it pass when every plugin drops it (plugin-core >= 3.1)', async () => {
      setup();
      MockPlugin.ignoresShellStartupOutput = true;
      const { project } = await PluginInitOrchestrator.run({}, new MockReporter({}));
      expect(project.resourceConfigs.map((r) => r.type)).toEqual(['customType1']);
    });
  });

  it('Finds the correct files to initialize and initializes all files within a folder', async () => {
    const file1Contents =
      `[
  { "type": "customType1" }
]`

    const file2Contents =
      `[
  { "type": "customType2" }
]`
    const folder = path.resolve(os.homedir(), 'Downloads', 'untitled folder')
    fs.mkdirSync(folder, { recursive: true });

    fs.writeFileSync(path.resolve(folder, 'home.codify.json'), file1Contents);
    fs.writeFileSync(path.resolve(folder, 'home-2.codify.json'), file2Contents);

    const reporter = new MockReporter({
      promptOptions: (message, options) => options.indexOf('home-2.codify.json'),
    });

    const cwdSpy = vi.spyOn(process, 'cwd');
    cwdSpy.mockReturnValue(folder);

    const { project, pluginManager, resourceDefinitions } = await PluginInitOrchestrator.run({}, reporter);

    console.log(project);
    expect(project).toMatchObject({
      codifyFiles: expect.arrayContaining([
        path.resolve(folder, 'home-2.codify.json'),
      ]),
      resourceConfigs: expect.arrayContaining([
        expect.objectContaining({
          type: 'customType2',
        })
      ])
    })
  })

  // Write test for remote files here?

  afterEach(() => {
    vi.resetAllMocks();
    MockOs.reset();
  })
})
