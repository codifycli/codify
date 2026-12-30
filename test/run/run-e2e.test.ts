import { type ChildProcess, spawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';

import type { RunEvent, RunMessage } from '@codifycli/schemas';

/*
 * End-to-end: the real `codify connect --headless` starts real runs, and a fake page answers them over the session's
 * websocket (the run protocol).
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SECRET = 'a-secret-of-the-e2e-test';
const PROJECT = { type: 'project', plugins: { default: path.join(ROOT, 'test/run/fixtures/plugin.ts') } };
const MOCK = { type: 'mock', propA: 'abc', propB: 123, directory: '/home' };

type EventOf<T extends RunEvent['type']> = Extract<RunEvent, { type: T }>;
type RequestOf<K> = EventOf<'request'> & { request: Extract<EventOf<'request'>['request'], { kind: K }> };

/** A page showing one run */
class Page {
  readonly events: RunEvent[] = [];
  terminal = '';
  private seen = 0;

  constructor(private readonly ws: WebSocket, readonly sessionId: string) {
    ws.on('message', (data, isBinary) => {
      if (isBinary) this.terminal += data.toString();
      else this.events.push(JSON.parse(data.toString()));
    });
  }

  send(message: RunMessage): void {
    this.ws.send(JSON.stringify(message));
  }

  type(keys: string): void {
    this.ws.send(Buffer.from(keys));
  }

  /** The next event of the type (after the last one waited for) */
  async next<T extends RunEvent['type']>(type: T, matches: (event: EventOf<T>) => boolean = () => true): Promise<EventOf<T>> {
    await waitFor(() => {
      const idx = this.events.findIndex((e, i) => i >= this.seen && e.type === type && matches(e as EventOf<T>));
      if (idx === -1) return false;
      this.seen = idx + 1;
      return true;
    }, () => `"${type}". Events:\n${this.events.map((e) => JSON.stringify(e)).join('\n')}\nTerminal:\n${this.terminal}`);
    return this.events[this.seen - 1] as EventOf<T>;
  }

  async request<K extends string>(kind: K): Promise<RequestOf<K>> {
    return await this.next('request', (event) => event.request.kind === kind) as RequestOf<K>;
  }

  of<T extends RunEvent['type']>(type: T): Array<EventOf<T>> {
    return this.events.filter((event) => event.type === type) as Array<EventOf<T>>;
  }

  log(): string {
    return this.of('log').map(({ text }) => text).join('');
  }

  close(): void {
    this.ws.close();
  }
}

async function waitFor(check: () => boolean, describeWait: () => string, timeoutMs = 25_000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting for ${describeWait()}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/** Ink only draws what changes (spinners, the confirmation) at the end when it finds a CI server's variables */
const withoutCi = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => Object.fromEntries(
  Object.entries(env).filter(([key]) => key !== 'CI' && key !== 'CONTINUOUS_INTEGRATION' && !key.startsWith('CI_')));

describe.skipIf(process.platform === 'win32')('runs shown by the dashboard (end to end)', { timeout: 240_000 }, () => {
  let home: string;
  let server: ChildProcess;
  let port: number;
  let main: WebSocket;
  let clientId: string;
  const finishes = new Map<string, { data: { updated?: string }; success: boolean }>();

  beforeAll(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), 'codify-run-e2e-'));
    // Runs start in the home folder, and the test plugin (TypeScript) is loaded with tsx from there
    await fs.symlink(path.join(ROOT, 'node_modules'), path.join(home, 'node_modules'));
    server = spawn(path.join(ROOT, 'node_modules/.bin/tsx'), [
      '--no-warnings=ExperimentalWarning', path.join(ROOT, 'bin/dev.js'), 'connect', '--headless', '--port', '0',
    ], {
      cwd: ROOT,
      env: { ...withoutCi(process.env), CODIFY_CONNECT_SECRET: SECRET, DO_NOT_TRACK: '1', FORCE_COLOR: '0', HOME: home,
        // Runs are only saved for codify retry outside Vitest
        VITEST: '' },
      stdio: ['pipe', 'pipe', 'inherit'],
    });

    port = await new Promise<number>((resolve, reject) => {
      createInterface({ input: server.stdout! }).on('line', (line) => {
        try {
          const event = JSON.parse(line);
          if (event.event === 'ready') resolve(event.port);
          if (event.event === 'error') reject(new Error(event.message));
        } catch { /* other output */ }
      });
      server.on('exit', () => reject(new Error('codify connect exited')));
    });

    main = new WebSocket(`ws://localhost:${port}/ws`, SECRET);
    clientId = await new Promise<string>((resolve, reject) => {
      main.on('error', reject);
      main.once('message', (data) => resolve(JSON.parse(data.toString()).data.clientId));
    });
    main.on('message', (data) => {
      const message = JSON.parse(data.toString());
      if (message.key?.startsWith('finish:')) finishes.set(message.key.slice('finish:'.length), message);
    });
  }, 120_000);

  afterAll(async () => {
    main?.close();
    server?.stdin?.end();
    await fs.rm(home, { force: true, recursive: true });
  });

  const http = (url: string, body?: unknown) => fetch(`http://localhost:${port}${url}`, {
    ...(body !== undefined && { body: JSON.stringify(body), method: 'POST' }),
    headers: { Authorization: SECRET, 'Content-Type': 'application/json' },
  });

  async function start(command: string, body: Record<string, unknown>): Promise<Page> {
    const { sessionId } = await (await http('/session', { clientId })).json() as { sessionId: string };
    const ws = new WebSocket(`ws://localhost:${port}/ws/session/${sessionId}`, SECRET);
    const page = new Page(ws, sessionId);
    await new Promise((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });
    const response = await http(`/${command}/${sessionId}/start`, body);
    expect(response.status).toBeLessThan(300);
    return page;
  }

  /** What the connect server tells the page's main connection when a run ended */
  async function finished(page: Page): Promise<{ data: { updated?: string }; success: boolean }> {
    await waitFor(() => finishes.has(page.sessionId), () => 'the finish message');
    return finishes.get(page.sessionId)!;
  }

  it('says which commands the page can show itself', async () => {
    expect(await (await http('/capabilities')).json()).toMatchObject({ nativeRuns: { protocol: 1, commands: ['apply', 'destroy', 'import', 'init', 'plan', 'refresh'] } });
  });

  it('asks for values and variables, shows the plan, and applies once confirmed', async () => {
    const page = await start('apply', {
      config: [
        PROJECT,
        { type: 'variable', name: 'greeting', label: 'What to say', default: 'hi' },
        { type: 'mock', propA: '${{ greeting }}', propB: '<Replace me here!>' },
      ],
      nativeRun: 1,
    });

    expect(await page.next('start')).toMatchObject({ command: 'apply', protocol: 1 });

    const variables = await page.request('variables');
    expect(variables.request.fields).toMatchObject([{ hasDefault: true, label: 'What to say', name: 'greeting', valueType: 'text' }]);
    page.send({ id: 'q1', query: { answers: { greeting: 'hello' }, kind: 'variables' }, request: variables.id, type: 'query' });
    expect(await page.next('result')).toMatchObject({ id: 'q1', result: { errors: {}, fields: [{ name: 'greeting' }] } });
    page.send({ answer: { greeting: 'hello' }, id: variables.id, type: 'answer' });
    await page.next('closed');

    const values = await page.request('values');
    const field = values.request.resources[0].fields.find(({ label }) => label.toLowerCase() === 'prop b')!;
    expect(field).toMatchObject({ required: true, type: 'number' });
    page.send({ answer: { [field.id]: 'not a number' }, id: values.id, type: 'answer' });
    expect((await page.next('rejected')).errors).toEqual({ [field.id]: 'Must be a number' });
    page.send({ answer: { [field.id]: '42' }, id: values.id, type: 'answer' });

    const { plan } = await page.next('plan');
    expect(plan.resources).toMatchObject([{ id: 'mock', operation: 'create', type: 'mock' }]);
    expect(Object.fromEntries(plan.resources[0].parameters.map(({ name, newValue }) => [name, newValue])))
      .toMatchObject({ propA: 'hello', propB: 42 });

    const confirm = await page.request('confirm');
    expect(confirm.request).toMatchObject({ about: 'plan', message: 'Apply 1 change?' });
    page.send({ answer: 'yes', id: confirm.id, type: 'answer' });
    await page.next('rejected');
    page.send({ answer: true, id: confirm.id, type: 'answer' });

    const { result } = await page.next('applied');
    expect(result).toMatchObject({ entries: [{ id: 'mock', operation: 'create', status: 'success' }], errors: [] });
    expect(await page.next('end')).toMatchObject({ outcome: 'success' });
    expect(await page.next('exit')).toEqual({ exitCode: 0, type: 'exit' });
    expect(page.events.at(-1)!.type).toBe('exit');
    expect(page.of('progress').at(-1)!.progress!.steps).toMatchObject([{ resourceKey: 'mock', status: 'finished' }]);
  });

  it('lets the user type into a command, and keeps the channel from plugins', async () => {
    const page = await start('apply', { config: [PROJECT, { type: 'talker' }], nativeRun: 1 });
    page.send({ answer: true, id: (await page.request('confirm')).id, type: 'answer' });

    await page.next('preview', ({ preview }) => preview?.command?.command.includes('Your name?') === true
      && preview.command.acceptsInput && preview.lines.some((line) => line.includes('Your name?')));
    page.send({ active: true, type: 'interact' });
    expect(await page.next('terminal')).toMatchObject({ active: true, canLeave: true });
    await waitFor(() => page.terminal.includes('Your name?'), () => `the question. Terminal: ${page.terminal}`);
    page.type('Ada\r');

    expect(await page.next('terminal')).toMatchObject({ active: false });
    expect(await page.next('end')).toMatchObject({ outcome: 'success' });
    await page.next('exit');
    expect(page.terminal).toContain('hello Ada');
    expect(page.log()).toContain('channel=[]');
    expect(page.log()).toContain('Running command: ');
  });

  it('stops a command', async () => {
    const page = await start('apply', { config: [PROJECT, { type: 'talker' }], nativeRun: 1 });
    page.send({ answer: true, id: (await page.request('confirm')).id, type: 'answer' });
    await page.next('preview', ({ preview }) => preview?.command?.command.includes('Your name?') === true && preview.command.canStop);
    page.send({ type: 'stop-command' });

    const { result } = await page.next('applied');
    expect(result.entries).toMatchObject([{ id: 'talker', status: 'failed' }]);
    expect(result.errors).toMatchObject([{ resource: 'talker' }]);
    expect(result.errors[0].logs.join('\n')).toContain('Running command: ');
    expect(await page.next('end')).toMatchObject({ outcome: 'failed' });
    expect(await page.next('exit')).toMatchObject({ exitCode: 1 });
  });

  it('cancels, declines and reports errors', async () => {
    const [cancelled, declined, failed, planned] = await Promise.all([
      start('apply', { config: [PROJECT, MOCK], nativeRun: 1 }),
      start('apply', { config: [PROJECT, MOCK], nativeRun: 1 }),
      start('plan', { config: [PROJECT, { type: 'unknown-type' }], nativeRun: 1 }),
      start('plan', { config: [PROJECT, MOCK], nativeRun: 1 }),
    ]);

    await cancelled.request('confirm');
    cancelled.send({ type: 'cancel' });
    expect(await cancelled.next('end')).toMatchObject({ outcome: 'cancelled' });
    expect(await cancelled.next('exit')).toMatchObject({ exitCode: 0 });

    declined.send({ answer: false, id: (await declined.request('confirm')).id, type: 'answer' });
    expect(await declined.next('end')).toMatchObject({ outcome: 'cancelled' });

    expect((await failed.next('error')).error.message).toContain('unknown-type');
    expect(await failed.next('end')).toMatchObject({ outcome: 'failed' });
    expect(await failed.next('exit')).toMatchObject({ exitCode: 1 });

    expect((await planned.next('plan')).plan.resources).toHaveLength(1);
    expect(await planned.next('end')).toMatchObject({ outcome: 'success' });
    expect(planned.of('request')).toEqual([]);
  });

  it('refreshes the config: shows the change to the file, and writes it once confirmed', async () => {
    await fs.writeFile(path.join(home, 'box.json'), '["a","b"]');
    const config = [PROJECT, { type: 'box', items: ['a'] }];
    const sent = JSON.stringify(config, null, 2);

    const [saved, declined, cancelled] = await Promise.all([1, 2, 3].map(() => start('refresh', { config, nativeRun: 1, type: 'refresh' })));
    for (const page of [saved, declined, cancelled]) {
      const { files } = await page.next('files');
      expect(files).toMatchObject([{ previousFile: sent }]);
      expect(JSON.parse(files[0].newFile)).toEqual([PROJECT, { type: 'box', items: ['a', 'b'] }]);
      expect(page.of('imported')).toMatchObject([{ errors: [], resources: [{ core: { type: 'box' } }] }]);
    }

    const answer = async (page: Page, value: boolean) => {
      const { id, request } = await page.request('confirm');
      expect(request.about).toBe('files');
      page.send({ answer: value, id, type: 'answer' });
    };

    await answer(saved, true);
    expect(await saved.next('end')).toMatchObject({ outcome: 'success' });
    const { data } = await finished(saved);
    expect(JSON.parse(data.updated!)).toEqual([PROJECT, { type: 'box', items: ['a', 'b'] }]);

    await answer(declined, false);
    expect(await declined.next('end')).toMatchObject({ outcome: 'cancelled' });
    expect((await finished(declined)).data.updated).toBe(sent);

    await cancelled.request('confirm');
    cancelled.send({ type: 'cancel' });
    expect(await cancelled.next('end')).toMatchObject({ outcome: 'cancelled' });
    expect((await finished(cancelled)).data.updated).toBe(sent);

    const same = await start('refresh', { config: [PROJECT, { type: 'box', items: ['a', 'b'] }], nativeRun: 1, type: 'refresh' });
    expect(await same.next('end')).toMatchObject({ outcome: 'no_changes' });
  });

  it('imports what the user picks, everywhere on the machine or by type', async () => {
    await fs.writeFile(path.join(home, 'box.json'), '["a","b"]');
    const [all, specific, missing] = await Promise.all([
      start('import', { config: [PROJECT], nativeRun: 1, type: 'import' }),
      start('import', { config: [PROJECT], nativeRun: 1, resourceTypes: ['box'], type: 'import_specific' }),
      start('import', { config: [PROJECT], nativeRun: 1, resourceTypes: ['talker'], type: 'import_specific' }),
    ]);

    const select = await all.request('select-types');
    expect(select.request.types).toContain('box');
    all.send({ answer: ['not-in-the-list'], id: select.id, type: 'answer' });
    await all.next('rejected');
    all.send({ answer: ['box'], id: select.id, type: 'answer' });

    for (const page of [all, specific]) {
      expect(JSON.parse((await page.next('files')).files[0].newFile)).toEqual([PROJECT, { type: 'box', items: ['a', 'b'] }]);
      page.send({ answer: true, id: (await page.request('confirm')).id, type: 'answer' });
      expect(await page.next('end')).toMatchObject({ outcome: 'success' });
    }

    expect((await missing.next('imported')).errors).toEqual([expect.stringContaining('talker')]);
    expect(await missing.next('end')).toMatchObject({ outcome: 'no_changes' });
  });

  it('destroys: asks which items to remove, shows the plan, then removes them', async () => {
    await fs.writeFile(path.join(home, 'box.json'), '["a","b","c"]');
    const page = await start('destroy', { config: [PROJECT, { type: 'box', items: ['a', 'b'] }], nativeRun: 1 });

    const items = await page.request('destroy-items');
    expect(items.request).toMatchObject({ canDestroyResource: true, otherItemCount: 1, type: 'box' });
    const labels = items.request.items.map(({ label }) => label);
    expect([...labels].sort()).toEqual(['a', 'b']);
    page.send({ answer: { destroyResource: false, items: [7] }, id: items.id, type: 'answer' });
    await page.next('rejected');
    page.send({ answer: { destroyResource: false, items: [labels.indexOf('b')] }, id: items.id, type: 'answer' });

    expect((await page.next('plan')).plan.resources).toMatchObject([{ id: 'box', operation: 'modify' }]);
    const confirm = await page.request('confirm');
    expect(confirm.request).toMatchObject({ about: 'plan', message: 'Destroy 1 resource?' });
    page.send({ answer: true, id: confirm.id, type: 'answer' });

    await page.next('progress', ({ progress }) => progress?.name === 'destroy' && progress.steps.some((step) => step.resourceKey === 'box'));
    expect((await page.next('applied')).result.entries).toMatchObject([{ id: 'box', status: 'success' }]);
    expect(await page.next('end')).toMatchObject({ outcome: 'success' });
    expect(JSON.parse(await fs.readFile(path.join(home, 'box.json'), 'utf8'))).toEqual(['a', 'c']);
  });

  it('can be run again in the terminal with codify retry', async () => {
    const documentId = '00000000-0000-4000-8000-000000000001';
    const page = await start('apply', { config: [PROJECT, MOCK], documentId, nativeRun: 1 });
    page.send({ answer: true, id: (await page.request('confirm')).id, type: 'answer' });
    await page.next('exit');
    await finished(page);

    // The page's file is gone by now. Twice: the retry is saved as a run too
    for (let i = 0; i < 2; i++) {
      const { code, output } = await retry();
      expect(output).toContain('the setup you ran from the dashboard');
      expect(output).toContain('Finished applying');
      expect(code).toBe(0);
      const run = JSON.parse(await fs.readFile(path.join(home, '.codify/last-run.json'), 'utf8'));
      // Without the retry's own flags
      expect(run).toMatchObject({ argv: ['apply', '-p', path.join(home, '.codify/last-run.codify.jsonc')], documentId, status: 'succeeded' });
    }
  });

  function retry(): Promise<{ code: number | null; output: string }> {
    const child = spawn(path.join(ROOT, 'node_modules/.bin/tsx'), [
      '--no-warnings=ExperimentalWarning', path.join(ROOT, 'bin/dev.js'), 'retry', '-y', '-o', 'plain',
    ], { cwd: ROOT, env: { ...withoutCi(process.env), DO_NOT_TRACK: '1', FORCE_COLOR: '0', HOME: home, VITEST: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', (data) => { output += data; });
    child.stderr.on('data', (data) => { output += data; });
    return new Promise((resolve) => { child.on('close', (code) => resolve({ code, output })); });
  }

  it('keeps drawing in the terminal for pages that don\'t ask for the protocol', async () => {
    const page = await start('apply', { config: [PROJECT, MOCK] });
    await waitFor(() => page.terminal.includes('Apply 1 change?'), () => `the plan. Terminal: ${page.terminal}`);
    expect(page.events).toEqual([]);
    page.close();
  });
});
