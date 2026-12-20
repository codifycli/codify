import type { ChildProcess } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';

import type { RunningCommand } from '../plugins/running-command.js';
import type { CommandTerminal, SpawnOptions, SpawnResult } from '../utils/spawn.js';
import {
  type HostToRelayMessage,
  RELAY_PROTOCOL_VERSION,
  type RelayReady,
  RelayEndpoint,
  type RelayToHostMessage,
} from './relay-protocol.js';

/** What the relay needs from the CLI. The defaults (relay-command-deps.ts) use the CLI's own code; tests fake them. */
export interface RelayServerDeps {
  readyInfo(): Promise<Omit<RelayReady, 'protocol' | 'type'>>;
  /** The file of a plugin: a registry version downloaded to the plugin cache, or a file in the distro */
  resolvePlugin(name: string, spec: { path?: string; version?: string }): Promise<string>;
  forkPlugin(pluginPath: string, secureMode: boolean): ChildProcess;
  killPlugin(child: ChildProcess): void;
  /** spawnSafe: runs a command like the CLI does for a local plugin, with its terminal on the relay */
  runCommand(command: string, options: SpawnOptions, pluginName: string, password: string | undefined, terminal: CommandTerminal): Promise<SpawnResult>;
  /** Commands started by runCommand, to stop them (ctx's COMMAND_STARTED) */
  watchCommands(listener: (command: RunningCommand) => void): () => void;
  validateSudo(password?: string): Promise<boolean>;
}

/**
 * The WSL side of the relay (`codify relay`): starts plugins in the distro the way the Linux CLI does, passes their
 * messages to the host and back, and runs the commands the host sends (root and stdin commands of those plugins).
 * Resolves when the host closes stdin (or sends shutdown), after killing the plugins.
 */
export class RelayServer {
  private readonly endpoint: RelayEndpoint<HostToRelayMessage, RelayToHostMessage>;
  private readonly plugins = new Map<string, ChildProcess>();
  private readonly runs = new Map<string, { input: Set<(data: string) => void>; stop?: () => void }>();
  private finished!: () => void;
  private readonly done = new Promise<void>((resolve) => {
    this.finished = resolve;
  });

  constructor(input: Readable, output: Writable, private readonly deps: RelayServerDeps) {
    this.endpoint = new RelayEndpoint<HostToRelayMessage, RelayToHostMessage>(
      input,
      output,
      (message) => this.handle(message),
    );
    this.endpoint.onClose(() => this.shutdown());
  }

  /** Sends `ready`, then serves until the host goes away */
  async serve(): Promise<void> {
    try {
      const info = await this.deps.readyInfo();
      this.endpoint.send({ type: 'ready', protocol: RELAY_PROTOCOL_VERSION, ...info });
    } catch (error) {
      this.endpoint.send({ type: 'error', message: `The relay could not start: ${(error as Error).message}` });
    }

    return this.done;
  }

  private handle(message: HostToRelayMessage): void {
    switch (message.type) {
      case 'start': {
        void this.startPlugin(message);
        break;
      }

      case 'send': {
        const child = this.plugins.get(message.plugin);
        if (child?.connected) {
          child.send(message.message as never);
        } else {
          this.endpoint.send({ type: 'error', message: `Plugin ${message.plugin} isn't running` });
        }

        break;
      }

      case 'run': {
        void this.run(message);
        break;
      }

      case 'input': {
        for (const listener of this.runs.get(message.id)?.input ?? []) listener(message.data);
        break;
      }

      case 'stop': {
        this.runs.get(message.id)?.stop?.();
        break;
      }

      case 'validateSudo': {
        this.deps.validateSudo(message.password)
          .catch(() => false)
          .then((valid) => this.endpoint.send({ type: 'sudoValid', id: message.id, valid }));
        break;
      }

      case 'shutdown': {
        this.shutdown();
        break;
      }
    }
  }

  private async startPlugin(message: Extract<HostToRelayMessage, { type: 'start' }>): Promise<void> {
    try {
      if (this.plugins.has(message.plugin)) {
        throw new Error(`Plugin ${message.plugin} is already running`);
      }

      const pluginPath = await this.deps.resolvePlugin(message.plugin, { path: message.path, version: message.version });
      const child = this.deps.forkPlugin(pluginPath, message.secureMode ?? false);
      this.plugins.set(message.plugin, child);

      child.on('message', (pluginMessage) => this.endpoint.send({ type: 'message', plugin: message.plugin, message: pluginMessage }));
      child.stdout?.on('data', (data: Buffer) => this.endpoint.send({ type: 'stdout', plugin: message.plugin, data: data.toString('utf8') }));
      child.stderr?.on('data', (data: Buffer) => this.endpoint.send({ type: 'stderr', plugin: message.plugin, data: data.toString('utf8') }));
      child.on('exit', (code) => {
        this.plugins.delete(message.plugin);
        this.endpoint.send({ type: 'exit', plugin: message.plugin, code });
      });

      this.endpoint.send({ type: 'started', id: message.id, plugin: message.plugin });
    } catch (error) {
      this.endpoint.send({ type: 'error', id: message.id, message: (error as Error).message });
    }
  }

  private async run(message: Extract<HostToRelayMessage, { type: 'run' }>): Promise<void> {
    // spawnSafe names its commands with this plugin name: how the stop handle is found
    const runName = `relay-run:${message.id}`;
    const entry: { input: Set<(data: string) => void>; stop?: () => void } = { input: new Set() };
    this.runs.set(message.id, entry);
    const unwatch = this.deps.watchCommands((command) => {
      if (command.pluginName === runName) entry.stop = command.stop;
    });

    const terminal: CommandTerminal = {
      columns: message.columns,
      rows: message.rows,
      write: (data) => this.endpoint.send({ type: 'runOutput', id: message.id, data }),
      onInput(listener) {
        entry.input.add(listener);
        return () => entry.input.delete(listener);
      },
    };

    try {
      const result = await this.deps.runCommand(message.command, message.options, runName, message.password, terminal);
      this.endpoint.send({ type: 'runExit', id: message.id, result });
    } catch (error) {
      this.endpoint.send({ type: 'error', id: message.id, message: (error as Error).message });
    } finally {
      unwatch();
      this.runs.delete(message.id);
    }
  }

  private shutdown(): void {
    for (const [plugin, child] of this.plugins) {
      this.deps.killPlugin(child);
      this.endpoint.send({ type: 'exit', plugin, code: null });
    }

    this.plugins.clear();
    for (const run of this.runs.values()) run.stop?.();
    this.finished();
  }
}
