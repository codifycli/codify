import { connect } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';

import { RUN_CHANNEL_ENV, RUN_TOKEN_ENV, takeRunChannelAddress } from '../run/run-address.js';
import { RunChannel } from '../run/run-channel.js';
import { SecretRedactor } from '../utils/secret-redactor.js';
import { RunServer, wantsNativeRun } from './run-server.js';

const until = async (check: () => boolean) => {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 10));
  expect(check()).toBe(true);
};

describe('RunServer', () => {
  let server: RunServer;
  const lines: string[] = [];

  afterEach(async () => {
    lines.length = 0;
    await server.close();
  });

  const start = async () => {
    server = await RunServer.start((line) => lines.push(line));
    return { path: server.env()[RUN_CHANNEL_ENV], token: server.env()[RUN_TOKEN_ENV] };
  };

  it('passes lines on both ways, and keeps messages until the run connects', async () => {
    const address = await start();
    server.send('{"type":\n"cancel"}');
    const channel = await RunChannel.connect(address);
    const messages: unknown[] = [];
    channel.onMessage((message) => messages.push(message));

    server.send('not json');
    server.send('{"type":"made-up"}');
    server.send('{"type":"stop-command"}');
    await until(() => messages.length === 2);
    expect(messages).toEqual([{ type: 'cancel' }, { type: 'stop-command' }]);

    const text = 'é'.repeat(100_000);
    await channel.send({ text, type: 'log' });
    channel.close();
    await server.drained();
    expect(lines.map((line) => JSON.parse(line))).toEqual([{ text, type: 'log' }]);
  });

  it('refuses a wrong token, and a second connection', async () => {
    const address = await start();
    const isRefused = (token: unknown) => new Promise<boolean>((resolve) => {
      let isConnected = false;
      const socket = connect(address.path, () => {
        isConnected = true;
        socket.write(`${JSON.stringify({ token })}\n{"type":"end"}\n`);
      });
      socket.on('error', () => resolve(true));
      socket.on('close', () => resolve(true));
      socket.resume();
      // Windows waits up to 30 seconds for a pipe that doesn't accept connections anymore, instead of failing
      setTimeout(() => {
        resolve(!isConnected);
        socket.destroy();
      }, 1000).unref();
    });

    expect(await isRefused('x'.repeat(64))).toBe(true);
    expect(await isRefused('é'.repeat(64))).toBe(true);
    expect(await isRefused(undefined)).toBe(true);
    await RunChannel.connect(address);
    server.send('{}');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await isRefused(address.token)).toBe(true);
    expect(lines).toEqual([]);
  });

  it('masks secrets', async () => {
    const channel = await RunChannel.connect(await start());
    SecretRedactor.register('hunter2-secret');
    await channel.send({ text: 'the password is hunter2-secret', type: 'log' });
    await until(() => lines.length === 1);
    expect(lines[0]).not.toContain('hunter2');
  });

  it('takes the address out of the environment', () => {
    const env = { [RUN_CHANNEL_ENV]: '/tmp/x', [RUN_TOKEN_ENV]: 'abc', PATH: '/bin' };
    expect(takeRunChannelAddress(env)).toEqual({ path: '/tmp/x', token: 'abc' });
    expect(env).toEqual({ PATH: '/bin' });
    expect(takeRunChannelAddress(env)).toEqual({ path: '/tmp/x', token: 'abc' });
  });

  it('is only used when the page asks for it', () => {
    expect(wantsNativeRun('apply', { nativeRun: 1 })).toBe(true);
    expect(wantsNativeRun('apply', {})).toBe(false);
    expect(wantsNativeRun('apply', { nativeRun: 2 })).toBe(false);
    expect(wantsNativeRun('refresh', { nativeRun: 1 })).toBe(true);
    expect(wantsNativeRun('test', { nativeRun: 1 })).toBe(false);
  });
});
