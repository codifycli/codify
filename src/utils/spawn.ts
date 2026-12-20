import * as pty from 'node-pty';
import { SpawnStatus } from '@codifycli/schemas';
import { randomUUID } from 'node:crypto';
import { unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stripVTControlCharacters as stripAnsi } from 'node:util';

import { SpawnError } from '../common/errors.js';
import { ctx } from '../events/context.js';
import { OsUtils } from './os-utils.js';
import { CODIFY_SHELL_ENV } from './shell-env.js';
import { StartupOutputFilter, startupMarker } from './startup-output.js';
import { encodePowerShell, POWERSHELL, POWERSHELL_ARGS, Shell, ShellUtils } from './shell.js';
import { SudoUtils } from './sudo.js';
import { VerbosityLevel } from './verbosity-level.js';
import { spawnElevated } from './windows-elevation.js';
import type { CommandRunner } from '../plugins/plugin-process.js';

export interface SpawnResult {
  status: SpawnStatus;
  exitCode: number;
  data: string;
}

export interface SpawnOptions {
  cwd?: string;
  env?: Record<string, unknown>,
  interactive?: boolean,
  requiresRoot?: boolean,
  requiresSudoAskpass?: boolean,
  stdin?: boolean,
  timeout?: number,
  allowSudoInCommand?: boolean,
}

/**
 * Where a command's terminal is, instead of this process's stdin and stdout: the WSL relay runs commands for the CLI on
 * the Windows host, so their output goes back over the relay and the user's keystrokes come from it.
 */
export interface CommandTerminal {
  /** Every chunk of output (stdin commands and the others: the host decides how to show it) */
  write(data: string): void;
  /** Keystrokes for the command. Returns a function that stops listening */
  onInput(listener: (data: string) => void): () => void;
  columns?: number;
  rows?: number;
}

/** Commands a plugin on this machine asks the CLI to run (root and stdin commands) */
export const localCommandRunner: CommandRunner = {
  run: (command, options, pluginName, password) => spawnSafe(command, options, pluginName, password),
  isPasswordless: () => SudoUtils.isPasswordless(),
};

export async function spawn(cmd: string, options?: SpawnOptions, pluginName?: string, password?: string): Promise<SpawnResult> {
  const spawnResult = await spawnSafe(cmd, options, pluginName, password);

  if (spawnResult.status !== 'success') {
    throw new SpawnError(Array.isArray(cmd) ? cmd.join('\n') : cmd, spawnResult.exitCode, spawnResult.data);
  }

  return spawnResult;
}

export async function spawnSafe(cmd: string, options?: SpawnOptions, pluginName?: string, password?: string, terminal?: CommandTerminal): Promise<SpawnResult> {
  // No password is needed when the CLI runs as root or sudo doesn't ask for one. An empty password is a password.
  const needsRoot = Boolean(options?.requiresRoot || options?.requiresSudoAskpass);
  const windows = OsUtils.isWindows();
  // Windows has no sudo: root commands go to the elevated helper (src/utils/windows-elevation.ts)
  if (needsRoot && windows) {
    return spawnElevated(cmd, options, pluginName);
  }

  if (needsRoot && password === undefined && !(await SudoUtils.isPasswordless())) {
    throw new Error('Password must be specified!');
  }

  if (cmd.toLowerCase().includes('sudo') && !options?.allowSudoInCommand) {
    throw new Error(`Command must not include sudo. Plugin (${pluginName})`)
  }

  // Commands run for a plugin print `Running command: ...` through ctx.commandStarted (below)
  if (!pluginName && ctx.printsCommand(needsRoot)) {
    ctx.log(`Running command: ${cmd}` + (options?.cwd ? `(${options?.cwd})` : '') + '\n');
  }

  let tmpFile: string | undefined;
  if (options?.requiresSudoAskpass && password !== undefined && !SudoUtils.isRoot()) {
    tmpFile = join(tmpdir(), `codify-askpass-${Date.now()}.sh`);
    const escapedPassword = password.replace(/'/g, "'\\''");
    writeFileSync(tmpFile, `#!/bin/bash\necho '${escapedPassword}'`, { mode: 0o700 });
  }

  try {
    return await new Promise<SpawnResult>((resolve) => {
      const output: string[] = [];
      const historyIgnore = ShellUtils.getShell() === Shell.ZSH ? { HISTORY_IGNORE: '*' } : { HISTIGNORE: '*' };

      // If TERM_PROGRAM=Apple_Terminal is set then ANSI escape characters may be included
      // in the response.
      const env = {
        ...process.env, ...CODIFY_SHELL_ENV, ...options?.env,
        ...(tmpFile ? { SUDO_ASKPASS: tmpFile } : {}),
        TERM_PROGRAM: 'codify',
        COMMAND_MODE: 'unix2003',
        COLORTERM: 'truecolor',
        ...historyIgnore
      }

      // Initial terminal dimensions
      const initialCols = terminal?.columns ?? process.stdout.columns ?? 80;
      const initialRows = terminal?.rows ?? process.stdout.rows ?? 24;

      // zsh autocorrect prompts (e.g. "zsh: correct 'config' to '.config' [nyae]?") will hang
      // the pty waiting for interactive input. Can't be disabled via env var; must unset the options explicitly.
      const disableAutocorrect = ShellUtils.getShell() === Shell.ZSH ? 'unsetopt CORRECT CORRECT_ALL 2>/dev/null; ' : '';
      // What the shells print before the marker (rc files, sudo's prompt) isn't the command's output: dropped below.
      // Unix only: PowerShell starts without a profile on Windows, so nothing comes before the command's output.
      const startup = windows ? undefined : startupMarker();
      const markedCmd = `${disableAutocorrect}${startup?.command ?? ''} ${cmd}`;
      const shellCommand = `${ShellUtils.getDefaultShell()} ${options?.interactive ? '-i' : ''} -c "${markedCmd.replaceAll('"', '\\"')}"`;
      const command = !options?.requiresRoot || SudoUtils.isRoot()
        // Already root: run it directly (sudo may not be installed, ex: containers)
        ? markedCmd
        : password === undefined
          // Passwordless sudo (checked above): -n fails instead of prompting if that ever changes
          ? `sudo -n -E ${shellCommand}`
          : `sudo -k >/dev/null 2>&1; sudo -S <<< "${password}" -E ${shellCommand}`;
      const [file, args] = windows
        // Windows PowerShell 5.1, encoded so the command is never re-parsed by the console's command line rules
        ? [POWERSHELL, [...POWERSHELL_ARGS, '-EncodedCommand', encodePowerShell(cmd)]]
        : [ShellUtils.getDefaultShell(), options?.interactive ? ['-i', '-c', command] : ['-c', command]];

      // Run the command in a pty for interactivity
      const mPty = pty.spawn(file, args, {
        ...options,
        cols: initialCols,
        rows: initialRows,
        env
      });

      // The user can type into the command or stop it when it is taking a while (CommandOutputMonitor)
      let exited = false;
      const commandKey = pluginName ? `cli:${randomUUID()}` : undefined;
      if (pluginName && commandKey) {
        ctx.commandStarted({
          command: cmd,
          cwd: options?.cwd,
          hasTerminal: Boolean(options?.stdin),
          key: commandKey,
          pluginName,
          requiresRoot: needsRoot,
          startedAt: Date.now(),
          stop: () => stopPtyCommand(mPty, () => exited),
          write: options?.stdin ? undefined : (input) => mPty.write(input),
        });
      }

      const startupFilter = startup ? new StartupOutputFilter(startup.marker) : undefined;
      const onOutput = (data: string) => {
        if (terminal) {
          // The relay: the host shows it (stdin commands raw, the others like plugin output)
          terminal.write(data);
        } else if (options?.stdin) {
          // Write directly — ctx.log appends '\n' to every chunk which breaks
          // in-place spinner/cursor animations that rely on \r without \n.
          process.stdout.write(data);
        } else if (pluginName) {
          // Command output: shown in verbose mode or when the resource is slow, like the plugin's own commands
          ctx.pluginStdout(pluginName, data)
        } else if (VerbosityLevel.get() > 0) {
          ctx.log(data);
        }

        output.push(data);
      };

      mPty.onData((data) => {
        const commandOutput = startupFilter ? startupFilter.push(data.toString()) : data.toString();
        if (commandOutput !== '') onOutput(commandOutput);
      })

      const resizeListener = () => {
        const { columns, rows } = process.stdout;
        mPty.resize(columns, rows);
      }

      const stdinListener = (data: Buffer | string) => {
        // console.log('stdinListener', data);
        mPty.write(data.toString('binary'));
      }

      // Listen to resize events for the terminal window;
      let stopInput: (() => void) | undefined;
      if (terminal) {
        stopInput = terminal.onInput((data) => mPty.write(data));
      } else {
        process.stdout.on('resize', resizeListener);
        if (options?.stdin) {
          process.stdin.on('data', stdinListener)
        }
      }

      mPty.onExit((exit) => {
        exited = true;
        // The marker never came (the shell exited while starting): keep everything
        const heldBack = startupFilter?.finish();
        if (heldBack) onOutput(heldBack);

        // node-pty reports exitCode 0 for a command killed by a signal (ex: stopped by the user): use the shell's 128 + n
        const result = { exitCode: exit.signal ? 128 + exit.signal : exit.exitCode };
        if (commandKey) {
          ctx.commandFinished(commandKey, result.exitCode);
        }

        stopInput?.();
        process.stdout.off('resize', resizeListener);
        if (options?.stdin && !terminal) {
          process.stdin.off('data', stdinListener);
        }

        resolve({
          status: result.exitCode === 0 ? SpawnStatus.SUCCESS : SpawnStatus.ERROR,
          exitCode: result.exitCode,
          // ConPTY splits its escape sequences (the window title, cursor moves) between chunks: joined as they came
          data: stripAnsi((windows ? output.join('') : output.join('\n')).trim()),
        })
      });

      if (options?.timeout) {
        setTimeout(() => {
          mPty.kill();
          resolve({
            status: SpawnStatus.ERROR,
            exitCode: -1,
            data: '',
          });
        }, options.timeout);
      }
    });
  } finally {
    if (tmpFile) {
      try { unlinkSync(tmpFile); } catch { /* best effort */ }
    }
  }
}

/**
 * Stops a command running in a pty like Ctrl+C would (SIGINT to its foreground process group), then hangs up and
 * kills it if it is still running. Windows has no signals: node-pty's kill() ends the console's processes there.
 */
export function stopPtyCommand(mPty: Pick<pty.IPty, 'kill' | 'write'>, hasExited: () => boolean, platform = process.platform): void {
  mPty.write('\u0003');

  if (platform === 'win32') {
    setTimeout(() => {
      if (!hasExited()) mPty.kill();
    }, 2000).unref();
    return;
  }

  setTimeout(() => {
    if (!hasExited()) mPty.kill('SIGHUP');
  }, 2000).unref();

  setTimeout(() => {
    if (!hasExited()) mPty.kill('SIGKILL');
  }, 5000).unref();
}
