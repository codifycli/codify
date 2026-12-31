import xterm from '@xterm/headless';
import * as pty from 'node-pty';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { DOCUMENT_ID, type ScriptChunk, startFakeAgent } from './fixtures/fake-agent.js';

/*
 * End-to-end: runs the real CLI (`bin/dev.js prompt`) in a pseudo terminal against a fake agent server, and drives it
 * by waiting for text on the rendered screen. Plans and applies go through a real plugin process
 * (fixtures/plugin.ts), so the embedded plan / confirmation / apply UI is exercised too.
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PLUGIN = path.join(ROOT, 'test/prompt/fixtures/plugin.ts');
const CONFIG = JSON.stringify([
  { type: 'project', plugins: { default: PLUGIN } },
  { type: 'mock', propA: 'abc', propB: 123, directory: '/home' },
]);

class Terminal {
  private term: xterm.Terminal;
  private process: pty.IPty;
  readonly exited: Promise<number>;

  constructor(args: string[], env: Record<string, string>, size = { cols: 100, rows: 50 }) {
    this.term = new xterm.Terminal({ allowProposedApi: true, ...size, scrollback: 5000 });
    // CODIFY_E2E_CLI=<path to bin/run.js> runs a built CLI (ex: the bundle in .build) instead of the sources
    const [command, cliArgs] = process.env.CODIFY_E2E_CLI
      ? [process.execPath, [path.resolve(process.env.CODIFY_E2E_CLI), ...args]]
      : [path.join(ROOT, 'node_modules/.bin/tsx'), ['--no-warnings=ExperimentalWarning', path.join(ROOT, 'bin/dev.js'), ...args]];
    this.process = pty.spawn(command, cliArgs, {
      ...size, cwd: ROOT, env: { ...process.env, ...env, FORCE_COLOR: '0' } as Record<string, string>,
    });
    this.process.onData((data) => this.term.write(data));
    this.exited = new Promise((resolve) => this.process.onExit(({ exitCode }) => resolve(exitCode)));
  }

  screen(): string {
    const buffer = this.term.buffer.active;
    const lines: string[] = [];
    for (let i = 0; i < buffer.length; i++) lines.push(buffer.getLine(i)!.translateToString(true));
    return lines.join('\n');
  }

  async waitFor(text: RegExp | string, timeoutMs = 60_000): Promise<void> {
    const start = Date.now();
    const found = () => (typeof text === 'string' ? this.screen().includes(text) : text.test(this.screen()));
    while (!found()) {
      if (Date.now() - start > timeoutMs) {
        throw new Error(`Timed out waiting for "${text}". Screen:\n${this.screen()}`);
      }

      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    // Give the prompt that just rendered a moment to start listening for input
    await new Promise((resolve) => setTimeout(resolve, 800));
  }

  write(keys: string): void {
    this.process.write(keys);
  }

  kill(): void {
    this.process.kill();
  }
}

// The SelectInput pointer is "❯" when the terminal supports Unicode, ">" otherwise (TERM=linux)
const selected = (label: string) => new RegExp(`[>❯] ${label.replaceAll(/[$()*+.?[\\\]^{|}]/g, String.raw`\$&`)}`);

const ENV_CONTENTS = 'DATABASE_URL=postgres://me:hunter2@localhost/db\nSTRIPE_KEY="sk_test_123"\n';

const ENTER = '\r';
const DOWN = '\u001B[B';
const UP = '\u001B[A';
const CTRL_C = '\u0003';

// Windows: it starts the CLI through node_modules/.bin/tsx, a shell script there; the CLI's own Windows run is the
// launcher smoke test (windows/launcher/smoke-test.ps1)
describe.skipIf(process.platform === 'win32')('codify prompt (end to end)', { timeout: 240_000 }, () => {
  let home: string;
  let terminal: Terminal | undefined;
  let agent: Awaited<ReturnType<typeof startFakeAgent>> | undefined;

  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), 'codify-prompt-e2e-'));
  });

  afterEach(async () => {
    terminal?.kill();
    await agent?.close();
    await fs.rm(home, { recursive: true, force: true });
  });

  async function start(script: ScriptChunk[][], args: string[] = [], size?: { cols: number; rows: number }) {
    agent = await startFakeAgent(script);
    terminal = new Terminal(args, { HOME: home, CODIFY_AGENT_URL: agent.url, CODIFY_SUPABASE_URL: agent.url }, size);
    return { agent, terminal };
  }

  it('inspects the machine, respects approvals and blocked paths, then plans and applies', async () => {
    const notes = path.join(home, 'notes.txt');
    await fs.writeFile(notes, 'node 20 is pinned here\n');
    const forbidden = path.join(home, 'should-not-exist');

    const { agent, terminal } = await start([
      [{ type: 'text', text: 'Let me look at your machine first.' }, { type: 'tool', id: 'c1', name: 'run_command', input: { command: 'echo hello-from-shell' } }],
      [{ type: 'tool', id: 'c2', name: 'read_file', input: { path: notes } }],
      [{ type: 'tool', id: 'c3', name: 'run_command', input: { command: `touch ${forbidden}` } }],
      [{ type: 'tool', id: 'c4', name: 'read_file', input: { path: '~/.ssh/id_rsa' } }],
      [{ type: 'tool', id: 'c5', name: 'codify_plan', input: { config: CONFIG } }],
      [{ type: 'tool', id: 'c6', name: 'codify_apply', input: { config: CONFIG, summary: 'Install the mock resource' } }],
      [{ type: 'text', text: 'All done: the mock resource is installed.' }],
    ]);

    // `codify` with no arguments starts the chat. The first launch transpiles the whole CLI, so allow it longer.
    await terminal.waitFor('Describe a change', 120_000);
    terminal.write('install the mock resource');
    await terminal.waitFor('install the mock resource');
    terminal.write(ENTER);

    // Not on the read-only list: the user is asked, and declines
    await terminal.waitFor('Allow this command?');
    terminal.write(DOWN);
    await terminal.waitFor(selected('No'));
    terminal.write(ENTER);

    // codify_apply shows the regular plan and confirmation
    await terminal.waitFor('Apply 1 change?');
    terminal.write(ENTER);

    await terminal.waitFor('All done: the mock resource is installed.');
    const screen = terminal.screen();
    expect(screen).toContain('● Run echo hello-from-shell');
    expect(screen).toContain('hello-from-shell');
    expect(screen).toContain('The user declined to run this command.');
    expect(screen).toContain('Access to ~/.ssh/id_rsa is blocked');
    expect(screen).toContain('mock (create)');
    expect(screen).toContain('Plan  1 to create');
    expect(screen).toContain('Applied 1 change');
    await expect(fs.access(forbidden)).rejects.toThrow();

    // Requests: anonymous session, a CLI-namespaced thread, then one chat request per turn with tool results
    expect(agent.requests[0]).toMatchObject({ url: '/auth/v1/signup', apikey: expect.stringMatching(/^sb_publishable_/) });
    expect(agent.requests[1].body).toEqual({ resourceId: 'anon-user', title: 'install the mock resource', metadata: { namespace: 'cli' } });

    const chats = agent.chatRequests();
    expect(chats).toHaveLength(7);
    for (const chat of chats) {
      expect(chat.authorization).toMatch(/^Bearer /);
      expect(chat.body.memory).toEqual({ thread: 'thread-e2e', resource: 'anon-user' });
      expect(chat.body.messages).toHaveLength(1);
      expect(chat.body.machine).toMatchObject({ os: expect.any(String), arch: process.arch });
      expect(chat.body.features).toEqual(['template-exclude', 'documents', 'targets', 'document-edits']);
    }

    const toolOutput = (request: number, toolCallId: string) => chats[request].body.messages[0].parts
      .find((p: { toolCallId?: string }) => p.toolCallId === toolCallId)?.output;
    expect(toolOutput(1, 'c1')).toMatchObject({ exitCode: 0, output: 'hello-from-shell' });
    expect(toolOutput(2, 'c2')).toMatchObject({ content: expect.stringContaining('node 20') });
    expect(toolOutput(3, 'c3')).toMatchObject({ declined: expect.stringContaining('declined') });
    expect(toolOutput(4, 'c4')).toMatchObject({ error: expect.stringContaining('blocked') });
    expect(toolOutput(5, 'c5')).toMatchObject({ status: 'changes', resources: [{ id: 'mock', operation: 'create' }] });
    expect(toolOutput(6, 'c6')).toMatchObject({ status: 'applied', resources: [{ id: 'mock', result: 'installed' }] });

    // The applied config is kept with the conversation, not in a project file
    const configPath = toolOutput(6, 'c6').configPath as string;
    expect(configPath.startsWith(path.join(home, '.codify', 'sessions', 'thread-e2e'))).toBe(true);
    expect(JSON.parse(await fs.readFile(configPath, 'utf8'))).toEqual(JSON.parse(CONFIG));

    terminal.write(CTRL_C);
    await terminal.exited;
  });

  it('captures a project in a document, with its env file as a secret, and deletes it only when asked twice', async () => {
    const project = path.join(home, 'code', 'ovrtone');
    await fs.mkdir(path.join(project, '.git'), { recursive: true });
    await fs.writeFile(path.join(project, '.git', 'config'), '[remote "origin"]\n\turl = https://me:ghp_token@github.com/acme/ovrtone.git\n');
    await fs.writeFile(path.join(project, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    await fs.writeFile(path.join(project, '.env'), ENV_CONTENTS);
    const document = JSON.stringify([
      { type: 'git-repository', directory: '~/ovrtone', repository: 'https://github.com/acme/ovrtone.git' },
      { type: 'file', path: '~/ovrtone/.env', contents: '${{ secrets.file.OVRTONE_ENV }}', dependsOn: ['git-repository'] },
    ], null, 2);

    agent = await startFakeAgent([
      [{ type: 'tool', id: 'c1', name: 'scan_project', input: { project: 'ovrtone' } }],
      [{ type: 'tool', id: 'c2', name: 'save_document', input: {
        name: 'Ovrtone', config: document, summary: 'Set up the ovrtone project', env_files: [{ path: path.join(project, '.env'), secret: 'OVRTONE_ENV' }],
      } }],
      [{ type: 'tool', id: 'c3', name: 'delete_document', input: { document_id: DOCUMENT_ID } }],
      [{ type: 'text', text: 'Kept your document.' }],
    ]);
    await agent.logIn(home);
    terminal = new Terminal(['prompt', 'capture my ovrtone project in a codify file'], {
      HOME: home, CODIFY_AGENT_URL: agent.url, CODIFY_SUPABASE_URL: agent.url, CODIFY_API_URL: agent.url,
    });

    await terminal.waitFor('Create the document "Ovrtone" on your Codify dashboard?', 120_000);
    expect(terminal.screen()).toContain('+     "type": "git-repository"');
    expect(terminal.screen()).toMatch(/Save ~\/code\/ovrtone\/\.env \(2 variables\) as the encrypted secret OVRTONE_ENV/);
    expect(agent.requests.some((r) => r.url === '/v1/documents')).toBe(false);
    terminal.write(ENTER);

    // Deleting starts on "No"
    await terminal.waitFor('Delete the document "Ovrtone"?');
    await terminal.waitFor(selected('No'));
    terminal.write(ENTER);
    await terminal.waitFor('Kept your document.');

    expect(agent.requests.find((r) => r.url === '/v1/documents')?.body).toMatchObject({ name: 'Ovrtone', initialContents: document });
    expect(agent.requests.find((r) => r.url === '/rest/v1/rpc/create_variable')?.body).toMatchObject({
      p_document_id: DOCUMENT_ID, p_kind: 'secret', p_name: 'OVRTONE_ENV', p_scope: 'document', p_value: ENV_CONTENTS,
    });
    expect(agent.requests.some((r) => r.url.endsWith('/trash'))).toBe(false);

    // The agent sees the names of the variables, never a value or the token in the remote
    const chats = agent.chatRequests();
    const sent = JSON.stringify(chats.map((c) => c.body));
    expect(sent).toContain('DATABASE_URL');
    expect(sent).toContain('https://github.com/acme/ovrtone.git');
    for (const secret of ['hunter2', 'sk_test_123', 'ghp_token']) {
      expect(sent).not.toContain(secret);
      expect(terminal.screen()).not.toContain(secret);
    }

    terminal.write(CTRL_C);
    await terminal.exited;
  });

  it('exits on Ctrl+C while the agent is thinking, also after an apply', async () => {
    // An apply used to leave a SIGINT listener behind (the keep-awake helper), so Ctrl+C did nothing while the
    // agent was thinking for the rest of the session
    const { terminal } = await start([
      [{ type: 'tool', id: 'c1', name: 'codify_apply', input: { config: CONFIG, summary: 'Install the mock resource' } }],
      [{ type: 'text', text: 'Installed.' }],
      [{ type: 'hang' }],
    ], ['prompt', 'install the mock resource']);

    await terminal.waitFor('Apply 1 change?', 120_000);
    terminal.write(ENTER);
    await terminal.waitFor('Installed.');

    terminal.write('and another thing');
    await terminal.waitFor('and another thing');
    terminal.write(ENTER);
    await terminal.waitFor('Thinking');

    terminal.write(CTRL_C);
    const exited = await Promise.race([terminal.exited, new Promise((resolve) => setTimeout(() => resolve('running'), 10_000))]);
    expect(exited).not.toBe('running');
  });

  it('browses previous prompts with up and down, like a shell', async () => {
    const { agent, terminal } = await start([
      [{ type: 'text', text: 'Reply one.' }],
      [{ type: 'text', text: 'Reply two.' }],
      [{ type: 'text', text: 'Reply three.' }],
    ]);
    // The composer is the only line inside the rounded border
    const composer = () => terminal.screen().split('\n').findLast((line) => line.includes('│ ›'))?.trim();

    await terminal.waitFor('Describe a change', 120_000);
    terminal.write('first prompt');
    await terminal.waitFor('first prompt');
    terminal.write(ENTER);
    await terminal.waitFor('Reply one.');
    terminal.write('second prompt');
    await terminal.waitFor('second prompt');
    terminal.write(ENTER);
    await terminal.waitFor('Reply two.');
    await terminal.waitFor('↑↓ history');

    terminal.write(UP);
    await terminal.waitFor('│ › second prompt');
    terminal.write(UP);
    await terminal.waitFor('│ › first prompt');
    // Already at the oldest entry
    terminal.write(UP);
    await terminal.waitFor('│ › first prompt');
    expect(composer()).toMatch(/^│ › first prompt/);
    terminal.write(DOWN);
    await terminal.waitFor('│ › second prompt');
    // Past the newest entry: back to an empty prompt
    terminal.write(DOWN);
    await terminal.waitFor('│ ›  Reply…');

    // Typed text is never replaced
    terminal.write('draft');
    await terminal.waitFor('│ › draft');
    terminal.write(UP);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(composer()).toMatch(/^│ › draft/);
    terminal.write('\u007F'.repeat(5));
    await terminal.waitFor('│ ›  Reply…');

    // A recalled prompt can be sent again
    terminal.write(UP);
    await terminal.waitFor('│ › second prompt');
    terminal.write(ENTER);
    await terminal.waitFor('Reply three.');
    expect(agent.chatRequests()[2].body.messages[0]).toMatchObject({ role: 'user', parts: [{ type: 'text', text: 'second prompt' }] });

    terminal.write(CTRL_C);
    await terminal.exited;
  });

  it('waits for the answer to ask_question, and shows server errors', async () => {
    const { agent, terminal } = await start([
      [
        { type: 'text', text: 'Which version do you want?' },
        { type: 'server-tool', id: 'q1', name: 'ask_question', input: { question: 'Which Node.js version?', options: [{ label: 'Node 22 (LTS)', value: '22' }, { label: 'Node 20', value: '20' }] } },
      ],
      [{ type: 'tripwire', text: 'You\'ve used all 5 free prompts. Run `codify login` to keep going.' }],
    ], ['prompt', 'upgrade node']);

    // The prompt given on the command line is sent right away
    await terminal.waitFor('Which Node.js version?', 120_000);
    await terminal.waitFor('Node 20');
    // ask_question's server-side result must not trigger an automatic resubmit
    expect(agent.chatRequests()).toHaveLength(1);

    terminal.write(DOWN);
    await terminal.waitFor(selected('Node 20'));
    terminal.write(ENTER);
    await terminal.waitFor('used all 5 free prompts');

    const chats = agent.chatRequests();
    expect(chats).toHaveLength(2);
    expect(chats[1].body.messages[0]).toMatchObject({ role: 'user', parts: [{ type: 'text', text: 'Node 20' }] });
    expect(terminal.screen().match(/used all 5 free prompts/g)).toHaveLength(1);

    terminal.write(CTRL_C);
    await terminal.exited;
  });
  it('prints each line once in a short terminal, and continues past a server tool skipped in a mixed step', async () => {
    // In a terminal shorter than the running message, Ink used to leave a copy of every frame in the scrollback.
    // The live area now only holds the part in progress.
    const { agent, terminal } = await start([
      [
        { type: 'text', text: 'Let me check what is installed.' },
        { type: 'tool', id: 'c1', name: 'run_command', input: { command: 'echo first-check' } },
        // Mastra doesn't run a server tool requested in the same step as a client tool: it never gets a result
        { type: 'tool', id: 's1', name: 'search_parameter_completions', input: {} },
      ],
      [{ type: 'text', text: 'Looking further.' }, { type: 'tool', id: 'c2', name: 'run_command', input: { command: 'echo second-check' } }],
      [{ type: 'tool', id: 'c3', name: 'run_command', input: { command: 'echo third-check' } }],
      [{ type: 'text', text: 'Everything is checked.' }],
    ], ['prompt', 'check my machine'], { cols: 100, rows: 10 });

    await terminal.waitFor('Everything is checked.', 120_000);
    const screen = terminal.screen();
    for (const line of ['Let me check what is installed.', '● Run echo first-check', 'Look up available versions (skipped)', 'Looking further.', '● Run echo second-check', '● Run echo third-check', 'Everything is checked.']) {
      expect(screen.split(line).length - 1, line).toBe(1);
    }

    // Continued automatically after the client tool's result, without waiting on the skipped server tool
    expect(agent.chatRequests()).toHaveLength(4);

    terminal.write(CTRL_C);
    await terminal.exited;
  });

  describe('when the login has expired', () => {
    // Not the default: login.test.ts listens on that one at the same time
    const LOGIN_PORT = '51139';

    /** What the dashboard's sign-in page does: posts a new token to the CLI, with the state of the link */
    async function logInInBrowser(terminal: Terminal, accessToken: string) {
      await terminal.waitFor('Log in in your browser');
      const state = /auth\/cli\?state=([\w-]{36})/.exec(terminal.screen())![1];
      const res = await fetch(`http://localhost:${LOGIN_PORT}/`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ accessToken, state }),
      });
      expect(res.status).toBe(200);
    }

    // Nothing opens a real browser on the machine running the tests
    async function startLoggedIn(script: ScriptChunk[][], options: { args?: string[]; expires?: string } = {}) {
      const bin = path.join(home, 'bin');
      await fs.mkdir(bin);
      for (const opener of ['open', 'xdg-open']) await fs.writeFile(path.join(bin, opener), '#!/bin/sh\n', { mode: 0o755 });

      agent = await startFakeAgent(script);
      const token = await agent.logIn(home, options.expires);
      terminal = new Terminal(options.args ?? ['prompt'], {
        HOME: home, PATH: `${bin}:${process.env.PATH}`, CODIFY_AGENT_URL: agent.url, CODIFY_SUPABASE_URL: agent.url,
        CODIFY_LOGIN_PORT: LOGIN_PORT,
      });
      return { agent, terminal, token };
    }

    async function send(terminal: Terminal, text: string) {
      terminal.write(text);
      await terminal.waitFor(text);
      terminal.write(ENTER);
    }

    const savedToken = async () => JSON.parse(await fs.readFile(path.join(home, '.codify', 'credentials.json'), 'utf8')).accessToken;

    it('asks to log in again during the chat and sends the message', async () => {
      const { agent, terminal, token } = await startLoggedIn([
        [{ type: 'text', text: 'First answer.' }],
        [{ type: 'text', text: 'Second answer.' }],
      ]);
      await terminal.waitFor('Describe a change', 120_000);
      await send(terminal, 'first message');
      await terminal.waitFor('First answer.');

      agent.revoke(token);
      await send(terminal, 'second message');
      await terminal.waitFor('Your Codify login has expired. Log in again?');

      // Escape goes back from the browser step to the question
      terminal.write(ENTER);
      await terminal.waitFor('Log in in your browser');
      terminal.write('\u001B');
      await terminal.waitFor(selected('Log in'));
      terminal.write(ENTER);

      const newToken = await agent.cliToken('user-1', '1h');
      await logInInBrowser(terminal, newToken);
      await terminal.waitFor('Second answer.');

      expect(terminal.screen()).not.toContain('Invalid or expired token');
      expect(terminal.screen()).not.toContain('Log in again?');
      expect(await savedToken()).toBe(newToken);
      const [, refused, sent] = agent.chatRequests();
      expect(sent.authorization).toBe(`Bearer ${newToken}`);
      expect(sent.body).toEqual(refused.body);
      expect(agent.chatRequests()).toHaveLength(3);
    });

    it('continues the conversation on a new thread for another account', async () => {
      const { agent, terminal, token } = await startLoggedIn([
        [{ type: 'text', text: 'First answer.' }],
        [{ type: 'text', text: 'Second answer.' }],
      ]);
      await terminal.waitFor('Describe a change', 120_000);
      await send(terminal, 'first message');
      await terminal.waitFor('First answer.');

      agent.revoke(token);
      await send(terminal, 'second message');
      await terminal.waitFor('Log in again?');
      terminal.write(ENTER);
      await logInInBrowser(terminal, await agent.cliToken('user-2', '1h'));
      await terminal.waitFor('Second answer.');

      const { body } = agent.chatRequests().at(-1)!;
      expect(body.memory).toEqual({ thread: 'thread-user-2', resource: 'user-2' });
      expect(body.messages.map((m: any) => m.role)).toEqual(['user', 'assistant', 'user']);
    });

    it('explains what to do when the user does not log in, and asks again on the next message', async () => {
      const { agent, terminal, token } = await startLoggedIn([[{ type: 'text', text: 'An answer.' }]]);
      agent.revoke(token);
      await terminal.waitFor('Describe a change', 120_000);
      // Creating the thread is what fails here
      await send(terminal, 'hello there');
      await terminal.waitFor('Log in again?');
      terminal.write(DOWN);
      await terminal.waitFor(selected('Not now'));
      terminal.write(ENTER);
      await terminal.waitFor('Send your message again to log in');
      expect(agent.chatRequests()).toHaveLength(0);

      await send(terminal, 'hello again');
      await terminal.waitFor('Log in again?');
      terminal.write(ENTER);
      await logInInBrowser(terminal, await agent.cliToken('user-1', '1h'));
      await terminal.waitFor('An answer.');
    });

    it('asks before the chat starts when the saved login is too old', async () => {
      const { agent, terminal } = await startLoggedIn([[{ type: 'text', text: 'An answer.' }]], { args: ['prompt', 'hello'], expires: '-1h' });
      await terminal.waitFor('Log in again?', 120_000);
      expect(terminal.screen()).toContain('Continue as a guest');
      terminal.write(ENTER);
      await logInInBrowser(terminal, await agent.cliToken('user-1', '1h'));
      await terminal.waitFor('An answer.');
      expect(terminal.screen()).not.toContain('Not logged in');
      expect(agent.requests.some((r) => r.url.startsWith('/auth/v1/signup'))).toBe(false);
    });

    it('asks when --resume is refused, and Ctrl+C leaves while it waits for the browser', async () => {
      const { agent, terminal, token } = await startLoggedIn([], { args: ['prompt', '--resume'] });
      agent.revoke(token);
      await terminal.waitFor('Log in again?', 120_000);
      terminal.write(ENTER);
      await terminal.waitFor('Log in in your browser');
      terminal.write(CTRL_C);
      expect(await terminal.exited).toBe(130);
      expect(await savedToken()).toBe(token);
    });
  });
});
