import { randomUUID, timingSafeEqual } from 'node:crypto';
import net from 'node:net';

import { LineDecoder } from '../wsl/relay-protocol.js';

/**
 * The protocol between the CLI on Windows and its elevated helper (`codify elevated-helper`, started once per run with
 * one UAC prompt): newline delimited JSON over a named pipe (`\\.\pipe\codify-<random>`). The helper connects and
 * says hello with the secret it was given on its command line; the CLI accepts only that first connection.
 */
export type CliToHelperMessage =
  | { command: string; cwd?: string; env?: Record<string, string>; id: string; type: 'run' }
  | { data: string; id: string; type: 'input' }
  | { id: string; type: 'stop' };

export type HelperToCliMessage =
  | { secret: string; type: 'hello' }
  | { data: string; id: string; type: 'output' }
  | { code: number; id: string; type: 'exit' }
  | { id?: string; message: string; type: 'error' };

function send(socket: net.Socket, message: CliToHelperMessage | HelperToCliMessage): void {
  if (!socket.destroyed && socket.writable) {
    socket.write(JSON.stringify(message) + '\n');
  }
}

function sameSecret(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export class ElevationDeclinedError extends Error {
  name = 'ElevationDeclinedError';
}

/** A command running as administrator */
export type ElevatedRun = {
  result: Promise<{ exitCode: number; output: string }>;
  input(data: string): void;
  stop(): void;
}

/** The CLI's end: sends commands to the elevated helper */
export class ElevatedConnection {
  private readonly runs = new Map<string, { output: string[]; onOutput(data: string): void; resolve(result: { exitCode: number; output: string }): void; reject(error: Error): void }>();
  private closed = false;

  constructor(private readonly socket: net.Socket, initialData: string, decoder?: LineDecoder<HelperToCliMessage>) {
    const lines = decoder ?? new LineDecoder<HelperToCliMessage>((message) => this.handle(message));
    socket.on('data', (chunk) => lines.push(chunk));
    socket.on('close', () => this.onClose());
    socket.on('error', () => this.onClose());
    if (initialData) lines.push(initialData);
  }

  get isClosed(): boolean {
    return this.closed;
  }

  run(command: string, options: { cwd?: string; env?: Record<string, string> }, onOutput: (data: string) => void): ElevatedRun {
    const id = randomUUID();
    const result = new Promise<{ exitCode: number; output: string }>((resolve, reject) => {
      if (this.closed) {
        reject(new Error('The elevated helper stopped.'));
        return;
      }

      this.runs.set(id, { onOutput, output: [], reject, resolve });
    });

    send(this.socket, { command, id, type: 'run', ...options });
    return {
      input: (data) => send(this.socket, { data, id, type: 'input' }),
      result,
      stop: () => send(this.socket, { id, type: 'stop' }),
    };
  }

  close(): void {
    this.socket.destroy();
    this.onClose();
  }

  /** @internal */
  handle(message: HelperToCliMessage): void {
    const run = 'id' in message && message.id ? this.runs.get(message.id) : undefined;
    switch (message.type) {
      case 'output': {
        run?.output.push(message.data);
        run?.onOutput(message.data);
        break;
      }

      case 'exit': {
        run?.resolve({ exitCode: message.code, output: run.output.join('') });
        this.runs.delete(message.id);
        break;
      }

      case 'error': {
        if (run && message.id) {
          run.reject(new Error(message.message));
          this.runs.delete(message.id);
        }

        break;
      }
    }
  }

  private onClose(): void {
    if (this.closed) return;
    this.closed = true;
    for (const run of this.runs.values()) run.reject(new Error('The elevated helper stopped.'));
    this.runs.clear();
  }
}

/**
 * Listens on `pipePath` for the elevated helper. Only the first connection that says hello with `secret` is accepted;
 * the server then stops listening, so nothing else can connect. Rejects after `timeoutMs` (the user didn't answer the
 * UAC prompt).
 */
export function listenForHelper(pipePath: string, secret: string, timeoutMs = 120_000): { connection: Promise<ElevatedConnection>; close(): void } {
  let server: net.Server;
  let timer: NodeJS.Timeout | undefined;
  const connection = new Promise<ElevatedConnection>((resolve, reject) => {
    let accepted = false;
    server = net.createServer((socket) => {
      if (accepted) {
        socket.destroy();
        return;
      }

      let buffered = '';
      let connection: ElevatedConnection | undefined;
      const decoder = new LineDecoder<HelperToCliMessage>((message) => {
        if (connection) {
          connection.handle(message);
          return;
        }

        if (message.type !== 'hello' || accepted || !sameSecret(message.secret, secret)) {
          socket.destroy();
          return;
        }

        accepted = true;
        clearTimeout(timer);
        server.close();
        socket.removeListener('data', onData);
        connection = new ElevatedConnection(socket, '', decoder);
        resolve(connection);
      }, () => socket.destroy());

      const onData = (chunk: Buffer) => {
        buffered += chunk.toString();
        // Nothing else before hello
        if (buffered.length > 4096 && !accepted) socket.destroy();
        decoder.push(chunk);
      };

      socket.on('data', onData);
      socket.on('error', () => socket.destroy());
    });

    server.on('error', reject);
    server.listen(pipePath);
    timer = setTimeout(() => {
      server.close();
      reject(new ElevationDeclinedError('Administrator rights weren\'t granted in time.'));
    }, timeoutMs);
    timer.unref?.();
  });

  return {
    close() {
      clearTimeout(timer);
      server?.close();
    },
    connection,
  };
}

/** Runs one command for the helper: started with its output streamed, typed into, stopped */
export type HelperCommandRunner = (
  message: Extract<CliToHelperMessage, { type: 'run' }>,
  onOutput: (data: string) => void,
) => { done: Promise<number>; input(data: string): void; stop(): void };

/**
 * The helper's end (`codify elevated-helper`, running as administrator): connects, says hello, runs what it is sent
 * and resolves when the CLI closes the pipe (the CLI exited), after stopping what still runs.
 */
export function runElevationHelper(pipePath: string, secret: string, runCommand: HelperCommandRunner): Promise<void> {
  return new Promise((resolve) => {
    const running = new Map<string, ReturnType<HelperCommandRunner>>();
    const socket = net.connect(pipePath);
    const decoder = new LineDecoder<CliToHelperMessage>((message) => {
      switch (message.type) {
        case 'run': {
          try {
            const command = runCommand(message, (data) => send(socket, { data, id: message.id, type: 'output' }));
            running.set(message.id, command);
            command.done.then(
              (code) => send(socket, { code, id: message.id, type: 'exit' }),
              (error: Error) => send(socket, { id: message.id, message: error.message, type: 'error' }),
            ).finally(() => running.delete(message.id));
          } catch (error) {
            send(socket, { id: message.id, message: (error as Error).message, type: 'error' });
          }

          break;
        }

        case 'input': {
          running.get(message.id)?.input(message.data);
          break;
        }

        case 'stop': {
          running.get(message.id)?.stop();
          break;
        }
      }
    });

    socket.on('connect', () => send(socket, { secret, type: 'hello' }));
    socket.on('data', (chunk) => decoder.push(chunk));
    const finish = () => {
      for (const command of running.values()) command.stop();
      running.clear();
      resolve();
    };

    socket.on('close', finish);
    socket.on('error', finish);
  });
}
