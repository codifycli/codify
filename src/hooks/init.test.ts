import { Config } from '@oclif/core';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { onFinalExit } from '../utils/on-final-exit.js';
import hook from './init.js';

vi.mock('../utils/on-final-exit.js', () => ({ onFinalExit: vi.fn() }));

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// The first load imports every command from source, which takes about as long as a test may take on a Windows runner
beforeAll(async () => {
  await Config.load(REPO_ROOT);
}, 60_000);

describe('init hook (autoupdate)', () => {
  const env = { ...process.env };
  let tmp: string;
  let calls: string;

  beforeEach(() => {
    tmp = mkdtempSync(path.join(os.tmpdir(), 'codify-hook-'));
    calls = path.join(tmp, 'calls');
    const bin = path.join(tmp, 'codify');
    writeFileSync(bin, `#!/bin/sh\necho "$@" >> "${calls}"\necho "updater output"\n`, { mode: 0o755 });
    process.env = { ...env, CODIFY_BINPATH: bin, CODIFY_CACHE_DIR: path.join(tmp, 'cache'), CODIFY_DATA_DIR: path.join(tmp, 'data') };
    delete process.env.CODIFY_DISABLE_AUTOUPDATE;
  });

  afterAll(() => {
    process.env = env;
  });

  const run = async (id: string) => {
    const config = await Config.load(REPO_ROOT);
    await hook.call({ config } as never, { argv: [], config, context: {} as never, id });
  };

  // The fake codify bin is a shell script
  it.skipIf(process.platform === 'win32')('starts `update --autoupdate` in the background once per interval', async () => {
    await run('plan');
    await vi.waitFor(() => expect(readFileSync(calls, 'utf8')).toBe('update --autoupdate\n'));
    expect(existsSync(path.join(tmp, 'cache', 'lastrun'))).toBe(true);
    expect(readFileSync(path.join(tmp, 'cache', 'autoupdate.log'), 'utf8')).toContain('starting');
    // The log is closed in this process right after the spawn, and the updater still writes to it
    await vi.waitFor(() => expect(readFileSync(path.join(tmp, 'cache', 'autoupdate.log'), 'utf8')).toContain('updater output'));

    // Not again before the interval
    await run('apply');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(readFileSync(calls, 'utf8')).toBe('update --autoupdate\n');

    rmSync(tmp, { force: true, recursive: true });
  });

  it('does nothing for the update command or when disabled', async () => {
    await run('update');
    process.env.CODIFY_DISABLE_AUTOUPDATE = 'true';
    await run('plan');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(existsSync(calls)).toBe(false);

    rmSync(tmp, { force: true, recursive: true });
  }, 30_000); // Slow on Windows runners
});

describe('init hook (update notice)', () => {
  const env = { ...process.env };
  const isTTY = process.stderr.isTTY;
  let tmp: string;
  let calls: string;
  let cacheDir: string;

  beforeEach(() => {
    tmp = mkdtempSync(path.join(os.tmpdir(), 'codify-hook-'));
    calls = path.join(tmp, 'calls');
    cacheDir = path.join(tmp, 'cache');
    const bin = path.join(tmp, 'codify');
    writeFileSync(bin, `#!/bin/sh\necho "$@" >> "${calls}"\necho "updater output"\n`, { mode: 0o755 });
    process.env = {
      ...env,
      CODIFY_BINPATH: bin,
      CODIFY_CACHE_DIR: cacheDir,
      CODIFY_DATA_DIR: path.join(tmp, 'data'),
      CODIFY_DISABLE_AUTOUPDATE: 'true',
    };
    delete process.env.CI;
    delete process.env.CODIFY_DISABLE_UPDATE_NOTIFIER;
    process.stderr.isTTY = true;
    vi.mocked(onFinalExit).mockClear();
  });

  afterEach(() => {
    process.stderr.isTTY = isTTY;
    rmSync(tmp, { force: true, recursive: true });
  });

  afterAll(() => {
    process.env = env;
  });

  const run = async (id: string, argv: string[] = []) => {
    const config = await Config.load(REPO_ROOT);
    await hook.call({ config } as never, { argv, config, context: {} as never, id });
    return config;
  };

  const writeCheck = (check: object) => {
    mkdirSync(cacheDir, { recursive: true });
    writeFileSync(path.join(cacheDir, 'version-check.json'), JSON.stringify({ channel: 'stable', checkedAt: Date.now(), ...check }));
  };

  const readCheck = () => JSON.parse(readFileSync(path.join(cacheDir, 'version-check.json'), 'utf8'));

  it.skipIf(process.platform === 'win32')('starts the version check in the background once a day, even with autoupdate disabled', async () => {
    await run('plan');
    await vi.waitFor(() => expect(readFileSync(calls, 'utf8')).toBe('update --check\n'));
    expect(readCheck()).toMatchObject({ channel: 'stable', checkedAt: expect.any(Number) });

    await run('apply');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(readFileSync(calls, 'utf8')).toBe('update --check\n');
    expect(onFinalExit).not.toHaveBeenCalled();
  });

  it('prints the notice on exit when a newer version was found, at most once a day', async () => {
    writeCheck({ latest: '999.0.0' });
    const config = await run('apply', ['--output', 'plain']);
    expect(onFinalExit).toHaveBeenCalledTimes(1);

    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      vi.mocked(onFinalExit).mock.calls[0][0]();
      expect(stripVTControlCharacters(String(write.mock.calls[0][0])))
        .toBe(`\nUpdate available: ${config.version} → 999.0.0. Run codify update to upgrade.\n`);
    } finally {
      write.mockRestore();
    }

    expect(readCheck()).toMatchObject({ latest: '999.0.0', notifiedAt: expect.any(Number) });
    vi.mocked(onFinalExit).mockClear();
    await run('apply');
    expect(onFinalExit).not.toHaveBeenCalled();
  });

  it('says nothing when up to date or when autoupdate already installed the latest version', async () => {
    writeCheck({ latest: '0.0.1' });
    await run('plan');
    expect(onFinalExit).not.toHaveBeenCalled();

    writeCheck({ latest: '999.0.0' });
    const clientBin = path.join(tmp, 'data', 'client', 'bin', 'codify');
    mkdirSync(path.dirname(clientBin), { recursive: true });
    writeFileSync(clientBin, 'exec "$DIR/../999.0.0-abc1234/bin/codify" "$@"\n');
    await run('plan');
    expect(onFinalExit).not.toHaveBeenCalled();
  });

  it('does nothing outside a terminal, in CI, for JSON output, for the update command or when disabled', async () => {
    writeCheck({ checkedAt: 0, latest: '999.0.0' });
    const cases: Array<[() => void, string, string[]]> = [
      [() => { process.stderr.isTTY = false; }, 'plan', []],
      [() => { process.env.CI = 'true'; }, 'plan', []],
      [() => { process.env.CODIFY_DISABLE_UPDATE_NOTIFIER = 'true'; }, 'plan', []],
      [() => {}, 'plan', ['-o', 'json']],
      [() => {}, 'update', []],
    ];
    for (const [setUp, id, argv] of cases) {
      process.stderr.isTTY = true;
      delete process.env.CI;
      delete process.env.CODIFY_DISABLE_UPDATE_NOTIFIER;
      setUp();
      await run(id, argv);
    }

    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(onFinalExit).not.toHaveBeenCalled();
    expect(existsSync(calls)).toBe(false);
  });
});
