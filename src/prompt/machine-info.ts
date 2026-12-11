import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { OS } from '@codifycli/schemas';

/**
 * What the agent knows about the machine without asking: sent in every chat request (`machine` in the body) and added
 * to the agent's instructions, so it doesn't ask which OS the user runs or look it up with a tool.
 */
export interface MachineInfo {
  /** 'macOS' or 'linux' (the values of a resource's `os` field) */
  os: string;
  /** macOS version (15.1) or the Linux distribution's name and version (Ubuntu 24.04.1 LTS) */
  version?: string;
  /** Linux distribution id from os-release (ubuntu, fedora, ...) */
  distro?: string;
  /** arm64 or x64 */
  arch: string;
  /** The user's login shell (zsh, bash, fish, ...) */
  shell?: string;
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
