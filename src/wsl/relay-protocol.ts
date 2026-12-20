import type { Readable, Writable } from 'node:stream';

import type { OsRelease } from '../utils/os-utils.js';
import type { SpawnOptions, SpawnResult } from '../utils/spawn.js';

/**
 * The protocol between the CLI on a Windows host and `codify relay` in a WSL distro (docs/windows-support.md, section
 * 2): newline delimited JSON on the relay's stdin (host to relay) and stdout (relay to host). Both ends are the CLI, so
 * it lives here, not in @codifycli/schemas.
 *
 * The version is separate from the CLI's: the WSL install can be newer than the host's as long as it speaks the same
 * protocol. A change is backward compatible (new optional fields, new messages the other side may ignore) or bumps it.
 */
export const RELAY_PROTOCOL_VERSION = 1;

/** Host → relay */
export type HostToRelayMessage =
  /** Start a plugin: a registry version (`latest`, `beta`, `1.2.3`) or a file in the distro */
  | { id: string; path?: string; plugin: string; secureMode?: boolean; type: 'start'; version?: string }
  /** Any plugin IPC message, passed to the plugin as is */
  | { message: unknown; plugin: string; type: 'send' }
  /** A command the CLI runs for a plugin (root and stdin commands, COMMAND_REQUEST), with the sudo password if needed */
  | { columns?: number; command: string; id: string; options: SpawnOptions; password?: string; plugin: string; rows?: number; type: 'run' }
  /** Keystrokes for a running command */
  | { data: string; id: string; type: 'input' }
  /** Stop a running command (Ctrl+C, then hang up and kill) */
  | { id: string; type: 'stop' }
  /** Whether a sudo password is right (`sudo -Skv` in the distro) */
  | { id: string; password?: string; type: 'validateSudo' }
  | { type: 'shutdown' };

export type RelayReady = {
  type: 'ready';
  protocol: number;
  /** The CLI version of the relay */
  version: string;
  os: string;
  arch: string;
  /** WSL_DISTRO_NAME */
  distro?: string;
  osRelease?: OsRelease;
  /** Root commands need no password in the distro (root user, NOPASSWD) */
  passwordlessSudo: boolean;
}

/** Relay → host */
export type RelayToHostMessage =
  | RelayReady
  | { id: string; plugin: string; type: 'started' }
  /** Everything a plugin sends (responses, command_started, output, COMMAND_REQUEST, ...) */
  | { message: unknown; plugin: string; type: 'message' }
  /** What a plugin writes to its stdout and stderr pipes (plugins before plugin-core 2.3 send stdout this way) */
  | { data: string; plugin: string; type: 'stderr' | 'stdout' }
  | { code: null | number; plugin: string; type: 'exit' }
  | { data: string; id: string; type: 'runOutput' }
  | { id: string; result: SpawnResult; type: 'runExit' }
  | { id: string; type: 'sudoValid'; valid: boolean }
  /** `id`: the request that failed (start, run, validateSudo), else a failure of the relay itself */
  | { id?: string; message: string; type: 'error' };

export function encodeMessage(message: HostToRelayMessage | RelayToHostMessage): string {
  return JSON.stringify(message) + '\n';
}

/**
 * Splits a stream of chunks into JSON messages, one per line. Lines that aren't a JSON object with a `type` (a login
 * shell's greeting, a stray print) go to `onNoise` instead of breaking the connection.
 */
export class LineDecoder<T extends { type: string }> {
  private buffer = '';

  constructor(
    private readonly onMessage: (message: T) => void,
    private readonly onNoise: (line: string) => void = () => {},
  ) {}

  push(chunk: Buffer | string): void {
    this.buffer += chunk.toString();
    let index = this.buffer.indexOf('\n');
    while (index !== -1) {
      const line = this.buffer.slice(0, index).replace(/\r$/, '');
      this.buffer = this.buffer.slice(index + 1);
      this.parse(line);
      index = this.buffer.indexOf('\n');
    }
  }

  /** The end of the stream: a last line without a line feed */
  end(): void {
    if (this.buffer !== '') {
      this.parse(this.buffer);
      this.buffer = '';
    }
  }

  private parse(line: string): void {
    if (line.trim() === '') {
      return;
    }

    try {
      const value = JSON.parse(line) as unknown;
      if (value && typeof value === 'object' && typeof (value as { type?: unknown }).type === 'string') {
        this.onMessage(value as T);
        return;
      }
    } catch {
      // Not JSON
    }

    this.onNoise(line);
  }
}

/** One end of the relay connection: reads messages of type `In` and writes messages of type `Out` */
export class RelayEndpoint<In extends { type: string }, Out extends HostToRelayMessage | RelayToHostMessage> {
  private closed = false;
  private readonly closeListeners: Array<() => void> = [];

  constructor(
    private readonly input: Readable,
    private readonly output: Writable,
    onMessage: (message: In) => void,
    onNoise?: (line: string) => void,
  ) {
    const decoder = new LineDecoder<In>(onMessage, onNoise);
    input.on('data', (chunk: Buffer | string) => decoder.push(chunk));
    const onEnd = () => {
      decoder.end();
      this.markClosed();
    };

    input.on('end', onEnd);
    input.on('close', onEnd);
    output.on('error', () => this.markClosed());
  }

  get isClosed(): boolean {
    return this.closed;
  }

  send(message: Out): boolean {
    if (this.closed || this.output.destroyed || this.output.writableEnded) {
      return false;
    }

    try {
      return this.output.write(encodeMessage(message));
    } catch {
      return false;
    }
  }

  onClose(listener: () => void): void {
    if (this.closed) {
      listener();
      return;
    }

    this.closeListeners.push(listener);
  }

  private markClosed(): void {
    if (this.closed) return;
    this.closed = true;
    for (const listener of this.closeListeners.splice(0)) listener();
  }
}
