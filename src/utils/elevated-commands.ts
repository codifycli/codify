import { spawn } from 'node:child_process';

import type { HelperCommandRunner } from './elevation-protocol.js';
import { killProcessTree } from './register-kill-listeners.js';
import { encodePowerShell, POWERSHELL, POWERSHELL_ARGS } from './shell.js';

/**
 * How the elevated helper runs a command: Windows PowerShell 5.1, encoded like spawnSafe does, with its output (stdout
 * and stderr) streamed back. Stopping ends the command's process tree.
 */
export const powerShellHelperRunner: HelperCommandRunner = (message, onOutput) => {
  const child = spawn(POWERSHELL, [...POWERSHELL_ARGS, '-EncodedCommand', encodePowerShell(message.command)], {
    cwd: message.cwd,
    env: { ...process.env, ...message.env },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });

  child.stdout.on('data', (data: Buffer) => onOutput(data.toString('utf8')));
  child.stderr.on('data', (data: Buffer) => onOutput(data.toString('utf8')));

  return {
    done: new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('close', (code) => resolve(code ?? 1));
    }),
    input: (data) => child.stdin.write(data),
    stop: () => killProcessTree(child, 'SIGKILL'),
  };
};
