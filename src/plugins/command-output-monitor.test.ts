import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ctx, Event } from '../events/context.js';
import { VerbosityLevel } from '../utils/verbosity-level.js';
import {
  CommandOutputMonitor,
  isPromptLike,
  PROMPT_IDLE_MS,
  RECENT_LINES,
  SLOW_RESOURCE_AFTER_MS,
} from './command-output-monitor.js';
import type { RunningCommand, SlowResourceState } from './command-output-monitor.js';

describe('CommandOutputMonitor', () => {
  let monitor: CommandOutputMonitor;
  let shown: string[];
  let warnings: string[];
  let states: Array<null | SlowResourceState>;
  const onOutput = (text: string) => shown.push(text);
  const onWarning = (text: string) => warnings.push(text);
  const onSlowResource = (state: null | SlowResourceState) => states.push(state);

  beforeEach(() => {
    vi.useFakeTimers();
    VerbosityLevel.set(0);
    monitor = new CommandOutputMonitor();
    monitor.attach();
    shown = [];
    warnings = [];
    states = [];
    ctx.on(Event.OUTPUT, onOutput);
    ctx.on(Event.WARNING, onWarning);
    ctx.on(Event.SLOW_RESOURCE, onSlowResource);
  });

  afterEach(() => {
    monitor.detach();
    ctx.off(Event.OUTPUT, onOutput);
    ctx.off(Event.WARNING, onWarning);
    ctx.off(Event.SLOW_RESOURCE, onSlowResource);
    VerbosityLevel.set(0);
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

  it('Always prints the commands that run', () => {
    start('brew install git', { cwd: '/tmp' });
    start('apt-get install -y curl', { key: 'cli:1', requiresRoot: true });

    expect(shown).toEqual(['Running command: brew install git (/tmp)\n', 'Running command: sudo apt-get install -y curl\n']);
  });

  it('Shows a live window of a resource that takes more than a minute', async () => {
    const handle = monitor.watch('homebrew');
    start('brew install --cask docker', { stop() {}, write() {} });
    shown = [];

    for (let i = 1; i <= 30; i++) {
      output(`line ${i}\n`);
    }

    output('Downloading 10%\rDownloading 50%');
    expect(states).toEqual([]);

    await vi.advanceTimersByTimeAsync(SLOW_RESOURCE_AFTER_MS);

    expect(warnings).toEqual(['homebrew is taking more than a minute (running "brew install --cask docker")']);
    expect(states.at(-1)).toMatchObject({
      command: { acceptsInput: true, canStop: true, command: 'brew install --cask docker' },
      lines: [...Array.from({ length: RECENT_LINES - 1 }, (_, i) => `line ${i + 12}`), 'Downloading 50%'],
      resourceId: 'homebrew',
      waitingForInput: false,
    });

    // The window follows the output, but the output itself is not printed (it would fill the scrollback)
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

  it('Does not warn for resources that finish within a minute', async () => {
    const handle = monitor.watch('nvm');
    output('Installing...\n');

    await vi.advanceTimersByTimeAsync(SLOW_RESOURCE_AFTER_MS - 1);
    handle.finish();
    await vi.advanceTimersByTimeAsync(SLOW_RESOURCE_AFTER_MS);

    expect(warnings).toEqual([]);
    expect(states).toEqual([]);
  });

  it('Warns early when the output stops on a prompt', async () => {
    monitor.watch('pyenv');
    start('pyenv install 3.12', { write() {} });
    output('Installing Python 3.12\n');
    output('Do you want to continue? [y/N] ');

    await vi.advanceTimersByTimeAsync(PROMPT_IDLE_MS);

    expect(warnings).toEqual(['pyenv may be waiting for input ("pyenv install 3.12")']);
    expect(states.at(-1)).toMatchObject({
      lines: ['Installing Python 3.12', 'Do you want to continue? [y/N] '],
      waitingForInput: true,
    });

    // Answered: not waiting anymore, and no second warning at a minute
    output('y\nInstalling...\n');
    await vi.advanceTimersByTimeAsync(SLOW_RESOURCE_AFTER_MS);
    expect(states.at(-1)).toMatchObject({ waitingForInput: false });
    expect(warnings).toHaveLength(1);
  });

  it('Does not warn about prompts while output keeps coming, without a prompt or without a running command', async () => {
    monitor.watch('homebrew');
    const command = start('brew update');
    output('Continue? ');
    await vi.advanceTimersByTimeAsync(PROMPT_IDLE_MS - 1);
    output('yes\n==> Pouring git--2.47.bottle.tar.gz\n');
    await vi.advanceTimersByTimeAsync(PROMPT_IDLE_MS * 2);

    ctx.commandFinished(command.key, 0);
    output('Password:');
    await vi.advanceTimersByTimeAsync(PROMPT_IDLE_MS);

    expect(warnings).toEqual([]);
  });

  it('Does not warn while the user is interacting with a command that has the terminal', async () => {
    monitor.watch('github-cli');
    const command = start('gh auth login', { hasTerminal: true });
    await vi.advanceTimersByTimeAsync(SLOW_RESOURCE_AFTER_MS * 2);
    expect(warnings).toEqual([]);

    ctx.commandFinished(command.key, 0);
    await vi.advanceTimersByTimeAsync(SLOW_RESOURCE_AFTER_MS);
    expect(warnings).toEqual(['github-cli is taking more than a minute']);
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

  it('Detects prompts', () => {
    for (const line of ['Continue? [y/N]', 'Password:', 'Are you sure (yes/no/[fingerprint])?', 'Press RETURN/ENTER to continue or any other key to abort:', 'Overwrite (y/n)', 'Enter passphrase']) {
      expect(isPromptLike(line), line).toBe(true);
    }

    for (const line of ['==> Downloading https://ghcr.io/v2/homebrew/core/git', 'Installed 3 packages', '100.0%']) {
      expect(isPromptLike(line), line).toBe(false);
    }
  });
});
