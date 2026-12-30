import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { completionCacheDir, listPaths, type ListsStatus, refreshLists } from './lists.js';
import { powerShellProfiles } from '../utils/os-utils.js';
import { bashScript, type CompletionCommand, fishScript, powershellScript, scriptVersion, zshScript } from './scripts.js';

const execFileAsync = promisify(execFile);

export const COMPLETION_SHELLS = ['bash', 'fish', 'powershell', 'zsh'] as const;
export type CompletionShell = typeof COMPLETION_SHELLS[number];

const BLOCK_START = '# >>> codify completion >>>';
const BLOCK_END = '# <<< codify completion <<<';

/** The shell a path names (`/bin/zsh`, `-zsh` for a login shell), if Codify can complete in it. pwsh is PowerShell 7. */
export function completionShell(name: string | undefined  ): CompletionShell | undefined {
  const base = path.basename((name ?? '').trim()).replace(/^-/, '').replace(/\.exe$/i, '').toLowerCase();
  if (base === 'pwsh') return 'powershell';
  return (COMPLETION_SHELLS as readonly string[]).includes(base) ? base as CompletionShell : undefined;
}

/** The user's login shell (`$SHELL`), by name: zsh, bash, fish, nu... */
export function loginShellName(): string | undefined {
  return process.env.SHELL ? path.basename(process.env.SHELL) : undefined;
}

const SHELL_NAMES = new Set(['ash', 'bash', 'csh', 'dash', 'elvish', 'fish', 'ksh', 'nu', 'pwsh', 'sh', 'tcsh', 'xonsh', 'zsh']);

/**
 * The shell codify was started from, by name, which can differ from the login shell (fish started from zsh). Walks up
 * the parent processes past codify's own launcher script. A shell Codify can't complete in (`sh -c` in a script, nu)
 * gives way to the login shell when Codify can complete in that one.
 */
export async function currentShellName(): Promise<string | undefined> {
  // Windows: PowerShell is the shell Codify completes in (cmd has no programmable completion)
  if (process.platform === 'win32') return 'powershell';
  const parent = await parentShellName();
  if (completionShell(parent)) return parent;
  const login = loginShellName();
  return completionShell(login) ? login : (parent ?? login);
}

async function parentShellName(): Promise<string | undefined> {
  let pid = process.ppid;
  for (let depth = 0; depth < 5 && pid > 1; depth++) {
    try {
       
      const { stdout } = await execFileAsync('ps', ['-o', 'ppid=,comm=,args=', '-p', String(pid)]);
      const match = /^(\d+)\s+(\S+)\s*(.*)$/.exec(stdout.trim());
      if (!match) break;
      const [, parent, comm, args] = match;
      const name = path.basename(comm).replace(/^-/, '');
      if (SHELL_NAMES.has(name) && !args.includes('codify')) return name;
      pid = Number(parent);
    } catch {
      break;
    }
  }

  return undefined;
}

function home(): string {
  return os.homedir();
}

/**
 * Where a shell's completion script goes, and the rc file Codify adds lines to (none for fish). PowerShell has one
 * profile per edition: `rc` is Windows PowerShell 5.1's, `rcFiles` lists PowerShell 7's too.
 */
export function shellPaths(shell: CompletionShell): { rc: string | undefined; rcFiles: string[]; script: string } {
  const paths = basePaths(shell);
  return { ...paths, rcFiles: shell === 'powershell' ? powerShellProfilePaths() : (paths.rc ? [paths.rc] : []) };
}

/** The profiles of Windows PowerShell 5.1 and PowerShell 7 (on macOS and Linux, PowerShell 7's only) */
function powerShellProfilePaths(): string[] {
  if (process.platform === 'win32') return powerShellProfiles();
  return [path.join(process.env.XDG_CONFIG_HOME || path.join(home(), '.config'), 'powershell', 'Microsoft.PowerShell_profile.ps1')];
}

function basePaths(shell: CompletionShell): { rc: string | undefined; script: string } {
  switch (shell) {
    // bash-completion loads it from here by itself (on most Linux it's installed and on)
    case 'bash': {
      return {
        rc: path.join(home(), '.bashrc'),
        script: path.join(process.env.XDG_DATA_HOME || path.join(home(), '.local', 'share'), 'bash-completion', 'completions', 'codify'),
      };
    }

    case 'fish': {
      return {
        rc: undefined,
        script: path.join(process.env.XDG_CONFIG_HOME || path.join(home(), '.config'), 'fish', 'completions', 'codify.fish'),
      };
    }

    case 'zsh': {
      return {
        rc: path.join(process.env.ZDOTDIR || home(), '.zshrc'),
        script: path.join(home(), '.codify', 'completions', '_codify'),
      };
    }

    case 'powershell': {
      return {
        rc: powerShellProfilePaths()[0],
        script: path.join(home(), '.codify', 'completions', 'codify.ps1'),
      };
    }
  }
}

const BASH_COMPLETION_FILES = [
  '/usr/share/bash-completion/bash_completion',
  '/etc/bash_completion',
  '/opt/homebrew/etc/profile.d/bash_completion.sh',
  '/usr/local/etc/profile.d/bash_completion.sh',
];

/** Whether the bash-completion package is installed and loads ~/.local/share/bash-completion/completions by itself */
export function hasBashCompletion(): boolean {
  return BASH_COMPLETION_FILES.some((file) => existsSync(file));
}

/** The lines Codify adds to the shell's rc file. Null when the shell loads the script by itself. */
export function rcBlock(shell: CompletionShell, script: string, hasBashCompletion: boolean): string[] | undefined {
  if (shell === 'zsh') {
    const dir = path.dirname(script).replace(home(), '~');
    return [
      `fpath=(${dir} $fpath)`,
      // compinit already ran (Oh My Zsh, the user's own): register codify; else start the completion system
      'if (( $+functions[compdef] )); then autoload -Uz _codify && compdef _codify codify; else autoload -Uz compinit && compinit -i; fi',
    ];
  }

  if (shell === 'powershell') {
    const file = script.startsWith(home()) ? `$HOME${script.slice(home().length)}` : script;
    return [`if (Test-Path "${file}") { . "${file}" }`];
  }

  if (shell === 'bash' && !hasBashCompletion) {
    return [`[ -r ${script.replace(home(), '~')} ] && . ${script.replace(home(), '~')}`];
  }

  return undefined;
}

/** The rc file's contents with Codify's block replaced (or added at the end), or removed with `lines` undefined */
export function withBlock(contents: string, lines: string[] | undefined): string {
  // The block and the blank lines before it: removing it gives back the file as it was before Codify added it
  const pattern = new RegExp(String.raw`\n*${escape(BLOCK_START)}[\s\S]*?${escape(BLOCK_END)}\n?`, 'g');
  const without = contents.includes(BLOCK_START) ? contents.replace(pattern, '\n') : contents;
  if (!lines) return without === '\n' ? '' : without;
  const base = without.length === 0 || without.endsWith('\n') ? without : `${without}\n`;
  return `${base}${base.trim() ? '\n' : ''}${BLOCK_START}\n${lines.join('\n')}\n${BLOCK_END}\n`;
}

function escape(text: string): string {
  return text.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
}

async function readText(file: string): Promise<string> {
  try {
    return await readFile(file, 'utf8');
  } catch {
    return '';
  }
}

export function isInstalled(shell: CompletionShell): boolean {
  return existsSync(shellPaths(shell).script);
}

export function installedShells(): CompletionShell[] {
  return COMPLETION_SHELLS.filter((shell) => isInstalled(shell));
}

function scriptFor(shell: CompletionShell, commands: CompletionCommand[], version: string): string {
  const lists = listPaths(completionCacheDir());
  switch (shell) {
    case 'bash': { return bashScript(commands, lists, version); }
    case 'fish': { return fishScript(commands, lists, version); }
    case 'powershell': { return powershellScript(commands, lists, version); }
    case 'zsh': { return zshScript(commands, lists, version); }
  }
}

export type InstallResult = {
  /** What changed, for the user: "Wrote ~/.codify/completions/_codify" */
  changes: string[];
  /** The rc lines added, to print under the change that added them */
  rcLines: string[] | undefined;
  lists: ListsStatus | undefined;
  /** Why the lists couldn't be fetched (offline): completion works for commands, values come with the next refresh */
  listsError?: string;
  /** Why the rc file wasn't changed (PowerShell's execution policy doesn't run scripts) */
  warning?: string;
}

/**
 * Windows PowerShell only runs profiles (and the script they load) when the execution policy allows scripts. Windows'
 * default is Restricted: a profile written then would print an error in every new terminal.
 */
async function powerShellRunsScripts(): Promise<{ policy: string; runs: boolean }> {
  try {
    const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Get-ExecutionPolicy'], { timeout: 10_000, windowsHide: true });
    const policy = stdout.trim();
    return { policy, runs: !['allsigned', 'restricted', 'undefined'].includes(policy.toLowerCase()) };
  } catch {
    return { policy: 'unknown', runs: true };
  }
}

/** Writes the shell's completion script, adds the rc lines it needs and fetches the lists */
export async function installCompletion(shell: CompletionShell, commands: CompletionCommand[], version: string): Promise<InstallResult> {
  const { rcFiles, script } = shellPaths(shell);
  const tilde = (file: string) => file.replace(home(), '~');
  const changes: string[] = [];

  await mkdir(path.dirname(script), { recursive: true });
  await writeFile(script, scriptFor(shell, commands, version), 'utf8');
  changes.push(`Wrote ${tilde(script)}`);

  const lines = rcBlock(shell, script, hasBashCompletion());
  let targets = rcFiles;
  let warning: string | undefined;
  if (shell === 'powershell' && process.platform === 'win32') {
    // PowerShell 7's profile only when it is installed (its Documents folder exists)
    targets = rcFiles.filter((rc, index) => index === 0 || existsSync(path.dirname(rc)));
    const { policy, runs } = await powerShellRunsScripts();
    if (!runs) {
      targets = [];
      warning = `PowerShell doesn't run scripts on this machine (execution policy ${policy}), so your profile wasn't changed. Run Set-ExecutionPolicy -Scope CurrentUser RemoteSigned, then codify completion --install again.`;
    }
  }

  for (const rc of targets) {
    const before = await readText(rc);
    const after = withBlock(before, lines);
    if (after !== before) {
      await mkdir(path.dirname(rc), { recursive: true });
      await writeFile(rc, after, 'utf8');
      if (lines) changes.push(`Added to ${tilde(rc)}:`);
    }
  }

  let lists: ListsStatus | undefined;
  let listsError: string | undefined;
  try {
    lists = await refreshLists();
  } catch (error) {
    listsError = (error as Error).message;
  }

  return { changes, lists, listsError, rcLines: targets.length > 0 && lines ? lines : undefined, warning };
}

/** Removes the shell's script and rc lines, and the lists when no other shell uses them. What was removed. */
export async function uninstallCompletion(shell: CompletionShell): Promise<string[]> {
  const { rcFiles, script } = shellPaths(shell);
  const tilde = (file: string) => file.replace(home(), '~');
  const removed: string[] = [];

  if (existsSync(script)) {
    await rm(script, { force: true });
    removed.push(`Removed ${tilde(script)}`);
    // ~/.codify/completions is Codify's own folder: gone once it's empty
    if (shell === 'zsh' || shell === 'powershell') await rmdir(path.dirname(script)).catch(() => {});
  }

  for (const rc of rcFiles) {
    const before = await readText(rc);
    const after = withBlock(before, undefined);
    if (after !== before) {
      await writeFile(rc, after, 'utf8');
      removed.push(`Removed the lines Codify added to ${tilde(rc)}`);
    }
  }

  if (installedShells().length === 0 && existsSync(completionCacheDir())) {
    await rm(completionCacheDir(), { force: true, recursive: true });
    removed.push('Removed the saved lists');
  }

  return removed;
}

/** After an update: rewrites the scripts written by another version, so new commands and flags complete */
export async function regenerateOutdatedScripts(commands: () => CompletionCommand[], version: string): Promise<CompletionShell[]> {
  const rewritten: CompletionShell[] = [];
  for (const shell of installedShells()) {
    const { script } = shellPaths(shell);
     
    if (scriptVersion(await readText(script)) !== version) {
       
      await writeFile(script, scriptFor(shell, commands(), version), 'utf8');
      rewritten.push(shell);
    }
  }

  return rewritten;
}
