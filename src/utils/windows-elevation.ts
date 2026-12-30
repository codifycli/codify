import { SpawnStatus } from '@codifycli/schemas';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { stripVTControlCharacters } from 'node:util';

import { ctx } from '../events/context.js';
import { Settings } from '../settings/settings.js';
import { ElevatedConnection, ElevationDeclinedError, listenForHelper } from './elevation-protocol.js';
import { registerKillListeners } from './register-kill-listeners.js';
import { encodePowerShell, POWERSHELL, POWERSHELL_ARGS } from './shell.js';
import type { SpawnOptions, SpawnResult } from './spawn.js';

export { ElevationDeclinedError } from './elevation-protocol.js';

/** A Windows command line argument, quoted the way the C runtime (and Node) parse them back */
export function quoteWindowsArgument(value: string): string {
  if (value !== '' && !/[\s"]/.test(value)) {
    return value;
  }

  return `"${value.replaceAll(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
}

/**
 * The PowerShell script that starts the elevated helper: the same node and entry script as this process (the launcher's
 * version, or the sources in development) with `elevated-helper`, through `Start-Process -Verb RunAs` (the UAC prompt).
 */
export function helperStartScript(pipePath: string, secret: string, node = process.execPath, entry: string[] = [...process.execArgv, process.argv[1]]): string {
  const argumentList = [...entry, 'elevated-helper', '--pipe', pipePath, '--secret', secret].map((a) => quoteWindowsArgument(a)).join(' ');
  const quote = (value: string) => `'${value.replaceAll('\'', '\'\'')}'`;
  return `Start-Process -FilePath ${quote(node)} -ArgumentList ${quote(argumentList)} -Verb RunAs -WindowStyle Hidden -ErrorAction Stop`;
}

/** Starts the elevated helper (one UAC prompt) and waits for it to connect */
async function startHelper(): Promise<ElevatedConnection> {
  const pipePath = `\\\\.\\pipe\\codify-${randomBytes(12).toString('hex')}`;
  const secret = randomBytes(32).toString('hex');
  const listener = listenForHelper(pipePath, secret);

  const started = await new Promise<{ code: null | number; stderr: string }>((resolve) => {
    const child = spawn(POWERSHELL, [...POWERSHELL_ARGS, '-EncodedCommand', encodePowerShell(helperStartScript(pipePath, secret))], {
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true,
    });
    const stderr: string[] = [];
    child.stderr.on('data', (data: Buffer) => stderr.push(data.toString()));
    child.on('error', (error) => resolve({ code: -1, stderr: error.message }));
    child.on('close', (code) => resolve({ code, stderr: stderr.join('') }));
  });

  if (started.code !== 0) {
    listener.close();
    throw new ElevationDeclinedError(/cancel/i.test(started.stderr)
      ? 'Administrator rights were declined (the UAC prompt was cancelled).'
      : `Codify couldn't ask for administrator rights: ${started.stderr.trim()}`);
  }

  const connection = await listener.connection;
  // The helper exits when the pipe closes: when this process exits, or after the command ("Ask every time")
  const unregister = registerKillListeners(() => connection.close());
  const close = connection.close.bind(connection);
  connection.close = () => {
    unregister();
    close();
  };

  return connection;
}

let helper: Promise<ElevatedConnection> | undefined;

/** The run's helper, started on the first root command. "Ask every time" starts one per command (a UAC prompt each). */
async function acquireHelper(): Promise<{ connection: ElevatedConnection; release(): void }> {
  if (Settings.get('sudo-password') === 'every-time') {
    const connection = await startHelper();
    return { connection, release: () => connection.close() };
  }

  if (helper) {
    const existing = await helper.catch(() => undefined);
    if (!existing || existing.isClosed) helper = undefined;
  }

  helper ??= startHelper();
  helper.catch(() => {
    helper = undefined;
  });
  return { connection: await helper, release() {} };
}

/**
 * Runs a command as administrator on the Windows host: what sudo does on macOS and Linux (`spawnSafe` with
 * `requiresRoot`). The command runs in Windows PowerShell 5.1 in the elevated helper; its output comes back here and is
 * shown like any command run for a plugin (preview, `[x]` stop; stdin commands get the terminal).
 */
export async function spawnElevated(cmd: string, options?: SpawnOptions, pluginName?: string): Promise<SpawnResult> {
  const { connection, release } = await acquireHelper();
  const env = options?.env
    ? Object.fromEntries(Object.entries(options.env).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => [k, String(v)]))
    : undefined;

  const run = connection.run(cmd, { cwd: options?.cwd, env }, (data) => {
    if (options?.stdin) {
      process.stdout.write(data);
    } else if (pluginName) {
      ctx.pluginStdout(pluginName, data);
    }
  });

  const key = pluginName ? `cli:${randomUUID()}` : undefined;
  if (pluginName && key) {
    ctx.commandStarted({
      command: cmd,
      cwd: options?.cwd,
      hasTerminal: Boolean(options?.stdin),
      key,
      pluginName,
      requiresRoot: true,
      startedAt: Date.now(),
      stop: () => run.stop(),
      write: options?.stdin ? undefined : (input) => run.input(input),
    });
  }

  const stdinListener = (data: Buffer | string) => run.input(data.toString());
  if (options?.stdin) process.stdin.on('data', stdinListener);

  try {
    const { exitCode, output } = await run.result;
    if (key) ctx.commandFinished(key, exitCode);
    return {
      data: stripVTControlCharacters(output.trim()),
      exitCode,
      status: exitCode === 0 ? SpawnStatus.SUCCESS : SpawnStatus.ERROR,
    };
  } catch (error) {
    if (key) ctx.commandFinished(key, 1);
    throw error;
  } finally {
    if (options?.stdin) process.stdin.off('data', stdinListener);
    release();
  }
}
