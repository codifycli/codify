import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ctx, Event } from '../events/context.js';
import { VerbosityLevel } from '../utils/verbosity-level.js';
import {
  CommandOutputMonitor,
  isPromptLike,
  LOG_LINES,
  PREVIEW_AFTER_MS,
  PREVIEW_LINES,
  PROMPT_IDLE_MS,
  RECENT_LINES,
  SLOW_RESOURCE_AFTER_MS,
} from './command-output-monitor.js';
import type { RunningCommand, SlowResourceState } from './command-output-monitor.js';

describe('CommandOutputMonitor', () => {
  let monitor: CommandOutputMonitor;
  let shown: string[];
  let states: Array<null | SlowResourceState>;
  const onOutput = (text: string) => shown.push(text);
  const onSlowResource = (state: null | SlowResourceState) => states.push(state);

  beforeEach(() => {
    vi.useFakeTimers();
    VerbosityLevel.set(0);
    monitor = new CommandOutputMonitor();
    monitor.attach();
    shown = [];
    states = [];
    ctx.on(Event.OUTPUT, onOutput);
    ctx.on(Event.SLOW_RESOURCE, onSlowResource);
  });

  afterEach(() => {
    monitor.detach();
    ctx.off(Event.OUTPUT, onOutput);
    ctx.off(Event.SLOW_RESOURCE, onSlowResource);
    VerbosityLevel.set(0);
    ctx.previewsCommands = false;
    vi.useRealTimers();
  });

  const output = (text: string) => ctx.emitter.emit(Event.PLUGIN_STDOUT, 'default', text);
  const start = (command: string, extra: Partial<RunningCommand> = {}): RunningCommand => {
    const running = { command, key: `default:${command}`, pluginName: 'default', startedAt: Date.now(), ...extra };
    ctx.commandStarted(running);
    return running;
  };

  it('Hides command output in non-verbose mode and shows it in verbose mode', () => {
    output('hidden\n');
    expect(shown).toEqual([]);

    VerbosityLevel.set(3);
    output('visible\n');
    expect(shown).toEqual(['visible\n']);
  });

  it('Shows verbose output as a terminal would end up showing it, but raw while the user interacts with a command', () => {
    VerbosityLevel.set(3);
    const command = start('npm install', { write() {} });
    shown = [];
    for (let i = 0; i < 300; i++) {
      output(`\u001B[1G${'⠋⠙⠹⠸'[i % 4]}\u001B[0K`);
    }

    output('\u001B[1G\u001B[0Kadded 12 packages\n');
    for (let i = 0; i <= 100; i += 10) {
      output(`\rprogress ${i}%`);
    }

    expect(shown).toEqual(['added 12 packages\n']);

    // The last line has no newline: shown when the command finishes
    ctx.commandFinished(command.key, 0);
    expect(shown).toEqual(['added 12 packages\n', 'progress 100%\n']);

    // Attached: the terminal gets the output as is
    const attached = start('read answer', { write() {} });
    monitor.attachTo(attached);
    shown = [];
    output('\u001B[1G⠙\u001B[0K');
    expect(shown).toEqual(['\u001B[1G⠙\u001B[0K']);
  });

  it('Prints every command without a preview, and only sudo commands (or all in verbose mode) with one', () => {
    start('brew install git', { cwd: '/tmp' });
    expect(shown).toEqual(['Running command: brew install git (/tmp)\n']);

    ctx.previewsCommands = true;
    shown = [];
    start('brew install jq', { key: 'cli:3' });
    start('apt-get install -y curl', { key: 'cli:1', requiresRoot: true });
    expect(shown).toEqual(['Running command: sudo apt-get install -y curl\n']);

    VerbosityLevel.set(3);
    shown = [];
    start('brew install git', { cwd: '/tmp', key: 'cli:2' });
    expect(shown).toEqual(['Running command: brew install git (/tmp)\n']);
  });

  it('Shows the command of the resource being applied as soon as it starts, and keeps the last one until the next', async () => {
    monitor.watch('nvm');
    const install = start('nvm install 22', { stop() {}, write() {} });
    expect(states.at(-1)).toMatchObject({
      command: { acceptsInput: true, canStop: true, command: 'nvm install 22' },
      lines: [],
      slow: false,
    });

    output('Downloading...\n');
    await vi.advanceTimersByTimeAsync(PREVIEW_AFTER_MS);
    expect(states.at(-1)).toMatchObject({ lines: ['Downloading...'] });

    // Finished: still named, but it can't be typed into or stopped any more
    ctx.commandFinished(install.key, 0);
    output('Done\n');
    await vi.advanceTimersByTimeAsync(PREVIEW_AFTER_MS);
    expect(states.at(-1)).toMatchObject({ command: { acceptsInput: false, canStop: false, command: 'nvm install 22' } });

    start('nvm alias default 22');
    expect(states.at(-1)).toMatchObject({ command: { command: 'nvm alias default 22' } });

    // The Plain reporter still prints resources that take more than a minute
    await vi.advanceTimersByTimeAsync(SLOW_RESOURCE_AFTER_MS);
    expect(states.at(-1)).toMatchObject({ slow: true });
  });

  it('Previews the last commands started during a plan', async () => {
    const commands: Array<null | string[]> = [];
    const onPreview = (list: null | string[]) => commands.push(list);
    ctx.on(Event.COMMAND_PREVIEW, onPreview);

    const preview = monitor.watchCommands();
    for (let i = 1; i <= 7; i++) {
      start(`check ${i}`, { key: `default:${i}`, requiresRoot: i === 7 });
    }

    expect(commands).toEqual([]);
    await vi.advanceTimersByTimeAsync(PREVIEW_AFTER_MS);
    expect(commands.at(-1)).toHaveLength(PREVIEW_LINES);
    expect(commands.at(-1)).toEqual(['check 3', 'check 4', 'check 5', 'check 6', 'sudo check 7']);

    preview.finish();
    expect(commands.at(-1)).toBeNull();
    ctx.off(Event.COMMAND_PREVIEW, onPreview);
  });

  it('Shows a preview of a resource that takes more than a minute, without printing anything', async () => {
    const handle = monitor.watch('homebrew');
    start('brew install --cask docker', { stop() {}, write() {} });
    shown = [];

    for (let i = 1; i <= 30; i++) {
      output(`line ${i}\n`);
    }

    output('Downloading 10%\rDownloading 50%');

    await vi.advanceTimersByTimeAsync(SLOW_RESOURCE_AFTER_MS);

    expect(states.at(-1)).toMatchObject({
      command: { acceptsInput: true, canStop: true, command: 'brew install --cask docker' },
      lines: [...Array.from({ length: RECENT_LINES - 1 }, (_, i) => `line ${i + 12}`), 'Downloading 50%'],
      resourceId: 'homebrew',
      waitingForInput: false,
    });

    // The preview follows the output, but the output itself is not printed (it would fill the scrollback)
    output('\rDownloading 100%\n');
    await vi.advanceTimersByTimeAsync(200);
    expect(states.at(-1)!.lines.at(-1)).toEqual('Downloading 100%');
    expect(shown).toEqual([]);

    handle.finish();
    expect(states.at(-1)).toBeNull();

    // The next resource starts hidden again
    monitor.watch('git');
    output('next\n');
    await vi.advanceTimersByTimeAsync(200);
    expect(states.at(-1)).toBeNull();
  });

  it('Does not show a preview for resources that finish right away', async () => {
    const handle = monitor.watch('nvm');
    output('Installing...\n');

    await vi.advanceTimersByTimeAsync(PREVIEW_AFTER_MS - 1);
    handle.finish();
    await vi.advanceTimersByTimeAsync(SLOW_RESOURCE_AFTER_MS);

    expect(states).toEqual([]);
  });

  it('Shows the preview early when the output stops on a prompt', async () => {
    monitor.watch('pyenv');
    start('pyenv install 3.12', { write() {} });
    output('Installing Python 3.12\n');
    output('Do you want to continue? [y/N] ');

    await vi.advanceTimersByTimeAsync(PROMPT_IDLE_MS);

    expect(states.at(-1)).toMatchObject({
      lines: ['Installing Python 3.12', 'Do you want to continue? [y/N]'],
      waitingForInput: true,
    });

    // Answered: not waiting anymore
    output('y\nInstalling...\n');
    await vi.advanceTimersByTimeAsync(SLOW_RESOURCE_AFTER_MS);
    expect(states.at(-1)).toMatchObject({ waitingForInput: false });
  });

  it('Does not detect prompts while output keeps coming, without a prompt or without a running command', async () => {
    monitor.watch('homebrew');
    const command = start('brew update');
    output('Continue? ');
    await vi.advanceTimersByTimeAsync(PROMPT_IDLE_MS - 1);
    output('yes\n==> Pouring git--2.47.bottle.tar.gz\n');
    await vi.advanceTimersByTimeAsync(PROMPT_IDLE_MS * 2);

    ctx.commandFinished(command.key, 0);
    output('Password:');
    await vi.advanceTimersByTimeAsync(PROMPT_IDLE_MS);

    expect(states.some((state) => state?.waitingForInput)).toBe(false);
  });

  it('Does not show a preview while the user is interacting with a command that has the terminal', async () => {
    monitor.watch('github-cli');
    const command = start('gh auth login', { hasTerminal: true });
    await vi.advanceTimersByTimeAsync(SLOW_RESOURCE_AFTER_MS * 2);
    expect(states.every((state) => state === null)).toBe(true);

    ctx.commandFinished(command.key, 0);
    await vi.advanceTimersByTimeAsync(SLOW_RESOURCE_AFTER_MS);
    expect(states.at(-1)).toMatchObject({ resourceId: 'github-cli', waitingForInput: false });
  });

  it('Shows the output of the command the user is attached to, until it finishes', () => {
    monitor.watch('ssh-key');
    const command = start('ssh-keygen', { write() {} });
    shown = [];

    monitor.attachTo(command);
    output('Enter passphrase: ');
    expect(shown).toEqual(['Enter passphrase: ']);
    expect(monitor.isAttachedTo(command.key)).toBe(true);

    ctx.commandFinished(command.key, 0);
    output('after\n');
    expect(monitor.isAttachedTo(command.key)).toBe(false);
    expect(shown).toEqual(['Enter passphrase: ']);
  });

  it('Tracks the command running now', () => {
    const first = start('first');
    const second = start('second');
    expect(monitor.currentCommand()?.command).toEqual('second');

    ctx.commandFinished(second.key, 0);
    expect(monitor.currentCommand()?.command).toEqual('first');

    ctx.commandFinished(first.key, 0);
    expect(monitor.currentCommand()).toBeUndefined();
  });

  it('Keeps a bounded line in progress', () => {
    monitor.watch('xcode-tools');
    for (let i = 0; i < 1000; i++) {
      output('#'.repeat(100));
    }

    expect(monitor.recentLines()[0].length).toBeLessThanOrEqual(4096);
  });

  it('Keeps the logs of a resource as a terminal shows them, with the commands it ran', () => {
    const watched = monitor.watch('project-install');
    start('npm install', { cwd: '/repo' });
    // npm: spinner frames redrawn with cursor to line start, a progress bar redrawn with \r, colors, blank lines
    for (const chunk of [
      '\u001B[1G⠙\u001B[0K', '\u001B[1G⠹\u001B[0K', '\u001B[1G\u001B[0K\n',
      'added 12 packages in 2s\n', '\n\n',
      'progress 10%\rprogress 50%\rprogress 100%\n',
      '\u001B[33mnpm warn\u001B[39m deprecated inflight@1.0.6\n',
    ]) {
      output(chunk);
    }

    start('npm run build');
    output('Building');

    const lines = [
      'added 12 packages in 2s',
      'progress 100%',
      'npm warn deprecated inflight@1.0.6',
      'Building',
    ];
    expect(monitor.recentLines()).toEqual(lines);
    expect(watched.finish()).toEqual([
      'Running command: npm install (/repo)',
      ...lines.slice(0, 3),
      'Running command: npm run build',
      'Building',
    ]);
  });

  it('Keeps the last LOG_LINES lines of logs', () => {
    const watched = monitor.watch('homebrew');
    for (let i = 0; i < 100; i++) {
      output(`line ${i}\n`);
    }

    const logs = watched.finish();
    expect(logs).toHaveLength(LOG_LINES);
    expect(logs.at(-1)).toEqual('line 99');
  });

  it('Keeps escape sequences that are split between chunks out of the logs', () => {
    const watched = monitor.watch('nvm');
    for (const chunk of ['\u001B[32mDown', 'loaded\u001B', '[0m node\n\u001B[1', 'G⠙\u001B[0', 'K\u001B[1G', '\u001B[0K', 'Done\u001B]0;title', '\u0007\n']) {
      output(chunk);
    }

    expect(watched.finish()).toEqual(['Downloaded node', 'Done']);
  });

  it('Handles a flood of tiny chunks without newlines', () => {
    // Real timers: every chunk resets the idle timer, which fake timers make slow
    vi.useRealTimers();
    const watched = monitor.watch('npm');
    const start = performance.now();
    for (let i = 0; i < 200_000; i++) {
      output(`\u001B[1G${'⠋⠙⠹⠸'[i % 4]}\u001B[0K`);
    }

    output('\u001B[1G\u001B[0Kadded 1 package\n');

    expect(performance.now() - start).toBeLessThan(5000);
    expect(watched.finish()).toEqual(['added 1 package']);
  });

  it('Detects prompts', () => {
    for (const line of ['Continue? [y/N]', 'Password:', 'Are you sure (yes/no/[fingerprint])?', 'Press RETURN/ENTER to continue or any other key to abort:', 'Overwrite (y/n)', 'Enter passphrase']) {
      expect(isPromptLike(line), line).toBe(true);
    }

    for (const line of ['==> Downloading https://ghcr.io/v2/homebrew/core/git', 'Installed 3 packages', '100.0%']) {
      expect(isPromptLike(line), line).toBe(false);
    }
  });
});
