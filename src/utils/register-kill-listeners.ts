import { type ChildProcess, spawnSync } from 'node:child_process';

/**
 * Kills a child process and everything it started. On Windows killing a process leaves its children running (no process
 * groups or signals), so the tree is ended with `taskkill /T /F`. Elsewhere the child gets `signal`.
 */
export function killProcessTree(child: Pick<ChildProcess, 'kill' | 'pid'>, signal: NodeJS.Signals | number = 'SIGKILL', platform = process.platform): void {
  if (platform === 'win32' && child.pid) {
    const result = spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    if (result.status === 0) {
      return;
    }
  }

  try {
    child.kill(signal);
  } catch {
    // Already gone
  }
}

/** Returns a function that removes the listeners again (for long-lived processes like `codify prompt`) */
export function registerKillListeners(kill: (code: number | string) => void): () => void {
  const killHandler = (code: number | string) => {
    kill(code);

    let exitCode = 0;
    switch (code) {
      case 'SIGTERM': {
        exitCode = 143;
        break;
      }

      case 'SIGHUP': {
        exitCode = 129;
        break;
      }

      case 'SIGINT': {
        exitCode = 130;
        break;
      }
    }

    const parsedCode = typeof code === 'string' ? Number.parseInt(code, 10) : code;
    if (Number.isInteger(parsedCode)) {
      exitCode = parsedCode;
    }

    process.exit(exitCode);
  }

  process.on('exit', killHandler)
  process.on('SIGINT', killHandler)
  process.on('SIGTERM', killHandler)
  process.on('SIGHUP', killHandler)

  return () => {
    process.off('exit', killHandler)
    process.off('SIGINT', killHandler)
    process.off('SIGTERM', killHandler)
    process.off('SIGHUP', killHandler)
  }
}
