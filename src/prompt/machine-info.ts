import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { OS } from '@codifycli/schemas';

import { windowsVersion } from '../utils/os-utils.js';
import { selectDistro } from '../wsl/distro-selection.js';
import { listDistros, probeDistro } from '../wsl/wsl-exe.js';

/**
 * What the agent knows about the machine without asking: sent in every chat request (`machine` in the body) and added
 * to the agent's instructions, so it doesn't ask which OS the user runs or look it up with a tool.
 */
export interface MachineInfo {
  /** 'macOS', 'linux' or 'windows' (the values of a resource's `os` field) */
  os: string;
  /** macOS version (15.1), the Linux distribution's name and version (Ubuntu 24.04.1 LTS) or Windows 11 (10.0.22631) */
  version?: string;
  /** Linux distribution id from os-release (ubuntu, fedora, ...) */
  distro?: string;
  /** arm64 or x64 */
  arch: string;
  /** The user's login shell (zsh, bash, fish, ...), powershell on Windows (where Codify runs commands) */
  shell?: string;
  /** Windows: whether WSL has a distribution */
  wslInstalled?: boolean;
  /** Windows: the WSL distribution Codify would use for Linux resources (src/wsl/distro-selection.ts), if one exists */
  wslDistro?: string;
}

let cached: Promise<MachineInfo> | undefined;

/** Computed once per process: the answer doesn't change during a chat. */
export function getMachineInfo(): Promise<MachineInfo> {
  cached ??= readMachineInfo();
  return cached;
}

export async function readMachineInfo(): Promise<MachineInfo> {
  const type = os.type();
  const shell = process.env.SHELL ? path.basename(process.env.SHELL) : undefined;
  const base = { arch: os.arch(), ...(shell ? { shell } : {}) };

  if (type === OS.Darwin) {
    const version = await macOSVersion();
    return { os: 'macOS', ...(version ? { version } : {}), ...base };
  }

  if (type === OS.Windows) {
    const { name, release } = windowsVersion();
    return { os: 'windows', version: `${name} (${release})`, arch: os.arch(), shell: 'powershell', ...(await wslInfo()) };
  }

  if (type === OS.Linux) {
    const release = await osRelease();
    return {
      os: 'linux',
      ...(release.PRETTY_NAME ? { version: release.PRETTY_NAME } : {}),
      ...(release.ID ? { distro: release.ID } : {}),
      ...base,
    };
  }

  return { os: type, ...base };
}

/** Windows: WSL and the distro Codify would pick. Bounded: probing a stopped distro starts it */
export async function wslInfo(timeoutMs = 15_000): Promise<Pick<MachineInfo, 'wslDistro' | 'wslInstalled'>> {
  const read = (async () => {
    const distros = await listDistros();
    if (distros.length === 0) return { wslInstalled: false };
    const selection = await selectDistro({ distros, probe: probeDistro }).catch(() => undefined);
    return { wslInstalled: true, ...(selection?.exists ? { wslDistro: selection.distro } : {}) };
  })();
  const timeout = new Promise<Pick<MachineInfo, 'wslDistro' | 'wslInstalled'>>((resolve) => {
    setTimeout(() => resolve({}), timeoutMs).unref();
  });
  return Promise.race([read.catch(() => ({})), timeout]);
}

function macOSVersion(): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile('sw_vers', ['-productVersion'], { timeout: 2000 }, (error, stdout) => {
      resolve(error ? undefined : stdout.trim() || undefined);
    });
  });
}

export async function osRelease(files = ['/etc/os-release', '/usr/lib/os-release']): Promise<Record<string, string>> {
  for (const file of files) {
    let contents: string;
    try {
      contents = await fs.readFile(file, 'utf8');
    } catch {
      continue;
    }

    return parseOsRelease(contents);
  }

  return {};
}

export function parseOsRelease(contents: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const line of contents.split('\n')) {
    const match = /^([A-Z_]+)=(.*)$/.exec(line.trim());
    if (match) {
      result[match[1]] = match[2].replace(/^(["'])(.*)\1$/, '$2');
    }
  }

  return result;
}
