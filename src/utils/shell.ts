import * as pty from 'node-pty';
import cp from 'node:child_process';
import util from 'node:util';
import os from 'node:os';
import { stripVTControlCharacters as stripAnsi } from 'node:util';

import { SHELL_VALIDATION_TIMEOUT_MS, ShellValidationError } from '../common/errors.js';
import { OsUtils, type Shell } from './os-utils.js';
import { CODIFY_SHELL_ENV } from './shell-env.js';

const exec = util.promisify(cp.exec);

// One definition of the shell detection, shared with OsUtils
export { Shell } from './os-utils.js';

/**
 * How Codify starts Windows PowerShell 5.1 (installed on every Windows 10 and 11, unlike PowerShell 7): without the
 * user's profile (it can print or prompt), never waiting for input, and allowed to run scripts whatever the machine's
 * execution policy is. The command follows as `-Command` or `-EncodedCommand`.
 */
export const POWERSHELL = 'powershell.exe';
export const POWERSHELL_ARGS = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass'];

/** `-EncodedCommand` takes the script as base64 of its UTF-16LE bytes: no quoting rules to get wrong */
export function encodePowerShell(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64');
}

export const ShellUtils = {
  getShell(): Shell | undefined {
    return OsUtils.getShell();
  },

  getDefaultShell(): string {
    if (OsUtils.isWindows()) {
      return POWERSHELL;
    }

    return process.env.SHELL!;
  },

  /** The program and arguments that run `command` in the default shell (`$SHELL -c`, PowerShell on Windows) */
  shellCommand(command: string): [string, string[]] {
    if (OsUtils.isWindows()) {
      return [POWERSHELL, [...POWERSHELL_ARGS, '-EncodedCommand', encodePowerShell(command)]];
    }

    return [ShellUtils.getDefaultShell(), ['-c', command]];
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

  /** Fails when the shell prints anything on startup, or waits for input (see checkShell) */
  async validateShell(): Promise<void> {
    const { startupOutput } = await ShellUtils.checkShell();
    if (startupOutput !== null) {
      throw new ShellValidationError(false, startupOutput, ShellUtils.getShellRcFiles());
    }
  },

  /**
   * Starts the user's interactive shell like plugins do. Throws ShellValidationError when it doesn't finish (it waits
   * for input); resolves what it printed on startup (null: nothing). Plugins built with plugin-core >= 3.1 drop that
   * output from their commands' output, so it only matters for older ones (PluginManager.ignoresShellStartupOutput).
   */
  async checkShell(): Promise<{ startupOutput: null | string }> {
    const SENTINEL = 'CODIFY_SHELL_CHECK_OK';
    const shell = ShellUtils.getDefaultShell();
    const output: string[] = [];
    // Windows: PowerShell starts without the profile (POWERSHELL_ARGS), so this only checks it starts and doesn't prompt
    const windows = OsUtils.isWindows();
    const args = windows
      ? [...POWERSHELL_ARGS, '-Command', `Write-Output '${SENTINEL}'`]
      : ['-i', '-c', `echo '${SENTINEL}'`];

    return new Promise<{ startupOutput: null | string }>((resolve, reject) => {
      const mPty = pty.spawn(shell, args, {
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
        // The console host draws its own escape sequences and titles: what matters is that the command ran
        if (windows) {
          resolve({ startupOutput: captured.includes(SENTINEL) ? null : captured || null });
          return;
        }

        const lines = captured
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean)
          .filter((l) => !l.includes(`echo '${SENTINEL}'`) && l !== SENTINEL);

        resolve({ startupOutput: lines.length === 0 ? null : lines.join('\n') });
      });
    });
  },
}
