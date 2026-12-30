import {
  ApplyNoteRequestData,
  ApplyNoteRequestDataSchema,
  CommandRequestData,
  CommandRequestDataSchema,
  CommandRequestResponseData,
  IpcMessageV2,
  IpcMessageV2Schema,
  MessageCmd,
  PressKeyToContinueRequestData,
  PressKeyToContinueRequestDataSchema,
} from '@codifycli/schemas';
import { ChildProcess, fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import { Event, ctx } from '../events/context.js';
import { ajv } from '../utils/ajv.js';
import { killProcessTree } from '../utils/register-kill-listeners.js';
import { CODIFY_SHELL_ENV } from '../utils/shell-env.js';
import {
  COMMAND_FINISHED_MESSAGE_CMD,
  COMMAND_INPUT_MESSAGE_CMD,
  COMMAND_STARTED_MESSAGE_CMD,
  COMMAND_STOP_MESSAGE_CMD,
  OUTPUT_MESSAGE_CMD,
  commandOutputMonitor,
} from './command-output-monitor.js';
import { sendIpcMessageForResult } from './message-sender.js';
import { PluginMessage } from './plugin-message.js';

export const ipcMessageValidator = ajv.compile(IpcMessageV2Schema);
export const commandRequestValidator = ajv.compile(CommandRequestDataSchema);
export const pressKeyToContinueRequestValidator = ajv.compile(PressKeyToContinueRequestDataSchema);
export const applyNoteRequestValidator = ajv.compile(ApplyNoteRequestDataSchema);

/** Plugin → CLI, no reply (plugin-core 3.9, `MessageCmd.REBOOT_REQUEST` of @codifycli/schemas 2.7) */
export const REBOOT_REQUEST_MESSAGE_CMD = 'reboot_request';

const DEFAULT_NODE_MODULES_DIR = '/usr/local/lib/codify/node_modules/'

// Find the location of the node_modules of the CLI itself. Plugins depend on a shared instance of node-pty to work (using NODE_PATH)
// ex: /Users/kevinwang/Projects/codify/node_modules/node-pty/lib/index.js
const require = createRequire(import.meta.url);
const nodePtyEntry = require.resolve('node-pty');
const nodeModulesDir = nodePtyEntry.slice(0, nodePtyEntry.lastIndexOf(`${path.sep}node-pty${path.sep}`) + 1) || DEFAULT_NODE_MODULES_DIR;

// Plugins built before the switch to node-pty import '@homebridge/node-pty-prebuilt-multiarch'. The shims folder (next to
// node_modules, at the root of the package) holds a package with that name which re-exports node-pty.
const shimsDir = path.resolve(nodeModulesDir, '..', 'shims');
const pluginNodePath = existsSync(shimsDir)
  ? [nodeModulesDir, shimsDir].join(path.delimiter)
  : nodeModulesDir;

export function returnMessageCmd(cmd: string) {
  return `${cmd}_Response`;
}

/**
 * What the CLI talks to a plugin through: the forked process itself, or a plugin started by the WSL relay
 * (RelayPluginChannel) that behaves the same (IPC messages, stdout and stderr).
 */
export interface PluginChannel {
  readonly connected: boolean;
  send(message: unknown): boolean;
  on(event: 'message', listener: (message: unknown) => void): unknown;
  removeListener(event: 'message', listener: (message: unknown) => void): unknown;
  stdout: NodeJS.EventEmitter | null;
  stderr: NodeJS.EventEmitter | null;
}

/**
 * Runs the commands a plugin asks the CLI to run (root and stdin commands, COMMAND_REQUEST). Local plugins use this
 * machine (spawn.ts); plugins in WSL use the relay, which runs them in the distro.
 */
export interface CommandRunner {
  run(command: string, options: CommandRequestData['options'], pluginName: string, password?: string): Promise<CommandRequestResponseData>;
  /** Root commands need no password (the target runs as root, or sudo has NOPASSWD) */
  isPasswordless(): Promise<boolean>;
}

export type PluginRequestOptions = {
  /** Commands the plugin asks for run here instead of on this machine */
  commandRunner?: CommandRunner;
  /** The name used in events and prompts (ex: `default (Ubuntu)`), the plugin's name by default */
  label?: string;
}

/** Forks a plugin file with the environment plugins expect (NODE_PATH for node-pty). Also used by the WSL relay. */
export function forkPlugin(pluginPath: string, secureMode: boolean): ChildProcess {
  const isTypescript = pluginPath.endsWith('.ts');
  if (isTypescript && !PluginProcess.isTsxInstalled()) {
    throw new Error('Typescript plugins are only allowed for dev mode. TS plugins are not allowed for production');
  }

  return fork(pluginPath, [], {
    detached: secureMode,
    env: {
      ...process.env,
      ...CODIFY_SHELL_ENV,
      DEBUG_COLORS: '1',
      FORCE_COLOR: '1',
      NODE_PATH: pluginNodePath,
    },
    silent: true,
    ...(isTypescript && { execArgv: ['--import', 'tsx'] }),
  });
}

export class PluginProcess {
  process: PluginChannel;
  private readonly killProcess: () => void;

  static async start(pluginPath: string, name: string, secureMode: boolean): Promise<PluginProcess> {
    ctx.log(`Starting plugin ${name}`);

    const _process = forkPlugin(pluginPath, secureMode);

    // Note: stdin is not hooked up on purpose for security purposes. Interactive commands + sudo will have to run through the parent process.
    _process.stdout!.on('data', (message) => ctx.pluginStdout(name, message.toString('utf8')));
    _process.stderr!.on('data', (message) => ctx.pluginStderr(name, message.toString('utf8')));
    // Codify ends plugins itself (dispose, exit): on Windows taskkill /F makes that exit code 1, which isn't a crash
    let stopping = false;
    _process.on('exit', (code) => {
      // Never throw here: an exception in an event listener takes the whole CLI down (the chat too)
      if (code && !stopping) {
        ctx.pluginStderr(name, `Plugin ${name} exited with code ${code}\n`);
      }
    })

    // Windows: the plugin's shells and commands too (they don't end with it there)
    return PluginProcess.attach(_process, name, () => {
      stopping = true;
      killProcessTree(_process, 9);
    });
  }

  /** A plugin reached through a channel that isn't a local child process (the WSL relay) */
  static attach(channel: PluginChannel, name: string, kill: () => void, options: PluginRequestOptions = {}): PluginProcess {
    commandOutputMonitor.attach();
    PluginProcess.handleRequests(channel, name, options);
    return new PluginProcess(channel, kill);
  }

  constructor(process: PluginChannel, kill?: () => void) {
    this.process = process;
    this.killProcess = kill ?? (() => killProcessTree(process as ChildProcess, 9));
  }

  private static handleRequests(process: PluginChannel, name: string, options: PluginRequestOptions = {}) {
    // Events and prompts name the plugin with its label (a WSL plugin and the host's plugin are both `default`)
    const pluginName = options.label ?? name;
    // Listen for incoming sudo incoming sudo requests
    process.on('message', (message) => {
      if (!PluginProcess.isIpcMessage(message)) {
        throw new Error(`Invalid message from plugin. ${JSON.stringify(message, null, 2)}`);
      }

      // The plugin's stdout (plugin-core >= 2.3.0): same channel as the other messages, so it stays in order with them
      if (message.cmd === OUTPUT_MESSAGE_CMD) {
        const data = message.data as { data?: unknown };
        if (typeof data?.data === 'string') {
          ctx.pluginStdout(pluginName, data.data);
        }

        return;
      }

      // Commands run by the plugin (plugin-core >= 2.2.0). The user can type into them or stop them from the CLI
      if (message.cmd === COMMAND_STARTED_MESSAGE_CMD) {
        const data = message.data as { acceptsInput?: boolean; canStop?: boolean; command?: unknown; cwd?: unknown; id?: unknown };
        if (typeof data?.id !== 'string' || typeof data.command !== 'string') {
          return;
        }

        const { id } = data;
        const send = (cmd: string, payload: Record<string, unknown>) => {
          if (process.connected) {
            process.send({ cmd, data: { id, ...payload }, requestId: randomUUID() });
          }
        };

        ctx.commandStarted({
          command: data.command,
          cwd: typeof data.cwd === 'string' ? data.cwd : undefined,
          key: `${pluginName}:${id}`,
          pluginName,
          startedAt: Date.now(),
          stop: data.canStop ? () => send(COMMAND_STOP_MESSAGE_CMD, {}) : undefined,
          write: data.acceptsInput ? (input) => send(COMMAND_INPUT_MESSAGE_CMD, { data: input }) : undefined,
        });

        return;
      }

      if (message.cmd === COMMAND_FINISHED_MESSAGE_CMD) {
        const data = message.data as { exitCode?: unknown; id?: unknown };
        if (typeof data?.id === 'string') {
          ctx.commandFinished(`${pluginName}:${data.id}`, typeof data.exitCode === 'number' ? data.exitCode : 1);
        }

        return;
      }

      if (message.cmd === MessageCmd.COMMAND_REQUEST) {
        const { data, requestId } = message;
        if (!commandRequestValidator(data)) {
          throw new Error(`Invalid command request from plugin ${pluginName}. ${JSON.stringify(commandRequestValidator.errors, null, 2)}`);
        }

        // Send out command completed
        ctx.once(Event.COMMAND_REQUEST_GRANTED, (_pluginName, data) => {
          if (_pluginName === pluginName) {
            process.send({
              cmd: returnMessageCmd(MessageCmd.COMMAND_REQUEST),
              requestId,
              data
            })
          }
        })

        return ctx.commandRequested(pluginName, data as unknown as CommandRequestData, options.commandRunner);
      }

      if (message.cmd === MessageCmd.PRESS_KEY_TO_CONTINUE_REQUEST) {
        const { data, requestId } = message;
        if (!pressKeyToContinueRequestValidator(data)) {
          throw new Error(`Invalid press key to continue request from plugin ${pluginName}. ${JSON.stringify(pressKeyToContinueRequestValidator.errors, null, 2)}`);
        }

        ctx.once(Event.PRESS_KEY_TO_CONTINUE_COMPLETED, (_pluginName) => {
          if (_pluginName === pluginName) {
            process.send({
              cmd: returnMessageCmd(MessageCmd.PRESS_KEY_TO_CONTINUE_REQUEST),
              requestId,
              data: {},
            })
          }
        })

        return ctx.pressToContinueRequested(pluginName, data as unknown as PressKeyToContinueRequestData);
      }


      if (message.cmd === MessageCmd.APPLY_NOTE_REQUEST) {
        const { data, requestId } = message;
        if (!applyNoteRequestValidator(data)) {
          throw new Error(`Invalid apply note request from plugin ${pluginName}. ${JSON.stringify(applyNoteRequestValidator.errors, null, 2)}`);
        }

        process.send({
          cmd: returnMessageCmd(MessageCmd.APPLY_NOTE_REQUEST),
          requestId,
          data: {},
        });

        return ctx.applyNoteRequested(pluginName, data as unknown as ApplyNoteRequestData);
      }

      // The machine must restart before the apply can go on (plugin-core 3.9, schemas 2.7). No reply.
      if (message.cmd === REBOOT_REQUEST_MESSAGE_CMD) {
        const data = (message.data ?? {}) as { reason?: unknown; resourceType?: unknown };
        ctx.rebootRequested(pluginName, {
          reason: typeof data.reason === 'string' ? data.reason.slice(0, 500) : undefined,
          resourceType: typeof data.resourceType === 'string' ? data.resourceType : undefined,
        });
        return;
      }

      if (message.cmd === MessageCmd.CODIFY_CREDENTIALS_REQUEST) {
        if (name !== 'default') {
          throw new Error(`Only the default Codify plugin is able to request Codify credentials. ${pluginName}`);
        }

        const { requestId } = message;

        // Send out credentials granted events
        ctx.once(Event.CODIFY_LOGIN_CREDENTIALS_COMPLETED, (_pluginName, credentials) => {
          if (_pluginName === pluginName) {
            process.send({
              cmd: returnMessageCmd(MessageCmd.CODIFY_CREDENTIALS_REQUEST),
              requestId,
              data: credentials,
            })
          }
        })

        return ctx.codifyLoginRequested(pluginName);
      }
    })
  }

  sendMessage(message: IpcMessageV2): void {
    this.process.send(message);
  }

  // Tsx is only installed for dev builds. Only allow typescript plugins for testing.
  static isTsxInstalled(): boolean {
    try {
      require.resolve('tsx');
    } catch {
      return false;
    }

    return true;
  }

  sendMessageForResult(cmd: string, data: unknown): Promise<PluginMessage> {
    const message = PluginMessage.create(cmd, data);
    return sendIpcMessageForResult(message, this.process);
  }
  
  private static isIpcMessage(message: unknown): message is IpcMessageV2 {
    return ipcMessageValidator(message);
  }

  kill() {
    this.killProcess();
  }
}

