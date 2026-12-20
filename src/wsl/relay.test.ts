import { SpawnStatus } from '@codifycli/schemas';
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';

import { sendIpcMessageForResult } from '../plugins/message-sender.js';
import { PluginMessage } from '../plugins/plugin-message.js';
import type { RunningCommand } from '../plugins/running-command.js';
import type { CommandTerminal } from '../utils/spawn.js';
import { RelayClient } from './relay-client.js';
import { LineDecoder, RELAY_PROTOCOL_VERSION, encodeMessage } from './relay-protocol.js';
import { RelayServer, type RelayServerDeps } from './relay-server.js';

/** A plugin that answers every request with `<cmd>_Response` and the data it got */
function fakeChild(): ChildProcess & { sent: unknown[] } {
  const child = new EventEmitter() as ChildProcess & { sent: unknown[] };
  child.sent = [];
  Object.assign(child, {
    connected: true,
    stderr: new EventEmitter(),
    stdout: new EventEmitter(),
    send(message: { cmd: string; data: unknown; requestId: string }) {
      child.sent.push(message);
      setImmediate(() => child.emit('message', { cmd: `${message.cmd}_Response`, data: message.data, requestId: message.requestId, status: 'success' }));
      return true;
    },
  });
  return child;
}

function connect(overrides: Partial<RelayServerDeps> = {}) {
  const hostToRelay = new PassThrough();
  const relayToHost = new PassThrough();
  const children: Array<ReturnType<typeof fakeChild>> = [];
  const commandListeners = new Set<(command: RunningCommand) => void>();
  const killPlugin = vi.fn();

  const deps: RelayServerDeps = {
    async readyInfo() {
      return { arch: 'x64', distro: 'Ubuntu', os: 'linux', osRelease: { id: 'ubuntu', idLike: ['debian'] }, passwordlessSudo: false, version: '9.9.9' };
    },
    async resolvePlugin(name, spec) {
      return spec.path ?? `/cache/${name}/${spec.version}/index.js`;
    },
    forkPlugin() {
      const child = fakeChild();
      children.push(child);
      return child;
    },
    killPlugin,
    async runCommand(command, _options, pluginName, password, terminal: CommandTerminal) {
      let stopped = false;
      for (const listener of commandListeners) listener({ command, key: 'k', pluginName, startedAt: 0, stop: () => { stopped = true; } });
      terminal.write(`running ${command} with ${password}\n`);
      const typed = await new Promise<string>((resolve) => {
        const stop = terminal.onInput((data) => {
          stop();
          resolve(data);
        });
      });
      return { data: `typed ${typed}`, exitCode: stopped ? 130 : 0, status: stopped ? SpawnStatus.ERROR : SpawnStatus.SUCCESS };
    },
    watchCommands(listener) {
      commandListeners.add(listener);
      return () => commandListeners.delete(listener);
    },
    async validateSudo(password) {
      return password === 'secret';
    },
    ...overrides,
  };

  const server = new RelayServer(hostToRelay, relayToHost, deps);
  const served = server.serve();
  const kill = vi.fn(() => hostToRelay.end());
  const client = new RelayClient(relayToHost, hostToRelay, kill, 'Ubuntu');
  return { children, client, kill, killPlugin, served };
}

describe('Relay protocol', () => {
  it('splits messages across chunks and sets noise aside', () => {
    const messages: unknown[] = [];
    const noise: string[] = [];
    const decoder = new LineDecoder((m) => messages.push(m), (line) => noise.push(line));

    const encoded = encodeMessage({ type: 'stop', id: 'a' });
    decoder.push('Welcome to Ubuntu\n' + encoded.slice(0, 5));
    decoder.push(encoded.slice(5) + '{"no":"type"}\r\n');
    decoder.push(encodeMessage({ type: 'shutdown' }).trimEnd());
    decoder.end();

    expect(messages).toEqual([{ type: 'stop', id: 'a' }, { type: 'shutdown' }]);
    expect(noise).toEqual(['Welcome to Ubuntu', '{"no":"type"}']);
  });

  it('says it is ready with its protocol version and the distro', async () => {
    const { client } = connect();
    const ready = await client.waitReady(5000);
    expect(ready).toMatchObject({ protocol: RELAY_PROTOCOL_VERSION, distro: 'Ubuntu', osRelease: { id: 'ubuntu' } });
  });

  it('refuses a relay that speaks another protocol', async () => {
    const hostToRelay = new PassThrough();
    const relayToHost = new PassThrough();
    const client = new RelayClient(relayToHost, hostToRelay, () => {}, 'Ubuntu');
    relayToHost.write(encodeMessage({ arch: 'x64', os: 'linux', passwordlessSudo: false, protocol: RELAY_PROTOCOL_VERSION + 1, type: 'ready', version: '10.0.0' }));
    await expect(client.waitReady(5000)).rejects.toThrow(/speaks another protocol/);
  });

  it('starts a plugin and passes its messages both ways', async () => {
    const { children, client } = connect();
    await client.waitReady(5000);
    const channel = await client.startPlugin('default', { version: 'latest' }, false);

    const response = await sendIpcMessageForResult(PluginMessage.create('initialize', { verbosityLevel: 0 }), channel);
    expect(response).toMatchObject({ cmd: 'initialize_Response', data: { verbosityLevel: 0 }, status: 'success' });
    expect(children[0].sent).toHaveLength(1);

    const stdout: string[] = [];
    channel.stdout.on('data', (data) => stdout.push(data));
    children[0].stdout!.emit('data', Buffer.from('hello'));
    await new Promise((resolve) => setImmediate(resolve));
    expect(stdout).toEqual(['hello']);
  });

  it('reports a plugin that could not start', async () => {
    const { client } = connect({ async resolvePlugin() { throw new Error('offline'); } });
    await client.waitReady(5000);
    await expect(client.startPlugin('default', { version: 'latest' }, false)).rejects.toThrow('offline');
  });

  it('runs a command, streams its output and passes keystrokes', async () => {
    const { client } = connect();
    await client.waitReady(5000);
    const output: string[] = [];
    const run = client.run('apt-get install -y git', { requiresRoot: true }, 'default', 'secret', (data) => output.push(data));
    await vi.waitFor(() => expect(output).toEqual(['running apt-get install -y git with secret\n']));

    run.input('y');
    await expect(run.result).resolves.toEqual({ data: 'typed y', exitCode: 0, status: SpawnStatus.SUCCESS });
  });

  it('stops a running command', async () => {
    const { client } = connect();
    await client.waitReady(5000);
    const output: string[] = [];
    const run = client.run('sleep 100', {}, 'default', undefined, (data) => output.push(data));
    await vi.waitFor(() => expect(output).toHaveLength(1));

    run.stop();
    run.input('x');
    await expect(run.result).resolves.toMatchObject({ exitCode: 130 });
  });

  it('checks sudo passwords in the distro', async () => {
    const { client } = connect();
    await client.waitReady(5000);
    await expect(client.validateSudo('secret')).resolves.toBe(true);
    await expect(client.validateSudo('wrong')).resolves.toBe(false);
  });

  it('kills the plugins and finishes when the host goes away', async () => {
    const { client, killPlugin, served } = connect();
    await client.waitReady(5000);
    const channel = await client.startPlugin('default', { version: 'latest' }, false);

    client.close();
    await served;
    expect(killPlugin).toHaveBeenCalledTimes(1);
    expect(channel.connected).toBe(false);
  });
});
