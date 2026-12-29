import { ConnectOrchestrator } from '../orchestrators/connect.js';
import { ShellUtils } from '../utils/shell.js';

/**
 * The program and arguments that run this CLI with `args` for a dashboard session (in a pty). macOS and Linux go
 * through the user's shell like before; Windows starts Node directly, since paths there often have spaces (Program
 * Files) and PowerShell would need them quoted.
 */
export function codifyCommand(args: string[], platform = process.platform): [string, string[]] {
  if (platform === 'win32') {
    return [ConnectOrchestrator.nodeBinary, [ConnectOrchestrator.rootCommand, ...args]];
  }

  return [ShellUtils.getDefaultShell(), ['-c', [ConnectOrchestrator.nodeBinary, ConnectOrchestrator.rootCommand, ...args].join(' ')]];
}
