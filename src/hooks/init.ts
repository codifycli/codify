// The init hook of @oclif/plugin-update (MIT, Copyright (c) 2018 Salesforce.com), see src/update/LICENSE: starts
// `codify update --autoupdate` in the background, at most once a day (every 14 days on the stable channel).
// Also routes fetch through HTTP(S)_PROXY when one is set, and shows an "update available" notice when the command
// exits (src/update/update-notice.ts).

import type { Hook, Interfaces } from '@oclif/core';

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, open, stat, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';

import {
  availableUpdate,
  determineCurrentVersion,
  formatUpdateNotice,
  isJsonOutput,
  isVersionCheckDue,
  readChannel,
  readVersionCheck,
  updateVersionCheck,
  updateVersionCheckSync,
} from '../update/update-notice.js';
import { createDebug } from '../utils/debug.js';
import { onFinalExit } from '../utils/on-final-exit.js';
import { takeRunChannelAddress } from '../run/run-address.js';
import { configureProxyFromEnv } from '../utils/proxy.js';
import { Settings } from '../settings/settings.js';
import { detectTerminalTheme } from '../ui/palette.js';
import { listsAreStale, readListsStatus } from '../completion/lists.js';
import { completionModel } from '../completion/scripts.js';
import { installedShells, regenerateOutdatedScripts } from '../completion/setup.js';

const debug = createDebug('codify:update');

const hook: Hook.Init = async function (opts) {
  // Before anything is started: the token of a run started from the dashboard isn't passed on
  takeRunChannelAddress();
  configureProxyFromEnv();
  // Hidden commands that talk a protocol on stdio (the WSL relay, the elevated helper): nothing may write to stdout
  if (opts.id === 'relay' || opts.id === 'elevated-helper') {
    return;
  }

  // Before anything is drawn: the Auto theme asks terminals without COLORFGBG (Terminal.app) for their background
  await detectTerminalTheme().catch(() => {});

  if (opts.id === 'update') {
    return;
  }

  try {
    await keepCompletionCurrent(opts.config, opts.id);
  } catch (error) {
    debug(`completion: ${(error as Error).message}`);
  }

  try {
    await setUpUpdateNotice(opts.config, opts.argv);
  } catch (error) {
    debug(`update notice: ${(error as Error).message}`);
  }

  if (opts.config.scopedEnvVarTrue('DISABLE_AUTOUPDATE') || Settings.get('auto-update') === 'off') {
    return;
  }

  const { config } = opts;
  // Only installed CLIs update themselves. From source (bin/dev.js, the build's help generation) there is no binPath,
  // and spawning the bare name would update whatever codify is on PATH, or fail with ENOENT when there is none.
  if (!config.binPath) {
    return;
  }

  const { binPath } = config;
  const lastRunFile = path.join(config.cacheDir, 'lastrun');
  const autoUpdateFile = path.join(config.cacheDir, 'autoupdate');
  const autoUpdateLogFile = path.join(config.cacheDir, 'autoupdate.log');
  const clientRoot = config.scopedEnvVar('OCLIF_CLIENT_HOME') ?? path.join(config.dataDir, 'client');

  await mkdir(config.cacheDir, { recursive: true });
  await touch(lastRunFile);

  const clientDir = path.join(clientRoot, config.version);
  if (existsSync(clientDir)) {
    await touch(clientDir);
  }

  if (!(await autoUpdateNeeded(autoUpdateFile, config.channel, config.pjson.oclif.update?.autoupdate?.debounce))) {
    return;
  }

  debug('autoupdate running');
  await writeFile(autoUpdateFile, '');

  debug(`spawning autoupdate on ${binPath}`);
  // The child gets its own copy of the descriptor when it starts, so the handle is closed right after. Left open, it
  // is closed by the garbage collector, which newer Node versions turn into an uncaught error.
  const log = await open(autoUpdateLogFile, 'a');
  try {
    await log.write(`[${new Date().toISOString()}] starting \`${binPath} update --autoupdate\` from ${process.argv.slice(1, 3).join(' ')}\n`);
    spawn(binPath, ['update', '--autoupdate'], {
      detached: true,
      env: {
        ...process.env,
        [config.scopedEnvVarKey('SKIP_ANALYTICS')]: '1',
        [config.scopedEnvVarKey('TIMESTAMPS')]: '1',
      },
      stdio: ['ignore', log.fd, log.fd],
    })
      .on('error', (error) => process.emitWarning(error))
      .unref();
  } finally {
    await log.close();
  }
};

/**
 * Starts `codify update --check` in the background at most once a day, and prints the notice when the process exits if
 * the last check found a newer version (at most once a day). Also when autoupdate is disabled: those users need it most.
 * Only for installed CLIs (not `bin/dev.js`), in a terminal, outside CI and without `--output json`.
 */
async function setUpUpdateNotice(config: Interfaces.Config, argv: string[]): Promise<void> {
  const isDisabled = Boolean(process.env.CI) || config.scopedEnvVarTrue('DISABLE_UPDATE_NOTIFIER')
    || Settings.get('update-notice') === 'off';
  if (!process.stderr.isTTY || !config.binPath || isDisabled || isJsonOutput(argv)) {
    return;
  }

  const [check, channel] = await Promise.all([readVersionCheck(config.cacheDir), readChannel(config.dataDir)]);

  if (isVersionCheckDue(check, channel)) {
    // Recorded first, so a check that fails isn't retried on every run
    await updateVersionCheck(config.cacheDir, {
      channel,
      checkedAt: Date.now(),
      ...(check.channel !== channel && { latest: undefined }),
    });
    debug('starting the version check');
    spawn(config.binPath, ['update', '--check'], {
      detached: true,
      env: { ...process.env, [config.scopedEnvVarKey('SKIP_ANALYTICS')]: '1' },
      stdio: 'ignore',
    })
      .on('error', (error) => {
        debug(`version check: ${error.message}`);
      })
      .unref();
  }

  // An autoupdate may already have installed a newer version, which runs from the next command
  const clientRoot = config.scopedEnvVar('OCLIF_CLIENT_HOME') ?? path.join(config.dataDir, 'client');
  const installed = await determineCurrentVersion(path.join(clientRoot, 'bin', config.bin), config.version);
  const latest = availableUpdate(check, channel, [config.version, installed]);
  if (!latest) {
    return;
  }

  // Commands end with process.exit(), which skips oclif's postrun hook. Writes to a terminal are synchronous.
  onFinalExit(() => {
    // Homebrew installs set CODIFY_UPDATE_COMMAND (brew upgrade codify): `codify update` doesn't update them
    const command = config.scopedEnvVar('UPDATE_COMMAND') ?? `${config.bin} update`;
    process.stderr.write(formatUpdateNotice(command, config.version, latest));
    updateVersionCheckSync(config.cacheDir, { notifiedAt: Date.now() });
  });
}

async function autoUpdateNeeded(autoUpdateFile: string, channel: string, debounceDays?: number): Promise<boolean> {
  try {
    const { mtime } = await stat(autoUpdateFile);
    const days = debounceDays !== undefined && debounceDays > 0 ? debounceDays : (channel === 'stable' ? 14 : 1);
    mtime.setHours(mtime.getHours() + (days * 24));
    return mtime < new Date();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error;
    }

    debug('autoupdate ENOENT');
    return true;
  }
}

async function touch(p: string): Promise<void> {
  try {
    await utimes(p, new Date(), new Date());
  } catch {
    await writeFile(p, '');
  }
}

export default hook;

/**
 * Tab completion, when it's installed: rewrites the scripts after an update (new commands and flags), and refreshes the
 * lists of resource types and templates in a detached process once a day, so no command waits for it.
 */
async function keepCompletionCurrent(config: Interfaces.Config, id: string | undefined): Promise<void> {
  if (id === 'completion' || installedShells().length === 0) {
    return;
  }

  await regenerateOutdatedScripts(() => completionModel(config.commands), config.version);
  // The same node and entry script as this run (installed or from source), so codify needn't be on PATH
  if (process.argv[1] && listsAreStale(await readListsStatus())) {
    spawn(process.execPath, [process.argv[1], 'completion', '--refresh', '--quiet'], { detached: true, stdio: 'ignore' })
      .on('error', (error) => debug(`completion refresh: ${error.message}`))
      .unref();
  }
}
