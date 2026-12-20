import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { Readable, Writable } from 'node:stream';

import { ctx } from '../events/context.js';
import type { CommandRunner, PluginChannel } from '../plugins/plugin-process.js';
import type { SpawnOptions, SpawnResult } from '../utils/spawn.js';
import {
  type HostToRelayMessage,
  RELAY_PROTOCOL_VERSION,
  type RelayReady,
  RelayEndpoint,
  type RelayToHostMessage,
} from './relay-protocol.js';

export class RelayProtocolError extends Error {
  name = 'RelayProtocolError';
}

/** How long the relay may take to say it is ready (it starts Node in the distro, which can boot the WSL VM) */
const READY_TIMEOUT_MS = 120_000;

/**
 * A plugin running in WSL, as the CLI sees it: the same messages, stdout and stderr as a forked plugin (PluginChannel),
 * carried by the relay.
 */
export class RelayPluginChannel extends EventEmitter implements PluginChannel {
  connected = true;
  readonly stdout = new EventEmitter();
  readonly stderr = new EventEmitter();

  constructor(private readonly client: RelayClient, readonly plugin: string) {
    super();
  }

  send(message: unknown): boolean {
    return this.connected && this.client.sendRaw({ type: 'send', plugin: this.plugin, message });
  }

  /** @internal the relay said the plugin exited, or the relay is gone */
  markExited(code: null | number): void {
    if (!this.connected) return;
    this.connected = false;
    this.emit('exit', code);
  }
}

type RunHandlers = {
  onOutput(data: string): void;
  reject(error: Error): void;
  resolve(result: SpawnResult): void;
};

/** A command running in the distro (`run`) */
export type RelayRun = {
  result: Promise<SpawnResult>;
  input(data: string): void;
  stop(): void;
}

/**
 * The host's end of the relay (docs/windows-support.md, section 2). `input` is the relay's stdout and `output` its
 * stdin; in production they are the pipes of `wsl.exe -d <distro> -- codify relay` (startRelayProcess), in tests an
 * in-memory pair connected to a RelayServer.
 */
export class RelayClient {
  ready?: RelayReady;
  private readonly endpoint: RelayEndpoint<RelayToHostMessage, HostToRelayMessage>;
  private readonly requests = new Map<string, { reject(error: Error): void; resolve(value: unknown): void }>();
  private readonly runs = new Map<string, RunHandlers>();
  private readonly channels = new Map<string, RelayPluginChannel>();
  private readonly readyPromise: Promise<RelayReady>;
  private readyHandlers?: { reject(error: Error): void; resolve(ready: RelayReady): void };

  constructor(
    input: Readable,
    output: Writable,
    private readonly kill: () => void,
    /** Names the distro in messages (ex: Ubuntu) */
    readonly label: string,
  ) {
    this.readyPromise = new Promise<RelayReady>((resolve, reject) => {
      this.readyHandlers = { reject, resolve };
    });
    // Nobody may be waiting yet: a relay that fails early must not crash the CLI with an unhandled rejection
    this.readyPromise.catch(() => {});

    this.endpoint = new RelayEndpoint<RelayToHostMessage, HostToRelayMessage>(
      input,
      output,
      (message) => this.handle(message),
      (line) => ctx.debug(`[relay ${label}] ${line}`),
    );
    this.endpoint.onClose(() => this.closed());
  }

  /** Waits for `ready` and checks that the relay speaks this protocol */
  async waitReady(timeoutMs = READY_TIMEOUT_MS): Promise<RelayReady> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new RelayProtocolError(`Codify in ${this.label} didn't start within ${Math.round(timeoutMs / 1000)} seconds.`)), timeoutMs);
      timer.unref?.();
    });

    try {
      const ready = await Promise.race([this.readyPromise, timeout]);
      if (ready.protocol !== RELAY_PROTOCOL_VERSION) {
        throw new RelayProtocolError(ready.protocol > RELAY_PROTOCOL_VERSION
          ? `Codify in ${this.label} (${ready.version}) is newer than this one and speaks another protocol: run codify update on Windows.`
          : `Codify in ${this.label} (${ready.version}) is too old for this one: run codify update inside ${this.label}.`);
      }

      return ready;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Starts a plugin in the distro: a registry version (latest, beta, 1.2.3) or a file path in the distro */
  async startPlugin(plugin: string, spec: { path?: string; version?: string }, secureMode: boolean): Promise<RelayPluginChannel> {
    const channel = new RelayPluginChannel(this, plugin);
    this.channels.set(plugin, channel);
    try {
      await this.request({ type: 'start', id: randomUUID(), plugin, secureMode, ...spec });
    } catch (error) {
      this.channels.delete(plugin);
      throw error;
    }

    return channel;
  }

  /** Runs a command in the distro for a plugin (root and stdin commands), streaming its output to `onOutput` */
  run(command: string, options: SpawnOptions, plugin: string, password: string | undefined, onOutput: (data: string) => void): RelayRun {
    const id = randomUUID();
    const result = new Promise<SpawnResult>((resolve, reject) => {
      this.runs.set(id, { onOutput, reject, resolve });
    });

    const sent = this.endpoint.send({
      type: 'run', id, command, options, plugin, password,
      columns: process.stdout.columns, rows: process.stdout.rows,
    });
    if (!sent) {
      this.runs.get(id)?.reject(new RelayProtocolError(`The connection to Codify in ${this.label} is closed.`));
      this.runs.delete(id);
    }

    return {
      result,
      input: (data) => this.endpoint.send({ type: 'input', id, data }),
      stop: () => this.endpoint.send({ type: 'stop', id }),
    };
  }

  async validateSudo(password?: string): Promise<boolean> {
    return (await this.request({ type: 'validateSudo', id: randomUUID(), password })) as boolean;
  }

  /** @internal */
  sendRaw(message: HostToRelayMessage): boolean {
    return this.endpoint.send(message);
  }

  /** Asks the relay to stop its plugins and exit, then ends the process */
  close(): void {
    this.endpoint.send({ type: 'shutdown' });
    this.kill();
  }

  private request(message: Extract<HostToRelayMessage, { id: string }>): Promise<unknown> {
    return new Promise((resolve, reject) => {
      this.requests.set(message.id, { reject, resolve });
      if (!this.endpoint.send(message)) {
        this.requests.delete(message.id);
        reject(new RelayProtocolError(`The connection to Codify in ${this.label} is closed.`));
      }
    });
  }

  private handle(message: RelayToHostMessage): void {
    switch (message.type) {
      case 'ready': {
        this.ready = message;
        this.readyHandlers?.resolve(message);
        break;
      }

      case 'started': {
        this.settle(message.id, true);
        break;
      }

      case 'sudoValid': {
        this.settle(message.id, message.valid);
        break;
      }

      case 'message': {
        this.channels.get(message.plugin)?.emit('message', message.message);
        break;
      }

      case 'stdout':
      case 'stderr': {
        this.channels.get(message.plugin)?.[message.type].emit('data', message.data);
        break;
      }

      case 'exit': {
        this.channels.get(message.plugin)?.markExited(message.code);
        this.channels.delete(message.plugin);
        break;
      }

      case 'runOutput': {
        this.runs.get(message.id)?.onOutput(message.data);
        break;
      }

      case 'runExit': {
        this.runs.get(message.id)?.resolve(message.result);
        this.runs.delete(message.id);
        break;
      }

      case 'error': {
        const error = new RelayProtocolError(message.message);
        if (message.id && this.requests.has(message.id)) {
          this.requests.get(message.id)!.reject(error);
          this.requests.delete(message.id);
        } else if (message.id && this.runs.has(message.id)) {
          this.runs.get(message.id)!.reject(error);
          this.runs.delete(message.id);
        } else if (this.ready) {
          ctx.debug(`[relay ${this.label}] ${message.message}`);
        } else {
          this.readyHandlers?.reject(error);
        }

        break;
      }
    }
  }

  private settle(id: string, value: unknown): void {
    this.requests.get(id)?.resolve(value);
    this.requests.delete(id);
  }

  private closed(): void {
    const error = new RelayProtocolError(`Codify in ${this.label} stopped.`);
    this.readyHandlers?.reject(error);
    for (const request of this.requests.values()) request.reject(error);
    for (const run of this.runs.values()) run.reject(error);
    for (const channel of this.channels.values()) channel.markExited(null);
    this.requests.clear();
    this.runs.clear();
    this.channels.clear();
  }
}

/**
 * Runs the commands of the plugins in WSL (COMMAND_REQUEST) through the relay, with the host's UI around them like
 * spawnSafe for local plugins: the command is named in the progress view, can be typed into and stopped, and stdin
 * commands get the terminal.
 */
export function relayCommandRunner(client: RelayClient): CommandRunner {
  return {
    isPasswordless: async () => client.ready?.passwordlessSudo ?? false,

    async run(command, options, pluginName, password) {
      const needsRoot = Boolean(options.requiresRoot || options.requiresSudoAskpass);
      const key = `cli:${randomUUID()}`;
      const relayed = client.run(command, options as SpawnOptions, pluginName, password, (data) => {
        if (options.stdin) {
          process.stdout.write(data);
        } else {
          ctx.pluginStdout(pluginName, data);
        }
      });

      ctx.commandStarted({
        command,
        cwd: options.cwd,
        hasTerminal: Boolean(options.stdin),
        key,
        pluginName,
        requiresRoot: needsRoot,
        startedAt: Date.now(),
        stop: () => relayed.stop(),
        write: options.stdin ? undefined : (input) => relayed.input(input),
      });

      const stdinListener = (data: Buffer | string) => relayed.input(data.toString('binary'));
      if (options.stdin) process.stdin.on('data', stdinListener);

      try {
        const result = await relayed.result;
        ctx.commandFinished(key, result.exitCode);
        return result;
      } catch (error) {
        ctx.commandFinished(key, 1);
        throw error;
      } finally {
        if (options.stdin) process.stdin.off('data', stdinListener);
      }
    },
  };
}
