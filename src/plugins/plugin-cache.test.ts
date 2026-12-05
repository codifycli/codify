import { mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { PluginCache } from './plugin-cache.js';

describe('PluginCache.prune', () => {
  let cacheDir: string;
  const old = new Date(Date.now() - (30 * 24 * 60 * 60 * 1000));

  const add = (name: string, version: string, mtime = old) => {
    mkdirSync(path.join(cacheDir, name, version), { recursive: true });
    writeFileSync(path.join(cacheDir, name, version, 'index.js'), '');
    utimesSync(path.join(cacheDir, name, version), mtime, mtime);
  };

  const versions = (name: string) => readdirSync(path.join(cacheDir, name)).sort();

  beforeEach(() => {
    cacheDir = mkdtempSync(path.join(os.tmpdir(), 'codify-plugins-'));
  });

  afterEach(() => {
    rmSync(cacheDir, { force: true, recursive: true });
  });

  it('keeps the 2 newest versions of each plugin', async () => {
    for (const v of ['1.9.0', '1.10.0', '1.2.0', '1.11.0']) add('default', v);
    add('other', '0.1.0');

    expect((await PluginCache.prune({ cacheDir })).sort()).toEqual(['default@1.2.0', 'default@1.9.0']);
    expect(versions('default')).toEqual(['1.10.0', '1.11.0']);
    expect(versions('other')).toEqual(['0.1.0']);
  });

  it('keeps versions used in the last 7 days, versions asked to keep and non-version entries', async () => {
    for (const v of ['1.0.0', '1.1.0', '1.2.0', '1.3.0', '1.4.0']) add('default', v);
    add('default', 'notes');
    await PluginCache.markUsed('default', '1.1.0', cacheDir);

    await PluginCache.prune({ cacheDir, keep: { default: ['1.0.0'] } });
    expect(versions('default')).toEqual(['1.0.0', '1.1.0', '1.3.0', '1.4.0', 'notes']);
  });

  it('does nothing without a cache', async () => {
    expect(await PluginCache.prune({ cacheDir: path.join(cacheDir, 'missing') })).toEqual([]);
  });
});
