import { randomBytes, timingSafeEqual } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { createServer, type Server, type Socket } from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { LineSplitter } from '../run/json-lines.js';
import { RUN_PROTOCOL_VERSION } from '../run/protocol.js';
import { RUN_CHANNEL_ENV, RUN_TOKEN_ENV } from '../run/run-address.js';

const DRAIN_TIMEOUT_MS = 1000;
const MAX_TOKEN_LINE = 1024;

/** The commands that can be shown by the page itself instead of a terminal (`nativeRuns` in GET /capabilities) */
export const NATIVE_RUN_COMMANDS = ['apply', 'destroy', 'import', 'init', 'plan', 'refresh'];
export const NATIVE_RUNS = { protocol: RUN_PROTOCOL_VERSION, commands: NATIVE_RUN_COMMANDS };

/** The page asks for its own UI with `nativeRun: <protocol version>` in the body. Older pages get the terminal. */
export function wantsNativeRun(command: string, body: Record<string, unknown> | undefined): boolean {
  return body?.nativeRun === RUN_PROTOCOL_VERSION && NATIVE_RUN_COMMANDS.includes(command);
}

/**
 * The connect server's side of one run: a local socket the run connects to (a named pipe on Windows), next to its pty.
 * Lines are passed on as they are between the run and the page's websocket.
 *
 * Only the run can use it: the socket is in a private folder, the first line must be a token the run got in its
 * environment, and nothing else can connect after it did.
 */
export class RunServer {
  private socket: Socket | undefined;
  private readonly waiting: string[] = [];
  private closed = false;
  private finished: Promise<void>;
  private finish!: () => void;

  private constructor(
    private readonly server: Server,
    private readonly token: string,
    readonly path: string,
    private readonly dir: string | undefined,
    private readonly onEvent: (line: string) => void,
  ) {
    this.finished = new Promise((resolve) => { this.finish = resolve; });
    server.on('connection', (socket) => this.onConnection(socket));
    server.on('error', () => {});
  }

  static async start(onEvent: (line: string) => void): Promise<RunServer> {
    const name = `codify-run-${randomBytes(16).toString('hex')}`;
    // mkdtemp folders are only readable by the user. The path stays short: sockets are limited to about 100 characters.
    const dir = process.platform === 'win32' ? undefined : await fs.mkdtemp(path.join(os.tmpdir(), 'codify-run-'));
    const address = dir ? path.join(dir, 's') : `\\\\.\\pipe\\${name}`;

    const server = createServer();
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(address, () => {
        server.off('error', reject);
        resolve();
      });
    });

    return new RunServer(server, randomBytes(32).toString('hex'), address, dir, onEvent);
  }

  /** For the run's process, which takes them out of its environment before it starts anything */
  env(): Record<string, string> {
    return { [RUN_CHANNEL_ENV]: this.path, [RUN_TOKEN_ENV]: this.token };
  }

  /** A message of the page. Kept until the run has connected. */
  send(line: string): void {
    // One message per line, whatever the page sent
    const message = line.replaceAll(/[\n\r]/g, ' ');
    if (this.socket) {
      this.socket.write(`${message}\n`);
    } else if (!this.closed && this.waiting.length < 100) {
      this.waiting.push(message);
    }
  }

  /** The run's process ended: waits for the events still on their way */
  async drained(): Promise<void> {
    if (!this.socket) return;

    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      this.finished,
      new Promise<void>((resolve) => { timer = setTimeout(resolve, DRAIN_TIMEOUT_MS); }),
    ]);
    clearTimeout(timer);
  }

  async close(): Promise<void> {
    if (this.closed) return;

    this.closed = true;
    this.waiting.length = 0;
    this.socket?.destroy();
    this.server.close();
    if (this.dir) {
      await fs.rm(this.dir, { force: true, recursive: true });
    }
  }

  private onConnection(socket: Socket): void {
    socket.on('error', () => {});
    if (this.socket || this.closed) {
      socket.destroy();
      return;
    }

    const lines = new LineSplitter((line) => {
      if (this.socket === socket) {
        this.onEvent(line);
        return;
      }

      if (this.socket || !this.isToken(line)) {
        socket.destroy();
        return;
      }

      this.socket = socket;
      this.server.close();
      for (const message of this.waiting.splice(0)) this.send(message);
    });

    socket.on('data', (chunk) => {
      lines.push(chunk);
      if (this.socket !== socket && lines.pending > MAX_TOKEN_LINE) socket.destroy();
    });
    socket.on('close', () => {
      if (this.socket === socket) this.finish();
    });
  }

  private isToken(line: string): boolean {
    let token: unknown;
    try {
      token = JSON.parse(line)?.token;
    } catch {
      return false;
    }

    if (typeof token !== 'string') return false;

    const [given, expected] = [Buffer.from(token), Buffer.from(this.token)];
    return given.length === expected.length && timingSafeEqual(given, expected);
  }
}
