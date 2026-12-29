import { spawn } from 'node:child_process';

import { type OsRelease, parseOsRelease } from '../utils/os-utils.js';

export type WslExecResult = { code: number; stderr: string; stdout: string };

/** Runs wsl.exe with arguments. Injectable for tests (WslExe.use) */
export type WslExec = (args: string[], options?: { timeoutMs?: number }) => Promise<WslExecResult>;

/**
 * wsl.exe prints its own messages (the distro list, errors) in UTF-16LE unless WSL_UTF8=1, which older versions
 * ignore; what commands in a distro print is UTF-8. Both are decoded here: UTF-16LE is recognized by its byte order mark
 * or by the zero bytes of ASCII text.
 */
export function decodeWslOutput(buffer: Buffer): string {
  if (buffer.length >= 2 && buffer[0] === 0xFF && buffer[1] === 0xFE) {
    return buffer.subarray(2).toString('utf16le');
  }

  const sample = buffer.subarray(0, Math.min(buffer.length, 200));
  let zeros = 0;
  for (let i = 1; i < sample.length; i += 2) {
    if (sample[i] === 0) zeros++;
  }

  if (sample.length >= 4 && zeros >= sample.length / 4) {
    return buffer.toString('utf16le');
  }

  return buffer.toString('utf8');
}

const realExec: WslExec = (args, options = {}) => new Promise((resolve) => {
  const child = spawn('wsl.exe', args, {
    env: { ...process.env, WSL_UTF8: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  child.stdout.on('data', (data: Buffer) => stdout.push(data));
  child.stderr.on('data', (data: Buffer) => stderr.push(data));

  const timer = options.timeoutMs ? setTimeout(() => child.kill(), options.timeoutMs) : undefined;
  child.on('error', (error) => {
    clearTimeout(timer);
    resolve({ code: -1, stderr: error.message, stdout: '' });
  });
  child.on('close', (code) => {
    clearTimeout(timer);
    resolve({
      code: code ?? -1,
      stderr: decodeWslOutput(Buffer.concat(stderr)),
      stdout: decodeWslOutput(Buffer.concat(stdout)),
    });
  });
});

let exec: WslExec = realExec;

export const WslExe = {
  run(args: string[], options?: { timeoutMs?: number }): Promise<WslExecResult> {
    return exec(args, options);
  },

  /** Replace wsl.exe (tests). Undefined restores it. */
  use(fake: undefined | WslExec): void {
    exec = fake ?? realExec;
  },
};

export type WslDistroEntry = {
  name: string;
  state: string;
  /** 1 or 2 */
  version: number;
  isDefault: boolean;
}

/**
 * Parses `wsl --list --verbose`:
 *
 * ```
 *   NAME              STATE           VERSION
 * * Ubuntu            Running         2
 *   docker-desktop    Stopped         2
 * ```
 *
 * The header is translated on non-English systems, so rows are recognized by their shape. Distro names have no spaces.
 */
export function parseWslList(text: string): WslDistroEntry[] {
  const entries: WslDistroEntry[] = [];
  for (const rawLine of text.replaceAll('\0', '').split(/\r?\n/)) {
    const match = /^\s*(\*)?\s*(\S+)\s+(\S+)\s+([12])\s*$/.exec(rawLine);
    if (match) {
      entries.push({ isDefault: match[1] === '*', name: match[2], state: match[3], version: Number(match[4]) });
    }
  }

  return entries;
}

/** The distros WSL has. Empty when WSL isn't installed or has none (wsl.exe fails then) */
export async function listDistros(): Promise<WslDistroEntry[]> {
  const result = await WslExe.run(['--list', '--verbose'], { timeoutMs: 30_000 });
  return result.code === 0 ? parseWslList(result.stdout) : [];
}

const BASH_MARKER = '__CODIFY_BASH__';

export type DistroProbe = {
  osRelease?: OsRelease;
  /** The os-release text (PRETTY_NAME and the rest), for messages */
  prettyName?: string;
  hasBash: boolean;
}

/** Parses the output of the probe command: the distro's os-release, then the marker, then `command -v bash` */
export function parseProbe(output: string): DistroProbe {
  const index = output.indexOf(BASH_MARKER);
  const osReleaseText = index === -1 ? output : output.slice(0, index);
  const bash = index === -1 ? '' : output.slice(index + BASH_MARKER.length).trim();
  const osRelease = parseOsRelease(osReleaseText);
  const prettyName = /^PRETTY_NAME=["']?(.*?)["']?\s*$/m.exec(osReleaseText)?.[1];

  return {
    hasBash: bash !== '',
    osRelease: osRelease.id ? osRelease : undefined,
    prettyName,
  };
}

/** Reads a distro's os-release and looks for bash (starts the distro if it is stopped) */
export async function probeDistro(name: string): Promise<DistroProbe | undefined> {
  const result = await WslExe.run(
    ['-d', name, '-e', 'sh', '-c', `cat /etc/os-release 2>/dev/null; echo ${BASH_MARKER}; command -v bash`],
    { timeoutMs: 60_000 },
  );
  return result.code === 0 || result.stdout.includes(BASH_MARKER) ? parseProbe(result.stdout) : undefined;
}
