// "Update available" notice. `codify update --check` (started in the background by the init hook, at most once a day)
// stores the latest version of the user's channel in the cache; the init hook reads it and prints the notice when the
// command exits. The notice never waits for the network: a new release shows up from the run after the check.

import { chalk } from '../ui/palette.js';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { Settings } from '../settings/settings.js';
import { createDebug } from '../utils/debug.js';
import { compareVersions, parseVersion } from '../utils/semver.js';

const debug = createDebug('codify:update');

export const VERSION_CHECK_FILE = 'version-check.json';
export const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const NOTICE_INTERVAL_MS = 24 * 60 * 60 * 1000;

export type VersionCheck = {
  /** Channel the latest version was looked up for */
  channel?: string;
  /** When the last check started (ms since epoch) */
  checkedAt?: number;
  /** Latest version of the channel */
  latest?: string;
  /** When the notice was last shown (ms since epoch) */
  notifiedAt?: number;
};

export async function readVersionCheck(cacheDir: string): Promise<VersionCheck> {
  try {
    return parseVersionCheck(await readFile(path.join(cacheDir, VERSION_CHECK_FILE), 'utf8'));
  } catch {
    return {};
  }
}

/** Merges `update` into the stored check */
export async function updateVersionCheck(cacheDir: string, update: VersionCheck): Promise<void> {
  const current = await readVersionCheck(cacheDir);
  await mkdir(cacheDir, { recursive: true });
  await writeFile(path.join(cacheDir, VERSION_CHECK_FILE), JSON.stringify({ ...current, ...update }));
}

/** Synchronous version of updateVersionCheck, for the exit handler */
export function updateVersionCheckSync(cacheDir: string, update: VersionCheck): void {
  let current: VersionCheck = {};
  try {
    current = parseVersionCheck(readFileSync(path.join(cacheDir, VERSION_CHECK_FILE), 'utf8'));
  } catch {}

  writeFileSync(path.join(cacheDir, VERSION_CHECK_FILE), JSON.stringify({ ...current, ...update }));
}

export function isVersionCheckDue(check: VersionCheck, channel: string, now = Date.now()): boolean {
  return check.channel !== channel || check.checkedAt === undefined || now - check.checkedAt >= CHECK_INTERVAL_MS;
}

/**
 * The newer version to tell the user about, if any. `current` can be a client directory name (`1.2.0-abc1234`): the
 * sha is ignored.
 */
export function availableUpdate(check: VersionCheck, channel: string, currentVersions: string[], now = Date.now()): string | undefined {
  if (!check.latest || check.channel !== channel) {
    return undefined;
  }

  if (check.notifiedAt !== undefined && now - check.notifiedAt < NOTICE_INTERVAL_MS) {
    return undefined;
  }

  const latest = stripSha(check.latest);
  const current = currentVersions.map((v) => stripSha(v)).filter((v) => parseVersion(v));
  if (!parseVersion(latest) || current.length === 0) {
    return undefined;
  }

  return current.every((v) => compareVersions(latest, v) > 0) ? latest : undefined;
}

/** `command` upgrades the CLI: `codify update`, or the package manager's (CODIFY_UPDATE_COMMAND, set by the Homebrew formula) */
export function formatUpdateNotice(command: string, current: string, latest: string): string {
  return `\n${chalk.yellow('Update available:')} ${chalk.dim(stripSha(current))} → ${chalk.green(latest)}. `
    + `Run ${chalk.cyan(command)} to upgrade.\n`;
}

/** True when the command prints JSON (`--output json`, `--output=json`, `-o json`, `-ojson`) */
export function isJsonOutput(argv: string[]): boolean {
  return argv.some((arg, i) => arg === '--output=json' || arg === '-ojson' || arg === '-o=json'
    || ((arg === '--output' || arg === '-o') && argv[i + 1] === 'json'));
}

/** `1.2.0-abc1234` → `1.2.0`, `2.0.0-beta.3-def5678` → `2.0.0-beta.3` (client directories carry the build sha) */
export function stripSha(version: string): string {
  return version.replace(/-[\da-f]{7,40}$/u, '');
}

/**
 * The channel to update to: the Channel setting (`codify settings`) when it was saved, else the `channel` file written
 * by updates, stable by default
 */
export async function readChannel(dataDir: string): Promise<string> {
  if (Settings.isSaved('channel')) return Settings.get('channel');
  const channelPath = path.join(dataDir, 'channel');
  return existsSync(channelPath) ? (await readFile(channelPath, 'utf8')).trim() || 'stable' : 'stable';
}

/** The version the client bin script points to (ex: `"$DIR/../1.2.0-abc1234/bin/codify"`) */
export async function determineCurrentVersion(clientBin: string, version: string): Promise<string> {
  // Windows: the launcher (bin\codify.exe) runs the version named in the client root's `current` file
  if (clientBin.toLowerCase().endsWith('.exe')) {
    try {
      return (await readFile(path.join(path.dirname(path.dirname(clientBin)), 'current'), 'utf8')).trim() || version;
    } catch (error) {
      debug((error as Error).message);
      return version;
    }
  }

  try {
    const currentVersion = await readFile(clientBin, 'utf8');
    const matches = /\.\.[/\\|](.+)[/\\|]bin/u.exec(currentVersion);
    return matches ? matches[1] : version;
  } catch (error) {
    debug((error as Error).message);
  }

  return version;
}

function parseVersionCheck(text: string): VersionCheck {
  const value = JSON.parse(text) as unknown;
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}
