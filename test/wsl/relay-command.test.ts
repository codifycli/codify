import { SpawnStatus } from '@codifycli/schemas';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

import { sendIpcMessageForResult } from '../../src/plugins/message-sender.js';
import { PluginMessage } from '../../src/plugins/plugin-message.js';
import { RelayClient } from '../../src/wsl/relay-client.js';
import { RELAY_PROTOCOL_VERSION } from '../../src/wsl/relay-protocol.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FIXTURE = path.join(ROOT, 'test/wsl/fixtures/echo-plugin.js');

/**
 * Runs `codify relay` (the WSL side of the relay is plain Linux code) in a child process over pipes, the way the
 * Windows host runs it through wsl.exe, against a fake plugin.
 */
describe.runIf(process.platform !== 'win32')('codify relay', () => {
  let client: RelayClient | undefined;

  afterEach(() => client?.close());

  function startRelay(): { client: RelayClient; exited: Promise<null | number> } {
    const child = spawn(path.join(ROOT, 'node_modules/.bin/tsx'), ['--no-warnings=ExperimentalWarning', path.join(ROOT, 'bin/dev.js'), 'relay'], {
      cwd: ROOT,
      env: { ...process.env, CODIFY_TELEMETRY_DISABLED: '1' },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const exited = new Promise<null | number>((resolve) => child.on('exit', (code) => resolve(code)));
    const relay = new RelayClient(child.stdout!, child.stdin!, () => child.stdin!.end(), 'test');
    return { client: relay, exited };
  }

  it('starts a plugin, passes its messages and runs commands', async () => {
    const started = startRelay();
    client = started.client;

    const ready = await client.waitReady(60_000);
    expect(ready.protocol).toBe(RELAY_PROTOCOL_VERSION);
    expect(ready.os).toBe(process.platform === 'darwin' ? 'macOS' : 'linux');

    const channel = await client.startPlugin('default', { path: FIXTURE }, false);
    const stdout: string[] = [];
    channel.stdout.on('data', (data) => stdout.push(data));

    const response = await sendIpcMessageForResult(PluginMessage.create('validate', { configs: [] }), channel);
    expect(response).toMatchObject({ cmd: 'validate_Response', data: { configs: [] }, status: 'success' });
    await expect.poll(() => stdout.join('')).toContain('echo plugin started');

    const output: string[] = [];
    const run = client.run('echo relayed', {}, 'default', undefined, (data) => output.push(data));
    const result = await run.result;
    expect(result).toMatchObject({ exitCode: 0, status: SpawnStatus.SUCCESS });
    expect(result.data).toContain('relayed');
    expect(output.join('')).toContain('relayed');
  }, 90_000);

  it('exits when its stdin closes', async () => {
    const started = startRelay();
    await started.client.waitReady(60_000);
    started.client.close();
    await expect(started.exited).resolves.toBe(0);
  }, 90_000);
});
