import { createServer } from 'node:http';
import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';

import { exitWithParent, headlessSecret, isCloudMachine, listenHeadless, writeEvent } from './headless.js';

describe('codify connect --headless', () => {
  it('reads the secret from the environment and refuses short ones', () => {
    expect(headlessSecret({ CODIFY_CONNECT_SECRET: 'a'.repeat(32) })).toBe('a'.repeat(32));
    expect(() => headlessSecret({})).toThrow('CODIFY_CONNECT_SECRET');
    expect(() => headlessSecret({ CODIFY_CONNECT_SECRET: 'short' })).toThrow('at least 16 characters');
  });

  it('writes one JSON event per line', () => {
    const out = new PassThrough();
    let written = '';
    out.on('data', (chunk) => { written += chunk; });
    writeEvent({ event: 'ready', port: 51_040 }, out);
    expect(written).toBe('{"event":"ready","port":51040}\n');
  });

  it('reports the port it listens on, also when asked for any free one', async () => {
    const server = createServer();
    const port = await listenHeadless(server, 0);
    expect(port).toBeGreaterThan(0);
    await new Promise((resolve) => { server.close(resolve); });
  });

  it('fails instead of asking when the port is in use', async () => {
    const first = createServer();
    const port = await listenHeadless(first, 0);
    await expect(listenHeadless(createServer(), port)).rejects.toThrow();
    await new Promise((resolve) => { first.close(resolve); });
  });

  it('exits when the parent process is gone', async () => {
    vi.useFakeTimers();
    const exit = vi.fn();
    const stop = exitWithParent({ port: 0, parentPid: 2 ** 22 + 12_345 }, exit);
    vi.advanceTimersByTime(1100);
    expect(exit).toHaveBeenCalled();
    stop();
    vi.useRealTimers();
  });

  it('keeps running when detached, even if stdin ends', () => {
    const exit = vi.fn();
    const stop = exitWithParent({ detached: true, port: 0 }, exit);
    process.stdin.emit('end');
    expect(exit).not.toHaveBeenCalled();
    stop();
  });

  it('knows a cloud test machine from its environment', () => {
    expect(isCloudMachine({ CODIFY_CLOUD_MACHINE: '1' })).toBe(true);
    expect(isCloudMachine({})).toBe(false);
  });
});
