import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/** Kills the processes listening on a TCP port (lsof on macOS and Linux, netstat and taskkill on Windows). */
export async function killPort(port: number): Promise<void> {
  if (!Number.isInteger(port) || port <= 0) {
    throw new Error('Invalid port number provided');
  }

  const pids = process.platform === 'win32' ? await windowsListeners(port) : await unixListeners(port);
  if (pids.length === 0) {
    throw new Error('No process running on port');
  }

  for (const pid of pids) {
    try {
      if (process.platform === 'win32') {
        await execFileAsync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
      } else {
        process.kill(pid, 'SIGKILL');
      }
    } catch {
      // Already gone
    }
  }
}

async function unixListeners(port: number): Promise<number[]> {
  let stdout = '';
  try {
    ({ stdout } = await execFileAsync('lsof', ['-t', '-i', `tcp:${port}`, '-s', 'tcp:listen']));
  } catch (error) {
    // lsof exits with 1 when nothing matches
    if ((error as { code?: number }).code !== 1) {
      throw error;
    }
  }

  return [...new Set(stdout.split(/\s+/).filter(Boolean).map(Number))];
}

async function windowsListeners(port: number): Promise<number[]> {
  const { stdout } = await execFileAsync('netstat', ['-ano', '-p', 'TCP'], { windowsHide: true });
  return parseNetstatListeners(stdout, port);
}

/** The pids of `netstat -ano` lines listening on the port: `TCP  0.0.0.0:3000  0.0.0.0:0  LISTENING  1234` */
export function parseNetstatListeners(output: string, port: number): number[] {
  const pids = output.split(/\r?\n/).flatMap((line) => {
    const [protocol, local, , state, pid] = line.trim().split(/\s+/);
    const isListener = protocol?.toUpperCase().startsWith('TCP') && state === 'LISTENING' && local?.endsWith(`:${port}`);
    return isListener && Number(pid) > 0 ? [Number(pid)] : [];
  });
  return [...new Set(pids)];
}
