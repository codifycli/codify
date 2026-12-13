import fs from 'node:fs/promises';
import { Server } from 'node:http';
import { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { Router, createHttpApp, listen } from '../../http-app.js';
import { suggestHandler } from './suggest-handler.js';

const plugins = vi.hoisted(() => ({
  initialize: vi.fn(async () => {}),
  suggest: vi.fn(async () => ['22.11.0']),
}));

vi.mock('../../../plugins/plugin-manager.js', () => ({
  PluginManager: class {
    initialize = plugins.initialize;
    suggest = plugins.suggest;
  },
}));

describe('POST /suggest', () => {
  let server: Server;
  let baseUrl: string;
  let root: string;

  beforeAll(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'codify-suggest-handler-'));
    await fs.mkdir(path.join(root, 'projects'));
    await fs.mkdir(path.join(root, 'private'));
    await fs.mkdir(path.join(root, '.ssh'));
    await fs.writeFile(path.join(root, 'profile.txt'), '');

    const router = new Router();
    router.use('/suggest', suggestHandler());
    server = createHttpApp(router, { corsOrigins: [] });
    await listen(server, 0);
    baseUrl = `http://localhost:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    await fs.rm(root, { force: true, recursive: true });
  });

  beforeEach(() => {
    plugins.initialize.mockClear();
    plugins.suggest.mockClear();
  });

  const post = async (body: unknown) => {
    const response = await fetch(`${baseUrl}/suggest`, {
      body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json' },
      method: 'POST',
    });
    return { body: await response.json(), status: response.status };
  };

  it('lists the folders that complete a path without starting plugins', async () => {
    expect(await post({ path: `${root}/pr` })).toEqual({ status: 200, body: { suggestions: [`${root}/private/`, `${root}/projects/`] } });
    expect(await post({ path: `${root}/`, files: true })).toEqual({
      status: 200,
      body: { suggestions: [`${root}/private/`, `${root}/projects/`, `${root}/profile.txt`] },
    });
    expect(await post({ path: `${root}/.`, files: false })).toEqual({ status: 200, body: { suggestions: [`${root}/.ssh/`] } });
    expect(await post({ path: `${root}/missing/` })).toEqual({ status: 200, body: { suggestions: [] } });
    expect(plugins.initialize).not.toHaveBeenCalled();
  });

  it('rejects a path or files of the wrong type', async () => {
    expect((await post({ path: 3 })).status).toBe(400);
    expect((await post({ path: '~/', files: 'yes' })).status).toBe(400);
  });

  it('asks the plugins for the parameters of a resource', async () => {
    expect(await post({ type: 'nvm', parameter: 'global', query: '22', parameters: { nodeVersions: ['22'] } }))
      .toEqual({ status: 200, body: { suggestions: ['22.11.0'] } });
    expect(plugins.suggest).toHaveBeenCalledWith('nvm', 'global', '22', { nodeVersions: ['22'] });
    expect((await post({ query: 'x' })).status).toBe(400);
  });
});
