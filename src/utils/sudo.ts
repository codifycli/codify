import { execFile, spawn } from 'node:child_process';
import util from 'node:util';

import { OsUtils } from './os-utils.js';
import { ShellUtils } from './shell.js';

const execFileAsync = util.promisify(execFile);

function spawnWithInput(command: string, args: string[], input?: string): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: ['pipe', 'ignore', 'ignore'] });
    child.on('error', () => resolve(false));
    child.on('close', (code) => resolve(code === 0));
    // An empty password is still a password (accounts without one, PAM nullok): send the empty line
    if (input === undefined) {
      child.stdin.end();
    } else {
      child.stdin.end(input + '\n');
    }
  });
}

let passwordless: Promise<boolean> | undefined;
// Windows hosts: the sudo password asked there is the WSL distro's, checked by its relay
let remoteValidator: ((password?: string) => Promise<boolean>) | undefined;

export const SudoUtils = {
  /** The CLI runs as root: commands that need root run directly, without sudo (which may not even be installed). */
  isRoot(): boolean {
    return process.getuid?.() === 0;
  },

  /**
   * Whether root commands can run without asking for a password: the CLI runs as root (ex: a root user without a
   * password, containers), or sudo doesn't need one (NOPASSWD in sudoers, common on cloud VMs). `-k` ignores the
   * cached credentials so a recent `sudo` in the user's terminal doesn't count. Checked once per process.
   */
  isPasswordless(): Promise<boolean> {
    // Windows has no sudo (Windows 11's own `sudo` opens a UAC prompt): root commands go to the elevated helper
    if (OsUtils.isWindows()) {
      return Promise.resolve(false);
    }

    passwordless ??= SudoUtils.isRoot()
      ? Promise.resolve(true)
      : execFileAsync('sudo', ['-n', '-k', 'true'], { timeout: 10_000 }).then(() => true, () => false);
    return passwordless;
  },

  /**
   * Where sudo passwords are checked when it isn't this machine: on Windows the only sudo password is the one of the
   * WSL distro, checked by the relay (`sudo -Skv` in the distro). Undefined removes it.
   */
  useRemoteValidator(validator: ((password?: string) => Promise<boolean>) | undefined): void {
    remoteValidator = validator;
  },

  async validate(password?: string): Promise<boolean> {
    if (OsUtils.isWindows()) {
      return remoteValidator ? remoteValidator(password).catch(() => false) : false;
    }

    try {
      if (OsUtils.isMacOS()) {
        // Sudo with -SNv will not prompt if within sudo cache timeout. Mac OS uses -SNv instead of -Snv
        return await spawnWithInput('sudo', ['-SNv'], password);
      }

      // Sudo with -Skv will not prompt if within sudo cache timeout
      const shell = ShellUtils.getDefaultShell();
      return await spawnWithInput(shell, ['-c', 'sudo -Skv'], password);
    } catch {
      return false;
    }
  },

  async invalidate(): Promise<void> {
    if (OsUtils.isWindows()) {
      return;
    }

    try {
      await execFileAsync('sudo', ['-k']);
    } catch { /* sudo -k never fails meaningfully */ }
  },

  /** For tests */
  resetPasswordlessCheck(): void {
    passwordless = undefined;
  },
};
