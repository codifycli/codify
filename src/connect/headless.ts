import { Server } from 'node:http';

import { config } from '../config.js';
import { listen } from './http-app.js';

/** How the desktop app (or another program) runs `codify connect` in the background. */
export interface HeadlessOptions {
  /** Port to listen on. 0 picks a free one, reported in the ready line. */
  port: number;
  /** Exit when this process exits (the desktop app). Not set inside WSL, where the parent isn't visible. */
  parentPid?: number;
  /**
   * Keep running when stdin closes and without a parent: the server is the machine's own service (a cloud test
   * machine runs it under its service manager, whose stdin is closed).
   */
  detached?: boolean;
}

/** Where the secret comes from in headless mode: never the command line, which other users can read. */
export const SECRET_ENV = 'CODIFY_CONNECT_SECRET';

/**
 * The secret the program starting the server chose (CODIFY_CONNECT_SECRET), checked so a short or empty value can't
 * open the server to anyone.
 */
export function headlessSecret(env: NodeJS.ProcessEnv = process.env): string {
  const secret = env[SECRET_ENV];
  if (!secret || secret.length < 16) {
    throw new Error(`${SECRET_ENV} must be set to a secret of at least 16 characters`);
  }

  return secret;
}

/**
 * One JSON object per line on stdout, for the program that started the server:
 * `{ "event": "ready", "port": 51040 }` once it accepts connections, `{ "event": "error", "message": ... }` before
 * exiting when it can't.
 */
export function writeEvent(event: Record<string, unknown>, out: NodeJS.WritableStream = process.stdout): void {
  out.write(`${JSON.stringify(event)}\n`);
}

/** Listens without asking to take over a port in use (nobody is there to answer), and reports the port it got. */
export async function listenHeadless(server: Server, port: number): Promise<number> {
  await listen(server, port);
  const address = server.address();
  return typeof address === 'object' && address ? address.port : port;
}

/**
 * Exits when the program that started the server goes away: its process ends (`parentPid`) or it closes our stdin
 * (works inside WSL too, where the Windows parent isn't visible).
 */
export function exitWithParent({ detached, parentPid }: HeadlessOptions, exit: () => void = () => process.exit(0)): () => void {
  if (detached) {
    return () => {};
  }

  const timer = parentPid ? setInterval(() => {
    try {
      process.kill(parentPid, 0);
    } catch {
      exit();
    }
  }, 1000) : undefined;
  timer?.unref();

  const onEnd = () => exit();
  process.stdin.on('end', onEnd);
  process.stdin.resume();

  return () => {
    if (timer) clearInterval(timer);
    process.stdin.off('end', onEnd);
    process.stdin.pause();
  };
}

/** Set on cloud test machines (the dashboard's "Test in the cloud"), so the dashboard hides what only makes sense on
 * the user's own computer. */
export const CLOUD_MACHINE_ENV = 'CODIFY_CLOUD_MACHINE';

export function isCloudMachine(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[CLOUD_MACHINE_ENV] === '1';
}

export const DEFAULT_PORT = config.connectServerPort;
