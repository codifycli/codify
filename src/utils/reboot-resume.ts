import { spawnSync } from 'node:child_process';

import { encodePowerShell } from './shell.js';

/** Windows runs each value of this key once at the next login, then removes it */
export const RUN_ONCE_KEY = String.raw`HKCU\Software\Microsoft\Windows\CurrentVersion\RunOnce`;
export const RUN_ONCE_VALUE = 'CodifyResume';

/** A PowerShell single quoted string */
function quote(value: string): string {
  return `'${value.replaceAll('\'', '\'\'')}'`;
}

/**
 * Variables that change what the run uses (beta plugins, another API): the terminal opened after the restart doesn't
 * have them, so the resumed run would plan with other plugins
 */
const CARRIED_ENV = ['CODIFY_BETA', 'CODIFY_API_URL'];

function carriedEnv(env: NodeJS.ProcessEnv): Array<[string, string]> {
  return CARRIED_ENV.flatMap((name) => (env[name] ? [[name, env[name] as string] as [string, string]] : []));
}

/**
 * The command line that opens a terminal in `cwd` running Codify again with the same arguments: the launcher
 * (CODIFY_BINPATH) when installed, else the node and entry script this process runs with. Encoded so that the registry
 * value has no quoting to get wrong.
 */
export function resumeCommandLine(
  // codify resume: runs the saved run again (LastRun) with its folder and variables
  args: string[] = ['resume'],
  cwd = process.cwd(),
  command: string[] = process.env.CODIFY_BINPATH ? [process.env.CODIFY_BINPATH] : [process.execPath, process.argv[1]],
  env: NodeJS.ProcessEnv = process.env,
): string {
  const script = [
    ...carriedEnv(env).map(([name, value]) => `$env:${name} = ${quote(value)}`),
    `Set-Location -LiteralPath ${quote(cwd)}`,
    `& ${[...command, ...args].map((a) => quote(a)).join(' ')}`,
  ].join('; ');
  return `powershell.exe -NoExit -EncodedCommand ${encodePowerShell(script)}`;
}

export const RebootResume = {
  /** Opens a terminal with the same command after the next login (Windows). Returns whether it was added. */
  schedule(commandLine = resumeCommandLine()): boolean {
    if (process.platform !== 'win32') return false;
    const result = spawnSync('reg', ['add', RUN_ONCE_KEY, '/v', RUN_ONCE_VALUE, '/t', 'REG_SZ', '/d', commandLine, '/f'], {
      stdio: 'ignore',
      windowsHide: true,
    });
    return result.status === 0;
  },

  /** The user ran the command by hand before restarting (or after): the scheduled one isn't needed anymore */
  cancel(): void {
    if (process.platform !== 'win32') return;
    spawnSync('reg', ['delete', RUN_ONCE_KEY, '/v', RUN_ONCE_VALUE, '/f'], { stdio: 'ignore', windowsHide: true });
  },
};

/** What the user is told when a resource asked for a restart */
export function rebootMessage(reboot: { notApplied: string[]; reason?: string; resourceType?: string }): string {
  const why = reboot.reason ? ` ${reboot.reason.replace(/\.?$/, '.')}` : '';
  const rest = reboot.notApplied.length > 0
    ? ` ${reboot.notApplied.length} ${reboot.notApplied.length === 1 ? 'resource was' : 'resources were'} not applied yet: restart, then run codify resume to apply ${reboot.notApplied.length === 1 ? 'it' : 'them'}.`
    : ' Restart, then run codify resume to finish.';
  return `${reboot.resourceType ?? 'A resource'} needs a restart.${why}${rest}`;
}
