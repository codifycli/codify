// Port of @oclif/plugin-update (MIT, Copyright (c) 2018 Salesforce.com), see ./LICENSE.
// Changes: fetch (with the HTTP(S)_PROXY support of src/utils/proxy.ts) instead of got and proxy-agent, our tar
// extractor instead of tar-fs, chalk instead of ansis, Windows through our own launcher (windows/launcher: a `current`
// file instead of the symlink and the shell script). The channel comes from the `channel` file
// only: the upstream npm dist-tags lookup always failed (the body was never parsed) and fell back to that file.

import { Config, Interfaces, ux } from '@oclif/core';
import { chalk } from '../ui/palette.js';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readdir, rename, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { createGunzip } from 'node:zlib';

import { PluginCache } from '../plugins/plugin-cache.js';
import { createDebug } from '../utils/debug.js';
import { compareVersions, parseVersion } from '../utils/semver.js';
import { Settings } from '../settings/settings.js';
import { extractTar } from './tar.js';
import { determineCurrentVersion, readChannel, updateVersionCheck } from './update-notice.js';

const debug = createDebug('codify:update');

export interface Manifest {
  baseDir?: string;
  gz?: string;
  sha?: string;
  sha256gz?: string;
  version: string;
}

export interface UpdateOptions {
  autoUpdate?: boolean;
  channel?: string;
  force?: boolean;
  version?: string;
}

// Interrupted downloads older than this are removed (a younger one may be another update in progress)
const PARTIAL_MAX_AGE_MS = 60 * 60 * 1000;

export class Updater {
  readonly clientBin: string;
  readonly clientRoot: string;
  // The installation this process runs from: kept while pruning
  private readonly runningRoot: string;
  // The launcher layout (windows/launcher). Kept here: refreshConfig replaces the config
  private readonly windows: boolean;

  constructor(private config: Interfaces.Config) {
    this.clientRoot = config.scopedEnvVar('OCLIF_CLIENT_HOME') ?? path.join(config.dataDir, 'client');
    this.windows = config.platform === 'win32';
    // Windows: the launcher (windows/launcher), which reads the version to run from `current`
    this.clientBin = path.join(this.clientRoot, 'bin', this.windows ? `${config.bin}.exe` : config.bin);
    this.runningRoot = config.root;
  }

  /** version -> url of the tarball, for every published version */
  async fetchVersionIndex(): Promise<Record<string, string>> {
    try {
      return await fetchJson(this.config.s3Url(s3VersionIndexKey(this.config))) as Record<string, string>;
    } catch {
      throw new Error(`No version indices exist for ${this.config.name}.`);
    }
  }

  /** Stores the latest version of the user's channel for the "update available" notice (`codify update --check`) */
  async checkLatestVersion(): Promise<void> {
    const channel = await readChannel(this.config.dataDir);
    const manifest = await fetchChannelManifest(channel, this.config);
    await updateVersionCheck(this.config.cacheDir, { channel, latest: manifest.version });
  }

  async findLocalVersions(): Promise<string[]> {
    await ensureClientDir(this.clientRoot);
    const dirOrFiles = await readdir(this.clientRoot);
    return dirOrFiles
      .filter((dirOrFile) => dirOrFile !== 'bin' && dirOrFile !== 'current' && VERSION_DIR.test(dirOrFile) && !PARTIAL_DOWNLOAD.test(dirOrFile) && !REMOVING.test(dirOrFile))
      .map((f) => path.join(this.clientRoot, f));
  }

  async runUpdate(options: UpdateOptions): Promise<void> {
    const { autoUpdate, force = false, version } = options;
    if (autoUpdate) {
      await waitUntilInactive(this.config.cacheDir);
    }

    ux.action.start(`${this.config.name}: Updating CLI`);
    if (notUpdatable(this.config)) {
      ux.action.stop('not updatable');
      return;
    }

    // The version the bin points to after the update
    let installed: string;
    const [channel, current] = await Promise.all([
      options.channel ?? determineChannel(this.config, version),
      determineCurrentVersion(this.clientBin, this.config.version),
    ]);

    if (version) {
      const localVersion = force ? undefined : await this.findLocalVersion(version);
      if (current === localVersion) {
        ux.action.stop(this.config.scopedEnvVar('HIDE_UPDATED_MESSAGE') ? 'done' : `already on version ${current}`);
        return;
      }

      await this.config.runHook('preupdate', { channel, version });
      if (localVersion) {
        await this.updateToExistingVersion(current, localVersion);
        installed = localVersion;
      } else {
        ux.action.status = 'fetching version index';
        const index = await this.fetchVersionIndex();
        const url = index[version];
        if (!url) {
          throw new Error(`${version} not found in index:\n${Object.keys(index).join(', ')}`);
        }

        const manifest = await this.fetchVersionManifest(version, url);
        const updated = manifest.sha ? `${manifest.version}-${manifest.sha}` : manifest.version;
        await this.update(manifest, current, updated, force, channel);
        installed = updated;
      }

      await this.config.runHook('update', { channel, version });
      ux.action.stop();
      ux.stdout();
      ux.stdout(`Updating to a specific version will not update the channel. If autoupdate is enabled, the CLI will eventually be updated back to ${channel}.`);
    } else {
      const manifest = await fetchChannelManifest(channel, this.config);
      const updated = manifest.sha ? `${manifest.version}-${manifest.sha}` : manifest.version;
      installed = updated;
      if (!force && current === updated) {
        ux.action.stop(this.config.scopedEnvVar('HIDE_UPDATED_MESSAGE') ? 'done' : `already on version ${current}`);
      } else {
        await this.config.runHook('preupdate', { channel, version: updated });
        await this.update(manifest, current, updated, force, channel);
      }

      await this.config.runHook('update', { channel, version: updated });
      ux.action.stop();
    }

    await this.prune([installed, current]);
    // Plugins are updated separately, but they pile up the same way
    await PluginCache.prune({ cacheDir: path.join(os.homedir(), '.codify', 'plugins') });
    debug('done');
  }

  private async createBin(version: string): Promise<void> {
    if (this.windows) {
      await this.createWindowsBin(version);
      return;
    }

    const dst = this.clientBin;
    const { bin } = this.config;
    const binPathEnvVar = this.config.scopedEnvVarKey('BINPATH');
    const redirectedEnvVar = this.config.scopedEnvVarKey('REDIRECTED');
    await mkdir(path.dirname(dst), { recursive: true });

    const body = `#!/usr/bin/env bash
set -e
get_script_dir () {
  SOURCE="\${BASH_SOURCE[0]}"
  # While $SOURCE is a symlink, resolve it
  while [ -h "$SOURCE" ]; do
    DIR="$( cd -P "$( dirname "$SOURCE" )" && pwd )"
    SOURCE="$( readlink "$SOURCE" )"
    # If $SOURCE was a relative symlink (so no "/" as prefix, need to resolve it relative to the symlink base directory
    [[ $SOURCE != /* ]] && SOURCE="$DIR/$SOURCE"
  done
  DIR="$( cd -P "$( dirname "$SOURCE" )" && pwd )"
  echo "$DIR"
}
DIR=$(get_script_dir)
${binPathEnvVar}="\$DIR/${bin}" ${redirectedEnvVar}=1 exec "$DIR/../${version}/bin/${bin}" "$@"
`;

    // The update usually runs from this script: bash reads a script as it runs it, so rewriting it in place makes the
    // running bash continue at its old offset in the new contents when the update exits ("unexpected EOF while looking
    // for matching `\"'"). A new file renamed over it leaves the running bash on the old one.
    const tmp = `${dst}.${process.pid}.tmp`;
    await writeFile(tmp, body, { mode: 0o755 });
    await rename(tmp, dst);
    await rm(path.join(this.clientRoot, 'current'), { force: true, recursive: true });
    await symlink(`./${version}`, path.join(this.clientRoot, 'current'));
  }

  /**
   * Windows: the launcher never changes, only `current` (the version it runs) does. A new file renamed over it, so the
   * launcher never reads half of it. Windows refuses the rename while another process has the file open (a launcher
   * reading it, an antivirus scan): retried for a few seconds. The launcher comes with every version (bin\codify.exe):
   * copied when the client has none yet.
   */
  private async createWindowsBin(version: string): Promise<void> {
    await mkdir(path.dirname(this.clientBin), { recursive: true });
    const current = path.join(this.clientRoot, 'current');
    const tmp = `${current}.${process.pid}.tmp`;
    await writeFile(tmp, version, 'utf8');
    await retryLocked(() => rename(tmp, current));

    const launcher = path.join(this.clientRoot, version, 'bin', `${this.config.bin}.exe`);
    if (!existsSync(this.clientBin) && existsSync(launcher)) {
      await copyFile(launcher, this.clientBin);
    }
  }

  private async fetchVersionManifest(version: string, url: string): Promise<Manifest> {
    const parts = url.split('/');
    const hash = parts[parts.indexOf(version) + 1];
    return fetchManifest(s3VersionManifestKey(this.config, version, hash), this.config);
  }

  private async findLocalVersion(version: string): Promise<string | undefined> {
    const versions = await this.findLocalVersions();
    return versions.map((file) => path.basename(file)).find((file) => file.startsWith(version));
  }

  private async refreshConfig(version: string): Promise<void> {
    this.config = await Config.load({ root: path.join(this.clientRoot, version) });
  }

  /**
   * Removes the other versions after an update: each one takes ~200 MB. Keeps the installed version, the one that was
   * current before (to go back to with `codify update --version`, and it may still be running) and the one this
   * process runs from. Interrupted downloads older than an hour are removed too. Only removes entries named like a
   * version.
   */
  async prune(keep: string[]): Promise<void> {
    debug('prune');
    try {
      if (!existsSync(this.clientRoot)) {
        return;
      }

      const kept = new Set(keep);
      if (path.dirname(this.runningRoot) === this.clientRoot) {
        kept.add(path.basename(this.runningRoot));
      }

      const entries = await ls(this.clientRoot);
      await Promise.all(entries
        .filter(({ path: entry, stat: entryStat }) => {
          const name = path.basename(entry);
          if (PARTIAL_DOWNLOAD.test(name)) {
            return Date.now() - Number(entryStat.mtimeMs) > PARTIAL_MAX_AGE_MS;
          }

          // Windows: what an earlier prune moved aside and couldn't finish removing
          if (REMOVING.test(name)) {
            return true;
          }

          return VERSION_DIR.test(name) && !kept.has(name) && entryStat.isDirectory();
        })
        .map(({ path: entry }) => removeVersion(entry, this.windows)));
    } catch (error) {
      ux.warn(error as Error);
    }
  }

  /**
   * Removes the versions left behind by updates that didn't prune (made by versions of the CLI from before pruning, or
   * interrupted). Run once a day by the background version check, so the space is freed without waiting for the next
   * update. Keeps the version the bin points to, the one this process runs from and the newest other version (the one
   * to go back to).
   */
  async pruneLeftovers(): Promise<void> {
    if (!existsSync(this.clientRoot)) {
      return;
    }

    const current = await determineCurrentVersion(this.clientBin, this.config.version);
    const running = path.dirname(this.runningRoot) === this.clientRoot ? path.basename(this.runningRoot) : current;
    const others = (await readdir(this.clientRoot))
      .filter((name) => VERSION_DIR.test(name) && !PARTIAL_DOWNLOAD.test(name) && name !== current && name !== running)
      .sort((a, b) => compareVersionDirs(b, a));

    await this.prune([current, running, ...others.slice(0, 1)]);
  }

  private async update(manifest: Manifest, current: string, updated: string, force: boolean, channel: string): Promise<void> {
    ux.action.start(`${this.config.name}: Updating CLI from ${chalk.green(current)} to ${chalk.green(updated)}${channel === 'stable' ? '' : ' (' + chalk.yellow(channel) + ')'}`);
    await ensureClientDir(this.clientRoot);
    const output = path.join(this.clientRoot, updated);
    if (force || !existsSync(output)) {
      await downloadAndExtract(output, manifest, channel, this.config);
    }

    await this.refreshConfig(updated);
    await setChannel(channel, this.config.dataDir);
    await this.createBin(updated);
  }

  private async updateToExistingVersion(current: string, updated: string): Promise<void> {
    ux.action.start(`${this.config.name}: Updating CLI from ${chalk.green(current)} to ${chalk.green(updated)}`);
    await ensureClientDir(this.clientRoot);
    await this.refreshConfig(updated);
    await this.createBin(updated);
  }
}

class HttpError extends Error {
  constructor(public url: string, public statusCode: number) {
    super(`HTTP ${statusCode}: ${url}`);
  }
}

async function httpGet(url: string): Promise<Response> {
  debug(`[${url}] GET`);
  const response = await fetch(url);
  debug(`[${url}] ${response.status}`);
  if (!response.ok) {
    await response.body?.cancel();
    throw new HttpError(url, response.status);
  }

  return response;
}

export async function fetchJson(url: string): Promise<unknown> {
  const response = await httpGet(url);
  return JSON.parse(await response.text());
}

async function ensureClientDir(clientRoot: string): Promise<void> {
  try {
    await mkdir(clientRoot, { recursive: true });
  } catch (error) {
    // For some reason the client directory is sometimes a file. If so, delete it and recreate it
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      await rm(clientRoot, { force: true, recursive: true });
      await mkdir(clientRoot, { recursive: true });
    } else {
      throw error;
    }
  }
}

function notUpdatable(config: Interfaces.Config): boolean {
  // Package managers (the Homebrew formula) set CODIFY_UPDATE_INSTRUCTIONS: they update the CLI, not `codify update`.
  // The tarball's launcher sets the bin path for them too, so the instructions alone mean not updatable.
  const instructions = config.scopedEnvVar('UPDATE_INSTRUCTIONS');
  if (!config.binPath || instructions) {
    if (instructions) {
      ux.warn(instructions);
      // Once the spinner stops, it'll eat this blank line (https://github.com/oclif/core/issues/799)
      ux.stdout();
    }

    return true;
  }

  return false;
}

function s3SubDir(config: Interfaces.Config): string {
  const folder = (config.pjson.oclif.update?.s3 as { folder?: string } | undefined)?.folder ?? '';
  return folder !== '' && !folder.endsWith('/') ? `${folder}/` : folder;
}

function determinePlatform(config: Interfaces.Config): Interfaces.PlatformTypes {
  return config.platform === 'wsl' ? 'linux' : config.platform;
}

function s3VersionIndexKey(config: Interfaces.Config): string {
  return path.join(s3SubDir(config), 'versions', `${config.bin}-${determinePlatform(config)}-${config.arch}-tar-gz.json`);
}

function s3ChannelManifestKey(channel: string, config: Interfaces.Config): string {
  return path.join(s3SubDir(config), 'channels', channel, `${config.bin}-${determinePlatform(config)}-${config.arch}-buildmanifest`);
}

function s3VersionManifestKey(config: Interfaces.Config, version: string, hash: string): string {
  return path.join(s3SubDir(config), 'versions', version, hash, `${config.bin}-v${version}-${hash}-${determinePlatform(config)}-${config.arch}-buildmanifest`);
}

async function fetchManifest(s3Key: string, config: Interfaces.Config): Promise<Manifest> {
  ux.action.status = 'fetching manifest';
  return await fetchJson(config.s3Url(s3Key)) as Manifest;
}

async function fetchChannelManifest(channel: string, config: Interfaces.Config): Promise<Manifest> {
  try {
    return await fetchManifest(s3ChannelManifestKey(channel, config), config);
  } catch (error) {
    if (error instanceof HttpError && error.statusCode === 403) {
      throw new Error(`HTTP 403: Invalid channel ${channel}`);
    }

    throw error;
  }
}

/** When auto updating, wait until the CLI hasn't been used for an hour */
async function waitUntilInactive(cacheDir: string): Promise<void> {
  const lastRun = (await stat(path.join(cacheDir, 'lastrun'))).mtime;
  lastRun.setHours(lastRun.getHours() + 1);
  if (lastRun > new Date()) {
    ux.stdout(`waiting until ${lastRun.toISOString()} to update`);
    await new Promise((resolve) => setTimeout(resolve, 60 * 1000));
    return waitUntilInactive(cacheDir);
  }

  ux.stdout('time to update');
}

async function setChannel(channel: string, dataDir: string): Promise<void> {
  await writeFile(path.join(dataDir, 'channel'), channel, 'utf8');
  // `codify update <channel>` also changes the Channel setting, so the next updates stay on it
  if (Settings.definition('channel')?.options.some((o) => o.value === channel)) {
    Settings.set('channel', channel);
  }
}

async function determineChannel(config: Interfaces.Config, version?: string): Promise<string> {
  ux.action.status = version ? `Determining channel for ${version}` : 'Determining channel';
  return readChannel(config.dataDir);
}

async function downloadAndExtract(output: string, manifest: Manifest, channel: string, config: Interfaces.Config): Promise<void> {
  const { gz, sha256gz, version } = manifest;
  const platform = determinePlatform(config);
  const gzUrl = gz ?? config.s3Url(config.s3Key('versioned', { arch: config.arch, bin: config.bin, channel, ext: 'gz', platform, version }));
  const baseDir = manifest.baseDir ?? config.s3Key('baseDir', { arch: config.arch, bin: config.bin, channel, platform, version });

  debug(`Streaming ${gzUrl} to ${output}`);
  const response = await httpGet(gzUrl);
  const total = Number(response.headers.get('content-length')) || 0;
  const hasher = createHash('sha256');
  let transferred = 0;

  // Hash and count the compressed bytes as they are downloaded
  const download = Readable.fromWeb(response.body as never);
  download.on('data', (chunk: Buffer) => {
    hasher.update(chunk);
    transferred += chunk.length;
    if (ux.action.type === 'spinner') {
      ux.action.status = total
        ? `${fileSize(transferred)}/${fileSize(total)}${transferred === total ? ' - Finishing up...' : ''}`
        : fileSize(transferred);
    }
  });

  const tmp = `${output}.partial.${Math.random().toString().split('.')[1].slice(0, 5)}`;
  debug(`extracting to ${tmp}`);
  try {
    const gunzip = createGunzip();
    download.on('error', (error) => gunzip.destroy(error));
    await extractTar(download.pipe(gunzip), tmp);

    const shasum = hasher.digest('hex');
    if (sha256gz && sha256gz !== shasum) {
      throw new Error(`SHA mismatch: expected ${shasum} to be ${sha256gz}`);
    }

    await rm(output, { force: true, recursive: true });
    debug(`moving ${path.join(tmp, baseDir)} to ${output}`);
    await rename(path.join(tmp, baseDir), output);
    await rm(tmp, { force: true, recursive: true });
    await utimes(output, new Date(), new Date());
    debug('done extracting');
  } catch (error) {
    await rm(tmp, { force: true, recursive: true }).catch(() => {});
    throw error;
  }
}

// Ex: 2.1.0-17ec39d, 2.1.0-beta.3-17ec39d, 2.1.0
const VERSION_DIR = /^\d+\.\d+\.\d+(?:[-.][\w.-]+)?$/;
// downloadAndExtract extracts to <version>.partial.<random>
const PARTIAL_DOWNLOAD = /\.partial\.\d+$/;
// Windows: removeVersion moves a version to <version>.removing.<random> before deleting it
const REMOVING = /\.removing\.\d+$/;

/** Windows refuses to delete or rename files a process has open: EBUSY, EPERM or EACCES */
export function isLockedError(error: unknown): boolean {
  return ['EACCES', 'EBUSY', 'EPERM'].includes((error as NodeJS.ErrnoException | undefined)?.code ?? '');
}

async function retryLocked(action: () => Promise<void>, attempts = 10, delayMs = 300): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await action();
      return;
    } catch (error) {
      if (!isLockedError(error) || attempt >= attempts) throw error;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

/**
 * Removes a version folder. On Windows a version still running (its node.exe, node-pty's .node files) can't be
 * removed: it is renamed first, which fails as a whole while a file in it is in use, so a version is either removed or
 * left complete (to go back to). What a rename moved aside but couldn't delete is removed by the next prune
 * (pruneLeftovers runs once a day).
 */
export async function removeVersion(entry: string, windows: boolean): Promise<void> {
  debug('removing', entry);
  if (!windows) {
    await rm(entry, { force: true, recursive: true });
    return;
  }

  let target = entry;
  if (!REMOVING.test(path.basename(entry))) {
    target = `${entry}.removing.${Math.random().toString().split('.')[1].slice(0, 5)}`;
    try {
      await rename(entry, target);
    } catch (error) {
      if (isLockedError(error)) {
        debug(`${entry} is in use, trying again with the next prune`);
        return;
      }

      throw error;
    }
  }

  try {
    await rm(target, { force: true, maxRetries: 3, recursive: true });
  } catch (error) {
    if (!isLockedError(error)) throw error;
    debug(`${target} is in use, removing the rest with the next prune`);
  }
}

/** Orders version directories (2.1.0-beta.5-85e40ab) by their version. Unparseable names come first. */
function compareVersionDirs(a: string, b: string): number {
  const version = (name: string) => {
    const withoutSha = name.replace(/-[\da-f]{7,40}$/, '');
    return parseVersion(withoutSha) ? withoutSha : undefined;
  };

  const va = version(a);
  const vb = version(b);
  if (!va || !vb) {
    return (va ? 1 : 0) - (vb ? 1 : 0);
  }

  return compareVersions(va, vb);
}

async function ls(dir: string): Promise<Array<{ path: string; stat: Awaited<ReturnType<typeof stat>> }>> {
  const files = await readdir(dir);
  return Promise.all(files.map(async (f) => {
    const p = path.join(dir, f);
    return { path: p, stat: await stat(p) };
  }));
}

function fileSize(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }

  return `${value.toFixed(1)} ${units[unit]}`;
}
