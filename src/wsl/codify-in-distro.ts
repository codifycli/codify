import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { rm } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { VERSION } from '../config.js';
import { compareVersions } from '../utils/semver.js';
import { WslExe } from './wsl-exe.js';

/** Where Codify's releases are (package.json, oclif.update.s3.host) */
const RELEASES_HOST = 'https://releases.codifycli.com';

/** Where the host installs Codify in a distro: per user, so no sudo is needed (the install script uses /usr/local) */
export const DISTRO_INSTALL_DIR = '$HOME/.local/lib/codify';
export const DISTRO_BIN_DIR = '$HOME/.local/bin';
const PATH_LINE = 'export PATH="$HOME/.local/bin:$PATH" # Added by Codify';

export type InstallKind = 'apt' | 'brew' | 'tarball';

export type DistroCodify = {
  /** The distro user's home */
  home: string;
  /** x64 or arm64 (from uname -m) */
  arch: 'arm64' | 'x64';
  /** The codify the relay runs, if any */
  path?: string;
  version?: string;
  kind?: InstallKind;
}

const INFO_MARKER = '__CODIFY_INFO__';

/** Parses the output of the info command (see findCodify) */
export function parseDistroInfo(output: string): DistroCodify | undefined {
  const index = output.indexOf(INFO_MARKER);
  if (index === -1) return undefined;

  const values = new Map<string, string>();
  for (const line of output.slice(index + INFO_MARKER.length).split(/\r?\n/)) {
    const separator = line.indexOf('=');
    if (separator > 0) values.set(line.slice(0, separator).trim(), line.slice(separator + 1).trim());
  }

  const home = values.get('home');
  if (!home) return undefined;

  const machine = values.get('arch') ?? '';
  const codifyPath = values.get('path') || undefined;
  // `codify --version`: codify/1.2.3 linux-x64 node-v22.12.0
  const version = /codify\/(\S+)/.exec(values.get('version') ?? '')?.[1];

  return {
    arch: machine.startsWith('aarch') || machine === 'arm64' ? 'arm64' : 'x64',
    home,
    kind: codifyPath ? installKind(codifyPath) : undefined,
    path: codifyPath,
    version,
  };
}

/** apt's /usr/bin/codify and Homebrew's can't update themselves (`notUpdatable`) */
export function installKind(codifyPath: string): InstallKind {
  if (codifyPath === '/usr/bin/codify') return 'apt';
  if (codifyPath.includes('linuxbrew') || codifyPath.includes('/Cellar/')) return 'brew';
  return 'tarball';
}

/** Looks for codify in the distro the way a login shell of the user finds it (`command -v codify`) */
export async function findCodify(distro: string): Promise<DistroCodify> {
  const script = [
    `echo ${INFO_MARKER}`,
    'echo "home=$HOME"',
    'echo "arch=$(uname -m)"',
    // Ours first: it may be there without being on the PATH yet (a shell started before the rc file was changed)
    `p="${DISTRO_BIN_DIR}/codify"; [ -x "$p" ] || p=$(command -v codify)`,
    '[ -n "$p" ] && echo "path=$p" && echo "version=$("$p" --version 2>/dev/null | head -n 1)"',
    'true',
  ].join('; ');
  const result = await WslExe.run(['-d', distro, '-e', 'sh', '-lc', script], { timeoutMs: 120_000 });
  const info = parseDistroInfo(result.stdout);
  if (!info) {
    throw new Error(`Codify couldn't read the WSL distro ${distro}: ${(result.stderr || result.stdout).trim() || `wsl.exe exited with ${result.code}`}`);
  }

  return info;
}

/** The newest build of a channel for Linux (`channels/<channel>/codify-linux-<arch>-buildmanifest`) */
export async function fetchLinuxBuild(channel: string, arch: 'arm64' | 'x64'): Promise<{ sha256?: string; url: string; version: string }> {
  const manifestUrl = `${RELEASES_HOST}/channels/${channel}/codify-linux-${arch}-buildmanifest`;
  const response = await fetch(manifestUrl);
  if (!response.ok) {
    throw new Error(`Couldn't find Codify for Linux ${arch} on the ${channel} channel (HTTP ${response.status}).`);
  }

  const manifest = await response.json() as { gz?: string; sha256gz?: string; version: string };
  return {
    sha256: manifest.sha256gz,
    url: manifest.gz ?? `${RELEASES_HOST}/channels/${channel}/codify-linux-${arch}.tar.gz`,
    version: manifest.version,
  };
}

/** The distro's file system from Windows (`\\wsl.localhost\<distro>\...`, `\\wsl$\` before Windows 11) */
export function distroUncPath(distro: string, linuxPath: string, share = 'wsl.localhost'): string {
  return `\\\\${share}\\${distro}${linuxPath.replaceAll('/', '\\')}`;
}

async function download(url: string, destination: string, sha256?: string): Promise<void> {
  const response = await fetch(url);
  if (!response.ok || !response.body) {
    throw new Error(`Couldn't download ${url} (HTTP ${response.status}).`);
  }

  const hash = createHash('sha256');
  const body = Readable.fromWeb(response.body as never);
  body.on('data', (chunk: Buffer) => hash.update(chunk));
  await pipeline(body, createWriteStream(destination));

  if (sha256 && hash.digest('hex') !== sha256) {
    await rm(destination, { force: true });
    throw new Error(`The download of ${url} is damaged (its checksum doesn't match). Try again.`);
  }
}

/**
 * Installs Codify in the distro without sudo or curl there: the host downloads the Linux tarball of its channel into
 * the user's home through `\\wsl.localhost\<distro>\`, then unpacks it in the distro into ~/.local/lib/codify, links
 * ~/.local/bin/codify and adds ~/.local/bin to the PATH of bash (and zsh when the user has a ~/.zshrc).
 */
export async function installCodify(distro: string, info: DistroCodify, channel: string): Promise<DistroCodify> {
  const build = await fetchLinuxBuild(channel, info.arch);
  const archiveName = `.codify-install-${randomUUID()}.tar.gz`;
  const linuxArchive = `${info.home}/${archiveName}`;

  let written = false;
  let lastError: unknown;
  for (const share of ['wsl.localhost', 'wsl$']) {
    try {
      // eslint-disable-next-line no-await-in-loop
      await download(build.url, distroUncPath(distro, linuxArchive, share), build.sha256);
      written = true;
      break;
    } catch (error) {
      lastError = error;
    }
  }

  if (!written) {
    throw new Error(`Couldn't copy Codify into the WSL distro ${distro}: ${(lastError as Error)?.message}`);
  }

  const script = [
    'set -e',
    `mkdir -p "$HOME/.local/lib" "${DISTRO_BIN_DIR}"`,
    `rm -rf "${DISTRO_INSTALL_DIR}"`,
    'tar -xzf "$1" -C "$HOME/.local/lib"',
    'rm -f "$1"',
    // The bundled node doesn't run everywhere (musl): fall back to the distro's (like the install script)
    `"${DISTRO_INSTALL_DIR}/bin/node" -v >/dev/null 2>&1 || rm -f "${DISTRO_INSTALL_DIR}/bin/node"`,
    `ln -sf "${DISTRO_INSTALL_DIR}/bin/codify" "${DISTRO_BIN_DIR}/codify"`,
    `for rc in "$HOME/.bashrc" "$HOME/.zshrc"; do`,
    `  if [ "$rc" = "$HOME/.bashrc" ] || [ -f "$rc" ]; then grep -qs '# Added by Codify' "$rc" || printf '\\n%s\\n' '${PATH_LINE}' >> "$rc"; fi`,
    'done',
  ].join('\n');

  const result = await WslExe.run(['-d', distro, '-e', 'sh', '-c', script, 'sh', linuxArchive], { timeoutMs: 300_000 });
  if (result.code !== 0) {
    throw new Error(`Couldn't install Codify in the WSL distro ${distro}: ${(result.stderr || result.stdout).trim()}`);
  }

  return { ...info, kind: 'tarball', path: `${info.home}/.local/bin/codify`, version: build.version };
}

/** Runs `codify update` in the distro (tarball installs): on its own channel, or switching it to `channel` */
export async function updateCodify(distro: string, info: DistroCodify, channel?: string): Promise<void> {
  const result = await WslExe.run(['-d', distro, '-e', 'sh', '-lc', `"${info.path}" update${channel ? ` ${channel}` : ''}`], { timeoutMs: 600_000 });
  if (result.code !== 0) {
    throw new Error(`Couldn't update Codify in the WSL distro ${distro}: ${(result.stderr || result.stdout).trim()}`);
  }
}

/** The command that updates an install apt or Homebrew manages, and how to run it from the host */
export function managedUpdateCommand(kind: 'apt' | 'brew'): { args: string[]; shown: string } {
  return kind === 'apt'
    // As root through wsl.exe: no sudo password needed
    ? { args: ['-u', 'root', '-e', 'sh', '-c', 'apt-get update -qq && apt-get install -y --only-upgrade codify'], shown: 'sudo apt-get install --only-upgrade codify' }
    : { args: ['-e', 'sh', '-lc', 'brew upgrade codify'], shown: 'brew upgrade codify' };
}

/** The WSL install must be at least the host's version (docs/windows-support.md, "Versions") */
export function needsUpdate(installed: string | undefined, host = VERSION): boolean {
  if (!installed) return true;
  try {
    return compareVersions(installed, host) < 0;
  } catch {
    return false;
  }
}
