import { LinuxDistro } from '@codifycli/schemas';
import * as pty from 'node-pty';
import cp from 'node:child_process';
import * as fs from 'node:fs/promises';
import util from 'node:util';
import os from 'node:os';
import { stripVTControlCharacters as stripAnsi } from 'node:util';

import { SHELL_VALIDATION_TIMEOUT_MS, ShellValidationError } from '../common/errors.js';
import { OsUtils, type Shell } from './os-utils.js';
import { CODIFY_SHELL_ENV } from './shell-env.js';

const exec = util.promisify(cp.exec);

// One definition of the shell detection, shared with OsUtils
export { Shell } from './os-utils.js';

export const ShellUtils = {
  getShell(): Shell | undefined {
    return OsUtils.getShell();
  },

  getDefaultShell(): string {
    return process.env.SHELL!;
  },

  getPrimaryShellRc(): string {
    return this.getShellRcFiles()[0];
  },

  getShellRcFiles(): string[] {
    return OsUtils.getShellRcFiles();
  },

  isMacOS(): boolean {
    return os.platform() === 'darwin';
  },

  isLinux(): boolean {
    return os.platform() === 'linux';
  },

  async validateShell(): Promise<void> {
    const SENTINEL = 'CODIFY_SHELL_CHECK_OK';
    const shell = ShellUtils.getDefaultShell();
    const output: string[] = [];

    await new Promise<void>((resolve, reject) => {
      const mPty = pty.spawn(shell, ['-i', '-c', `echo '${SENTINEL}'`], {
        cols: 80,
        rows: 24,
        env: { ...process.env as Record<string, string>, ...CODIFY_SHELL_ENV, TERM_PROGRAM: 'codify' },
      });

      mPty.onData((data) => output.push(data));

      const timer = setTimeout(() => {
        mPty.kill();
        const captured = stripAnsi(output.join('').trim());
        reject(new ShellValidationError(true, captured, ShellUtils.getShellRcFiles()));
      }, SHELL_VALIDATION_TIMEOUT_MS);

      mPty.onExit(() => {
        clearTimeout(timer);
        const captured = stripAnsi(output.join('').trim());

        const lines = captured
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean)
          .filter((l) => !l.includes(`echo '${SENTINEL}'`) && l !== SENTINEL);

        const matchesSentinel = lines.length === 0;
        if (!matchesSentinel) {
          reject(new ShellValidationError(false, lines.join('\n'), ShellUtils.getShellRcFiles()));
        } else {
          resolve();
        }
      });
    });
  },

  async getLinuxDistro(): Promise<LinuxDistro | undefined> {
    for (const candidate of ['/etc/os-release', '/usr/lib/os-release']) {
      let osRelease: string;
      try {
        osRelease = await fs.readFile(candidate, 'utf8');
      } catch {
        continue;
      }
      for (const line of osRelease.split('\n')) {
        if (line.startsWith('ID=')) {
          const distroId = line.slice(3).trim().replaceAll('"', '');
          return Object.values(LinuxDistro).includes(distroId as LinuxDistro) ? distroId as LinuxDistro : undefined;
        }
      }
    }

    return undefined;
  },
}
