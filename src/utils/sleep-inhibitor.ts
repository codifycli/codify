import { type ChildProcess, spawn } from 'node:child_process';

import { OsUtils } from './os-utils.js';
import { encodePowerShell, POWERSHELL, POWERSHELL_ARGS } from './shell.js';

/**
 * Windows: SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED) keeps the system awake while the thread that
 * called it lives, so PowerShell calls it and then waits for this process to exit (Wait-Process), like caffeinate -w.
 */
export function windowsKeepAwakeScript(pid: number): string {
  return [
    'Add-Type -Namespace Codify -Name Power -MemberDefinition \'[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint esFlags);\'',
    '[void][Codify.Power]::SetThreadExecutionState([uint32]2147483649)',
    `Wait-Process -Id ${pid} -ErrorAction SilentlyContinue`,
  ].join('\n');
}

/**
 * Keeps the machine awake while an apply or destroy runs.
 *
 * The helper watches this process and exits when it does (caffeinate -w, tail --pid, Wait-Process), so nothing listens for signals
 * here. A SIGINT listener turns off Node's default exit on Ctrl+C, and in long-lived processes (`codify prompt`) one
 * left over from an apply made Ctrl+C do nothing for the rest of the session.
 */
export class SleepInhibitor {
  private readonly child: ChildProcess;
  private readonly onExit = () => {
    this.stop();
  };

  private constructor(child: ChildProcess) {
    this.child = child;
    // Stop it right away on a normal exit instead of waiting for the helper to notice
    process.once('exit', this.onExit);
  }

  static start(): SleepInhibitor | null {
    let child: ChildProcess;
    const pid = String(process.pid);

    if (OsUtils.isMacOS()) {
      child = spawn('caffeinate', ['-i', '-w', pid], { stdio: 'ignore', detached: false });
    } else if (OsUtils.isLinux()) {
      child = spawn(
        'systemd-inhibit',
        ['--what=sleep', '--why=Codify apply in progress', '--mode=block', 'tail', `--pid=${pid}`, '-f', '/dev/null'],
        { stdio: 'ignore', detached: false }
      );
    } else if (OsUtils.isWindows()) {
      child = spawn(
        POWERSHELL,
        [...POWERSHELL_ARGS, '-EncodedCommand', encodePowerShell(windowsKeepAwakeScript(process.pid))],
        { stdio: 'ignore', detached: false, windowsHide: true }
      );
    } else {
      return null;
    }

    // A missing helper (no systemd-inhibit) emits 'error': keeping awake is best effort
    child.on('error', () => undefined);
    child.unref();

    return new SleepInhibitor(child);
  }

  stop(): void {
    process.off('exit', this.onExit);
    if (!this.child.killed) {
      this.child.kill();
    }
  }
}
