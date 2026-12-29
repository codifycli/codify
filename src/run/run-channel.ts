import type { SchemaObject } from 'ajv';

import { connect, type Socket } from 'node:net';

import type { RunEvent, RunMessage } from './protocol.js';
import type { RunChannelAddress } from './run-address.js';

import { RunMessageSchema } from './protocol.js';
import { ajv } from '../utils/ajv.js';
import { SecretRedactor } from '../utils/secret-redactor.js';
import { JsonLines } from './json-lines.js';

const FLUSH_TIMEOUT_MS = 2000;

const isRunMessage = ajv.compile<RunMessage>(RunMessageSchema as SchemaObject);

/** The run's side of the run protocol: sends events to the page showing the run and gets its messages */
export class RunChannel {
  private readonly listeners = new Set<(message: RunMessage) => void>();
  private lastWrite: Promise<void> = Promise.resolve();

  private constructor(private readonly socket: Socket) {
    const lines = new JsonLines((value) => {
      if (isRunMessage(value)) {
        for (const listener of this.listeners) listener(value);
      }
    });
    socket.on('data', (chunk) => lines.push(chunk));
    // The connect server went away: it closes the run's terminal too, which ends the process
    socket.on('error', () => {});
  }

  static connect({ path, token }: RunChannelAddress): Promise<RunChannel> {
    return new Promise((resolve, reject) => {
      const socket = connect(path);
      socket.once('error', (error) => reject(new Error(`Unable to reach codify connect: ${error.message}`)));
      socket.once('connect', () => {
        socket.write(`${JSON.stringify({ token })}\n`);
        resolve(new RunChannel(socket));
      });
    });
  }

  onMessage(listener: (message: RunMessage) => void): void {
    this.listeners.add(listener);
  }

  /** Values of secrets are masked. Resolves once the event was handed to the connect server. */
  send(event: RunEvent): Promise<void> {
    this.lastWrite = new Promise((resolve) => {
      if (this.socket.destroyed || this.socket.writableEnded) {
        resolve();
        return;
      }

      this.socket.write(`${JSON.stringify(SecretRedactor.redactValue(event))}\n`, () => resolve());
    });
    return this.lastWrite;
  }

  /** Commands end with process.exit(), which drops what wasn't written yet */
  async flush(): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      this.lastWrite,
      new Promise<void>((resolve) => { timer = setTimeout(resolve, FLUSH_TIMEOUT_MS); }),
    ]);
    clearTimeout(timer);
  }

  close(): void {
    this.socket.end();
  }
}
