import { Config } from '@oclif/core';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { Server, createServer } from 'node:http';
import { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { isLockedError, Updater } from './updater.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/**
 * End to end: a fake S3 bucket with real tarballs, the same layout as the codify release bucket. Unix only: the fake
 * releases are shell scripts. The Windows layout (launcher + `current` file) is tested here too, with config.platform
 * set to win32.
 */
describe.skipIf(process.platform === 'win32')('Updater', () => {
  let tmp: string;
  let server: Server;
  let host: string;
  const files = new Map<string, Buffer>();
  const requests: string[] = [];
  let config: Config;
  let clientRoot: string;
  const env = { ...process.env };

  /** Builds the tarball of a fake codify release whose bin prints its version */
  function release(version: string, sha: string, { badSha = false, waitForFile = '' } = {}) {
    const dir = path.join(tmp, 'build', `${version}-${sha}`);
    mkdirSync(path.join(dir, 'codify', 'bin'), { recursive: true });
    const wait = waitForFile ? `while [ ! -f "${waitForFile}" ]; do sleep 0.05; done\n` : '';
    writeFileSync(path.join(dir, 'codify', 'bin', 'codify'), `#!/bin/sh\n${wait}echo "codify ${version}"\n`, { mode: 0o755 });
    writeFileSync(path.join(dir, 'codify', 'bin', 'codify.exe'), `launcher of ${version}`);
    writeFileSync(path.join(dir, 'codify', 'package.json'), JSON.stringify({ name: 'codify', oclif: { bin: 'codify' }, version }));
    const tarball = execFileSync('tar', ['-czf', '-', '-C', dir, 'codify']);

    const target = `${config.platform}-${config.arch}`;
    const key = `versions/${version}/${sha}/codify-v${version}-${sha}-${target}.tar.gz`;
    files.set(`/${key}`, tarball);

    const manifest = JSON.stringify({
      gz: `${host}/${key}`,
      sha,
      sha256gz: badSha ? '0'.repeat(64) : createHash('sha256').update(tarball).digest('hex'),
      version,
    });
    files.set(`/versions/${version}/${sha}/codify-v${version}-${sha}-${target}-buildmanifest`, Buffer.from(manifest));
    return { key, manifest };
  }

  beforeAll(async () => {
    tmp = mkdtempSync(path.join(os.tmpdir(), 'codify-update-'));
    server = createServer((req, res) => {
      requests.push(req.url!);
      const file = files.get(req.url!);
      res.statusCode = file ? 200 : 403; // S3 answers 403 for missing keys
      res.end(file ?? '');
    });
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', resolve);
    });
    host = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(() => {
    server.close();
    rmSync(tmp, { force: true, recursive: true });
    process.env = env;
  });

  beforeEach(async () => {
    rmSync(path.join(tmp, 'home'), { force: true, recursive: true });
    files.clear();
    requests.length = 0;
    process.env.CODIFY_BINPATH = '/usr/local/bin/codify';
    process.env.CODIFY_DATA_DIR = path.join(tmp, 'home', 'data');
    process.env.CODIFY_CACHE_DIR = path.join(tmp, 'home', 'cache');
    // The plugin cache is cleaned up as well
    process.env.HOME = path.join(tmp, 'home', 'user');

    config = await Config.load(REPO_ROOT);
    config.updateConfig.s3 = { ...config.updateConfig.s3, host };
    clientRoot = path.join(config.dataDir, 'client');
  });

  const runBin = () => execFileSync(path.join(clientRoot, 'bin', 'codify')).toString().trim();

  it('leaves installs managed by a package manager (CODIFY_UPDATE_INSTRUCTIONS) alone', async () => {
    const { manifest } = release('9.0.0', 'abc1234');
    files.set(`/channels/stable/codify-${config.platform}-${config.arch}-buildmanifest`, Buffer.from(manifest));
    process.env.CODIFY_UPDATE_INSTRUCTIONS = 'Run brew upgrade codify';
    try {
      await new Updater(config).runUpdate({});
    } finally {
      delete process.env.CODIFY_UPDATE_INSTRUCTIONS;
    }

    expect(requests).toEqual([]);
    expect(existsSync(path.join(clientRoot, 'current'))).toBe(false);
  });

  it('installs the latest version of the channel', async () => {
    const { manifest } = release('9.0.0', 'abc1234');
    files.set(`/channels/stable/codify-${config.platform}-${config.arch}-buildmanifest`, Buffer.from(manifest));

    await new Updater(config).runUpdate({});

    expect(readlinkSync(path.join(clientRoot, 'current'))).toBe('./9.0.0-abc1234');
    expect(readFileSync(path.join(clientRoot, 'bin', 'codify'), 'utf8')).toContain('"$DIR/../9.0.0-abc1234/bin/codify"');
    expect(runBin()).toBe('codify 9.0.0');
    expect(readFileSync(path.join(config.dataDir, 'channel'), 'utf8')).toBe('stable');
    expect(readdirSync(clientRoot).filter((f) => f.includes('partial'))).toEqual([]);

    // Already up to date: nothing is downloaded again
    requests.length = 0;
    await new Updater(config).runUpdate({});
    expect(requests.filter((r) => r.endsWith('.tar.gz'))).toEqual([]);
  });

  it('does not break the running bin script when the update rewrites it', async () => {
    // `codify update` runs from the bin script, and bash reads a script as it runs it: rewriting it in place (with a
    // longer version) made bash fail with "unexpected EOF while looking for matching `\"'" once the update exited
    const waitForFile = path.join(tmp, 'update-done');
    rmSync(waitForFile, { force: true });
    const { manifest } = release('9.0.0', 'abc1234', { waitForFile });
    files.set(`/channels/stable/codify-${config.platform}-${config.arch}-buildmanifest`, Buffer.from(manifest));
    await new Updater(config).runUpdate({});

    // A bin script written by an older CLI (no exec)
    const bin = path.join(clientRoot, 'bin', 'codify');
    writeFileSync(bin, readFileSync(bin, 'utf8').replace(' exec ', ' '), { mode: 0o755 });

    const running = spawn(bin, [], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    running.stderr.on('data', (data) => {
      stderr += data;
    });
    const exited = new Promise<null | number>((resolve) => {
      running.on('exit', resolve);
    });

    const beta = release('10.0.0-beta.12', 'def5678');
    files.set(`/channels/beta/codify-${config.platform}-${config.arch}-buildmanifest`, Buffer.from(beta.manifest));
    await new Updater(config).runUpdate({ channel: 'beta' });
    writeFileSync(waitForFile, '');

    expect(await exited).toBe(0);
    expect(stderr).toBe('');
    expect(readFileSync(bin, 'utf8')).toContain('exec "$DIR/../10.0.0-beta.12-def5678/bin/codify"');
  });

  it('stores the latest version of the channel for the update notice', async () => {
    const { manifest } = release('9.0.0', 'abc1234');
    files.set(`/channels/stable/codify-${config.platform}-${config.arch}-buildmanifest`, Buffer.from(manifest));
    mkdirSync(config.cacheDir, { recursive: true });
    writeFileSync(path.join(config.cacheDir, 'version-check.json'), JSON.stringify({ checkedAt: 5, notifiedAt: 6 }));

    await new Updater(config).checkLatestVersion();

    expect(JSON.parse(readFileSync(path.join(config.cacheDir, 'version-check.json'), 'utf8')))
      .toEqual({ channel: 'stable', checkedAt: 5, latest: '9.0.0', notifiedAt: 6 });
    expect(requests.filter((r) => r.endsWith('.tar.gz'))).toEqual([]);
  });

  it('installs a specific version from the version index', async () => {
    const { key } = release('8.1.0', 'def5678');
    files.set(`/versions/codify-${config.platform}-${config.arch}-tar-gz.json`, Buffer.from(JSON.stringify({ '8.1.0': `${host}/${key}` })));

    await new Updater(config).runUpdate({ version: '8.1.0' });
    expect(runBin()).toBe('codify 8.1.0');

    await expect(new Updater(config).runUpdate({ version: '7.0.0' })).rejects.toThrow('7.0.0 not found in index');
  });

  it('rejects a tarball whose sha256 does not match and leaves nothing behind', async () => {
    const { manifest } = release('9.1.0', 'bad0000', { badSha: true });
    files.set(`/channels/beta/codify-${config.platform}-${config.arch}-buildmanifest`, Buffer.from(manifest));

    await expect(new Updater(config).runUpdate({ channel: 'beta' })).rejects.toThrow('SHA mismatch');
    expect(readdirSync(clientRoot)).toEqual([]);
  });

  it('reports invalid channels', async () => {
    await expect(new Updater(config).runUpdate({ channel: 'nope' })).rejects.toThrow('HTTP 403: Invalid channel nope');
  });

  it('removes the other versions after an update, keeping the previous one', async () => {
    const target = `${config.platform}-${config.arch}`;
    const channel = `/channels/stable/codify-${target}-buildmanifest`;
    files.set(channel, Buffer.from(release('9.1.0', 'aaa1111').manifest));
    await new Updater(config).runUpdate({});

    const hourAgo = new Date(Date.now() - (2 * 60 * 60 * 1000));
    mkdirSync(path.join(clientRoot, '1.0.0-0000000', 'bin'), { recursive: true });
    mkdirSync(path.join(clientRoot, '8.0.0-beta.1-bbb2222'), { recursive: true });
    mkdirSync(path.join(clientRoot, '9.3.0-ccc3333.partial.12345'), { recursive: true });
    mkdirSync(path.join(clientRoot, '9.4.0-ddd4444.partial.67890'), { recursive: true });
    utimesSync(path.join(clientRoot, '9.3.0-ccc3333.partial.12345'), hourAgo, hourAgo);
    writeFileSync(path.join(clientRoot, 'notes.txt'), 'not a version');

    files.set(channel, Buffer.from(release('9.2.0', 'fed4321').manifest));
    await new Updater(config).runUpdate({});

    expect(readdirSync(clientRoot).sort()).toEqual([
      // The partial download of another update in progress is left alone
      '9.1.0-aaa1111', '9.2.0-fed4321', '9.4.0-ddd4444.partial.67890', 'bin', 'current', 'notes.txt',
    ]);
    expect(runBin()).toBe('codify 9.2.0');
  });

  it('removes old plugin versions after an update', async () => {
    const plugins = path.join(tmp, 'home', 'user', '.codify', 'plugins', 'default');
    const old = new Date(Date.now() - (30 * 24 * 60 * 60 * 1000));
    for (const version of ['1.0.0', '1.1.0', '1.2.0', '1.3.0-beta.1']) {
      mkdirSync(path.join(plugins, version), { recursive: true });
      utimesSync(path.join(plugins, version), old, old);
    }

    const { manifest } = release('9.2.0', 'fed4321');
    files.set(`/channels/stable/codify-${config.platform}-${config.arch}-buildmanifest`, Buffer.from(manifest));
    await new Updater(config).runUpdate({});

    // The 2 newest and the latest release
    expect(readdirSync(plugins).sort()).toEqual(['1.2.0', '1.3.0-beta.1']);
  });
  it('removes the versions earlier updates left behind, keeping the current one and the one before', async () => {
    const dirs = ['2.0.0-17ec39d', '2.1.0-beta.2-f1b7979', '2.1.0-beta.3-7c9d900', '2.1.0-beta.4-219e8d2', '2.1.0-beta.5-85e40ab'];
    for (const dir of dirs) mkdirSync(path.join(clientRoot, dir, 'bin'), { recursive: true });
    mkdirSync(path.join(clientRoot, 'bin'), { recursive: true });
    writeFileSync(path.join(clientRoot, 'bin', 'codify'), 'exec "$DIR/../2.1.0-beta.5-85e40ab/bin/codify" "$@"\n');

    await new Updater(config).pruneLeftovers();

    expect(readdirSync(clientRoot).sort()).toEqual(['2.1.0-beta.4-219e8d2', '2.1.0-beta.5-85e40ab', 'bin']);
  });

  it('Windows: replaces the current file and installs the launcher once', async () => {
    (config as { platform: string }).platform = 'win32';
    const channel = `/channels/stable/codify-win32-${config.arch}-buildmanifest`;
    files.set(channel, Buffer.from(release('9.1.0', 'aaa1111').manifest));
    await new Updater(config).runUpdate({});

    expect(readFileSync(path.join(clientRoot, 'current'), 'utf8')).toBe('9.1.0-aaa1111');
    expect(readFileSync(path.join(clientRoot, 'bin', 'codify.exe'), 'utf8')).toBe('launcher of 9.1.0');
    expect(existsSync(path.join(clientRoot, 'bin', 'codify'))).toBe(false);

    files.set(channel, Buffer.from(release('9.2.0', 'fed4321').manifest));
    await new Updater(config).runUpdate({});

    expect(readFileSync(path.join(clientRoot, 'current'), 'utf8')).toBe('9.2.0-fed4321');
    // The launcher never changes
    expect(readFileSync(path.join(clientRoot, 'bin', 'codify.exe'), 'utf8')).toBe('launcher of 9.1.0');
    expect(readdirSync(clientRoot).sort()).toEqual(['9.1.0-aaa1111', '9.2.0-fed4321', 'bin', 'current']);
  });

  it('Windows: removes the versions left behind and what an earlier prune moved aside', async () => {
    (config as { platform: string }).platform = 'win32';
    const dirs = ['2.0.0-17ec39d', '2.1.0-beta.4-219e8d2', '2.1.0-beta.5-85e40ab', '1.9.0-0000000.removing.12345'];
    for (const dir of dirs) mkdirSync(path.join(clientRoot, dir, 'bin'), { recursive: true });
    mkdirSync(path.join(clientRoot, 'bin'), { recursive: true });
    writeFileSync(path.join(clientRoot, 'bin', 'codify.exe'), 'launcher');
    writeFileSync(path.join(clientRoot, 'current'), '2.1.0-beta.5-85e40ab\n');

    await new Updater(config).pruneLeftovers();

    expect(readdirSync(clientRoot).sort()).toEqual(['2.1.0-beta.4-219e8d2', '2.1.0-beta.5-85e40ab', 'bin', 'current']);
  });
});

describe('isLockedError', () => {
  it('is true for the errors Windows gives for files in use', () => {
    for (const code of ['EBUSY', 'EPERM', 'EACCES']) {
      expect(isLockedError(Object.assign(new Error(code), { code }))).toBe(true);
    }

    expect(isLockedError(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }))).toBe(false);
    expect(isLockedError(undefined)).toBe(false);
  });
});
