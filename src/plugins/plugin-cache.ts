import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { createDebug } from '../utils/debug.js';
import { compareVersions, latestVersion, parseVersion } from '../utils/semver.js';

const debug = createDebug('codify:plugin-cache');

export const PLUGIN_CACHE_DIR = path.resolve(os.homedir(), '.codify/plugins');
// Newest versions of each plugin that are always kept (the latest and the one before, to go back to). The latest
// release is kept too.
export const KEEP_NEWEST = 2;
// Older versions used recently are kept as well (ex: a project that pins a version)
export const KEEP_USED_FOR_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Downloaded plugins: `~/.codify/plugins/<name>/<version>/index.js`. A new version is downloaded whenever one is
 * published, so old versions are removed after a download and after a CLI update.
 */
export const PluginCache = {
  /** Marks a version as used, so that it is kept for a while even if it isn't one of the newest */
  async markUsed(name: string, version: string, cacheDir = PLUGIN_CACHE_DIR): Promise<void> {
    const now = new Date();
    await fs.utimes(path.join(cacheDir, name, version), now, now).catch(() => {});
  },

  /**
   * Removes the versions of every plugin except the newest ones, the ones used in the last 7 days and `keep`. Only
   * removes directories named like a version. Never fails: cleaning up is only a convenience.
   */
  async prune(options: { cacheDir?: string; keep?: Record<string, string[]>; now?: number } = {}): Promise<string[]> {
    const { cacheDir = PLUGIN_CACHE_DIR, keep = {}, now = Date.now() } = options;
    const removed: string[] = [];

    let plugins: string[];
    try {
      plugins = await fs.readdir(cacheDir);
    } catch {
      return removed;
    }

    for (const name of plugins) {
      const pluginDir = path.join(cacheDir, name);
      try {
        const versions = (await fs.readdir(pluginDir)).filter((v) => parseVersion(v) !== null);
        const newest = new Set([...versions].sort((a, b) => compareVersions(b, a)).slice(0, KEEP_NEWEST));
        // The latest release is what "latest" resolves to offline, even when newer betas exist
        const latest = latestVersion(versions);
        if (latest) newest.add(versions.find((v) => parseVersion(v)?.version === latest) ?? latest);

        for (const version of versions) {
          if (newest.has(version) || keep[name]?.includes(version)) {
            continue;
          }

          const versionDir = path.join(pluginDir, version);
          const stats = await fs.stat(versionDir);
          if (!stats.isDirectory() || now - stats.mtimeMs < KEEP_USED_FOR_MS) {
            continue;
          }

          await fs.rm(versionDir, { force: true, recursive: true });
          removed.push(`${name}@${version}`);
        }
      } catch (error) {
        debug(`Could not clean up the plugin ${name}: ${(error as Error).message}`);
      }
    }

    if (removed.length > 0) {
      debug(`Removed old plugins: ${removed.join(', ')}`);
    }

    return removed;
  },
};
