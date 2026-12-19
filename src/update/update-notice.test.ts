import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';

import {
  CHECK_INTERVAL_MS,
  VERSION_CHECK_FILE,
  availableUpdate,
  formatUpdateNotice,
  isJsonOutput,
  isVersionCheckDue,
  readVersionCheck,
  stripSha,
  updateVersionCheck,
  updateVersionCheckSync,
} from './update-notice.js';

const NOW = Date.UTC(2026, 11, 3);
const DAY = 24 * 60 * 60 * 1000;

describe('update notice', () => {
  let tmp: string | undefined;

  afterEach(() => {
    if (tmp) rmSync(tmp, { force: true, recursive: true });
    tmp = undefined;
  });

  it('finds a newer version of the same channel', () => {
    const check = { channel: 'stable', latest: '2.1.0' };
    expect(availableUpdate(check, 'stable', ['2.0.0'], NOW)).toBe('2.1.0');
    expect(availableUpdate(check, 'stable', ['2.1.0'], NOW)).toBeUndefined();
    expect(availableUpdate(check, 'stable', ['2.2.0'], NOW)).toBeUndefined();
    // Looked up for another channel
    expect(availableUpdate(check, 'beta', ['2.0.0'], NOW)).toBeUndefined();
    expect(availableUpdate({ channel: 'stable' }, 'stable', ['2.0.0'], NOW)).toBeUndefined();
  });

  it('ignores the build sha of client versions and handles pre-releases', () => {
    expect(availableUpdate({ channel: 'stable', latest: '2.1.0' }, 'stable', ['2.0.0', '2.1.0-abc1234'], NOW)).toBeUndefined();
    expect(availableUpdate({ channel: 'stable', latest: '2.1.0' }, 'stable', ['2.0.0', '2.0.0-abc1234'], NOW)).toBe('2.1.0');
    expect(availableUpdate({ channel: 'beta', latest: '3.0.0-beta.4' }, 'beta', ['3.0.0-beta.3-def5678'], NOW)).toBe('3.0.0-beta.4');
    expect(availableUpdate({ channel: 'beta', latest: '3.0.0-beta.4' }, 'beta', ['3.0.0'], NOW)).toBeUndefined();
    expect(availableUpdate({ channel: 'stable', latest: 'garbage' }, 'stable', ['2.0.0'], NOW)).toBeUndefined();
  });

  it('is shown at most once a day', () => {
    const check = { channel: 'stable', latest: '2.1.0' };
    expect(availableUpdate({ ...check, notifiedAt: NOW - DAY + 1000 }, 'stable', ['2.0.0'], NOW)).toBeUndefined();
    expect(availableUpdate({ ...check, notifiedAt: NOW - DAY }, 'stable', ['2.0.0'], NOW)).toBe('2.1.0');
  });

  it('checks once a day, and again when the channel changes', () => {
    expect(isVersionCheckDue({}, 'stable', NOW)).toBe(true);
    expect(isVersionCheckDue({ channel: 'stable', checkedAt: NOW - 1000 }, 'stable', NOW)).toBe(false);
    expect(isVersionCheckDue({ channel: 'stable', checkedAt: NOW - CHECK_INTERVAL_MS }, 'stable', NOW)).toBe(true);
    expect(isVersionCheckDue({ channel: 'stable', checkedAt: NOW - 1000 }, 'beta', NOW)).toBe(true);
  });

  it('formats the notice', () => {
    expect(stripVTControlCharacters(formatUpdateNotice('codify update', '2.0.0-abc1234', '2.1.0')))
      .toBe('\nUpdate available: 2.0.0 → 2.1.0. Run codify update to upgrade.\n');
    expect(stripVTControlCharacters(formatUpdateNotice('brew upgrade codify', '2.0.0', '2.1.0')))
      .toBe('\nUpdate available: 2.0.0 → 2.1.0. Run brew upgrade codify to upgrade.\n');
  });

  it('detects JSON output', () => {
    expect(isJsonOutput(['--output', 'json'])).toBe(true);
    expect(isJsonOutput(['--output=json'])).toBe(true);
    expect(isJsonOutput(['-o', 'json'])).toBe(true);
    expect(isJsonOutput(['-ojson'])).toBe(true);
    expect(isJsonOutput(['-o', 'plain', 'json'])).toBe(false);
    expect(isJsonOutput([])).toBe(false);
  });

  it('strips build shas only', () => {
    expect(stripSha('1.2.0-abc1234')).toBe('1.2.0');
    expect(stripSha('1.2.0-beta.3-def5678')).toBe('1.2.0-beta.3');
    expect(stripSha('1.2.0-beta.3')).toBe('1.2.0-beta.3');
    expect(stripSha('1.2.0')).toBe('1.2.0');
  });

  it('merges updates into the cache file', async () => {
    tmp = mkdtempSync(path.join(os.tmpdir(), 'codify-notice-'));
    const cacheDir = path.join(tmp, 'cache');
    expect(await readVersionCheck(cacheDir)).toEqual({});

    await updateVersionCheck(cacheDir, { channel: 'stable', checkedAt: 1, latest: '1.0.0' });
    updateVersionCheckSync(cacheDir, { notifiedAt: 2 });
    await updateVersionCheck(cacheDir, { latest: undefined });
    expect(await readVersionCheck(cacheDir)).toEqual({ channel: 'stable', checkedAt: 1, notifiedAt: 2 });
    expect(JSON.parse(readFileSync(path.join(cacheDir, VERSION_CHECK_FILE), 'utf8'))).not.toHaveProperty('latest');
  });
});
