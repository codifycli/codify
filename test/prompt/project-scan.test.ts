import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { envFileKeys, isEnvFile, isExampleEnvFile } from '../../src/prompt/tools/env-files.js';
import { type ProjectScan, remoteUrl, scanProjectTool } from '../../src/prompt/tools/project-scan.js';

describe('env files', () => {
  it('recognizes env files and examples by name', () => {
    for (const name of ['.env', '.env.local', '/x/.dev.vars', 'production.env']) expect(isEnvFile(name), name).toBe(true);
    for (const name of ['env.ts', '.environment', 'package.json', 'id_rsa']) expect(isEnvFile(name), name).toBe(false);
    expect(isExampleEnvFile('.env.example')).toBe(true);
    expect(isExampleEnvFile('.env.local')).toBe(false);
  });

  it('gives names only, also with multi-line values', () => {
    expect(envFileKeys('# comment\nA=1\nexport B = two\nKEY="-----BEGIN\nNOT_A_KEY=secret\n-----END"\r\nC=\n')).toEqual(['A', 'B', 'KEY', 'C']);
  });
});

describe('remoteUrl', () => {
  it('prefers origin and drops credentials', () => {
    expect(remoteUrl('[remote "fork"]\n\turl = git@github.com:me/a.git\n[remote "origin"]\n\turl = https://me:token@github.com/acme/a.git\n')).toBe('https://github.com/acme/a.git');
    expect(remoteUrl('[remote "fork"]\n\turl = git@github.com:me/a.git\n')).toBe('git@github.com:me/a.git');
    expect(remoteUrl('[core]\n\tbare = false\n')).toBeUndefined();
  });
});

describe('scan_project', () => {
  let home: string;
  let project: string;

  beforeEach(async () => {
    home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'codify-scan-')));
    project = path.join(home, 'code', 'Ovr-Tone');
    await write('.git/HEAD', 'ref: refs/heads/main\n');
    await write('.git/config', '[remote "origin"]\n\turl = git@github.com:acme/ovrtone.git\n');
    await write('package.json', '{ "name": "ovrtone" }');
    await write('.env', 'API_KEY=do-not-send\n');
    await write('apps/web/.env.local', 'WEB_KEY=do-not-send\n');
    await write('.env.example', 'API_KEY=\n');
    await write('node_modules/x/package.json', '{}');
  });

  afterEach(() => fs.rm(home, { recursive: true, force: true }));

  async function write(file: string, contents: string) {
    const full = path.join(project, file);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, contents);
  }

  const scan = (name: string, cwd = home) => scanProjectTool({ project: name }, { cwd, home });

  it('finds a project by name and describes it without the env values', async () => {
    const result = await scan('ovrtone') as ProjectScan;
    expect(result).toMatchObject({
      directory: project,
      git: [{ branch: 'main', directory: '.', remote: 'git@github.com:acme/ovrtone.git' }],
      files: [{ path: 'package.json' }],
    });
    expect(result.envFiles).toEqual(expect.arrayContaining([
      { path: '.env', variables: ['API_KEY'] },
      { path: '.env.example', variables: ['API_KEY'], example: true },
      { path: 'apps/web/.env.local', variables: ['WEB_KEY'] },
    ]));
    expect(JSON.stringify(result)).not.toContain('do-not-send');
    expect(JSON.stringify(result)).not.toContain('node_modules');
  });

  it('takes the project the user is in, and asks when several match', async () => {
    await fs.mkdir(path.join(home, 'old', 'ovrtone'), { recursive: true });
    expect(await scan('ovrtone')).toMatchObject({ matches: expect.arrayContaining([project]) });
    expect(await scan('ovrtone', path.join(project, 'apps'))).toMatchObject({ directory: project });
    expect(await scan('.', project)).toMatchObject({ directory: project });
    expect(await scan('nothing-like-it')).toMatchObject({ error: expect.stringContaining('No folder named') });
  });
});
