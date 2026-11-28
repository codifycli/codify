import { stripVTControlCharacters } from 'node:util';

import { ctx, Event } from '../events/context.js';
import { VerbosityLevel } from '../utils/verbosity-level.js';
import type { RunningCommand } from './running-command.js';

export { formatRunningCommand } from './running-command.js';
export type { RunningCommand } from './running-command.js';

/** Plugin → CLI, no reply: `{ id, command, cwd?, acceptsInput, canStop }` (plugin-core >= 2.2.0, RunningCommands) */
export const COMMAND_STARTED_MESSAGE_CMD = 'command_started';
/** Plugin → CLI, no reply: `{ id, exitCode }` */
export const COMMAND_FINISHED_MESSAGE_CMD = 'command_finished';
/** CLI → plugin: `{ id, data }` */
export const COMMAND_INPUT_MESSAGE_CMD = 'commandInput';
/** CLI → plugin: `{ id }` */
export const COMMAND_STOP_MESSAGE_CMD = 'commandStop';

/** A resource apply taking longer than this shows its output */
export const SLOW_RESOURCE_AFTER_MS = 60_000;

/** Silence after a line that looks like a prompt before warning that the command may be waiting for input */
export const PROMPT_IDLE_MS = 15_000;

/** Lines kept for the live window of a slow resource */
export const RECENT_LINES = 20;

/** Longest line in progress kept (a progress bar that never prints a newline) */
const MAX_PARTIAL_LENGTH = 4096;

/** The live window is updated at most this often */
const PUBLISH_INTERVAL_MS = 100;

// Endings of lines that ask for input: `Continue? [y/N]`, `Password:`, `(yes/no/[fingerprint])?`, `Press RETURN to continue`
const PROMPT_PATTERN = /(?:[?:]|\[y\/n]|\(y\/n\)|\[yes\/no]|\(yes\/no\)|password|passphrase|press\s+(?:return|enter|any key)\b.*)$/i;

export function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  return minutes > 0 ? `${minutes}m ${(seconds % 60).toString().padStart(2, '0')}s` : `${seconds}s`;
}

export function isPromptLike(line: string): boolean {
  return PROMPT_PATTERN.test(line.trim());
}

/** What the reporters show for a resource apply that is taking a while (Event.SLOW_RESOURCE) */
export interface SlowResourceState {
  resourceId: string;
  /** When the resource apply started */
  startedAt: number;
  /** The command running now, if any */
  command?: { acceptsInput: boolean; canStop: boolean; command: string; startedAt: number };
  /** Last lines of output, including the line in progress */
  lines: string[];
  /** The output stopped on something that looks like a prompt */
  waitingForInput: boolean;
}

/**
 * Decides what to show of plugin stdout (command output) and keeps track of the commands plugins run.
 *
 * - Verbose mode: all output is shown (Event.OUTPUT).
 * - Otherwise output is hidden, and the last RECENT_LINES lines of the resource being applied are kept. After
 *   SLOW_RESOURCE_AFTER_MS, or when the output stops on a prompt for PROMPT_IDLE_MS, a warning is shown and the resource
 *   becomes "slow": its state (Event.SLOW_RESOURCE) is a live window in the Default reporter. The user can then type
 *   into the command (attach) or stop it. The state is cleared when the resource finishes.
 * - While attached, the output of the command is shown as it comes (the reporter hands the terminal to it).
 */
export class CommandOutputMonitor {
  private attached = false;
  private resource: undefined | WatchedResource;
  private readonly commands = new Map<string, RunningCommand>();
  private attachedTo: RunningCommand | undefined;

  /** Starts listening (idempotent) */
  attach(): void {
    if (this.attached) {
      return;
    }

    this.attached = true;
    ctx.on(Event.PLUGIN_STDOUT, this.onOutput);
    ctx.on(Event.COMMAND_STARTED, this.onCommandStarted);
    ctx.on(Event.COMMAND_FINISHED, this.onCommandFinished);
  }

  detach(): void {
    if (!this.attached) {
      return;
    }

    this.attached = false;
    ctx.off(Event.PLUGIN_STDOUT, this.onOutput);
    ctx.off(Event.COMMAND_STARTED, this.onCommandStarted);
    ctx.off(Event.COMMAND_FINISHED, this.onCommandFinished);
    this.resource?.stop();
    this.resource = undefined;
    this.commands.clear();
    this.attachedTo = undefined;
  }

  /** Starts watching the apply of a resource. Call finish() on the result when the apply ends (success or not). */
  watch(id: string): { finish(): void } {
    this.resource?.stop();

    const resource = new WatchedResource(id, this);
    this.resource = resource;

    return {
      finish: () => {
        resource.stop();
        if (this.resource === resource) {
          this.resource = undefined;
        }
      },
    };
  }

  /** The command running now: the last one started that hasn't finished */
  currentCommand(): RunningCommand | undefined {
    return [...this.commands.values()].at(-1);
  }

  /** Last lines of the resource being applied */
  recentLines(): string[] {
    return this.resource?.recentLines() ?? [];
  }

  /** While attached, the output of the command is shown as it comes and onDetach is called when it finishes */
  attachTo(command: RunningCommand): void {
    this.attachedTo = command;
  }

  detachFrom(): void {
    this.attachedTo = undefined;
  }

  isAttachedTo(key: string): boolean {
    return this.attachedTo?.key === key;
  }

  /** @internal Used by WatchedResource */
  publish(state: SlowResourceState | null): void {
    ctx.emitter.emit(Event.SLOW_RESOURCE, state);
  }

  private readonly onOutput = (_pluginName: string, data: unknown) => {
    const text = String(data);
    this.resource?.record(text);

    if (isVerbose() || this.attachedTo) {
      ctx.emitter.emit(Event.OUTPUT, text);
    }
  };

  private readonly onCommandStarted = (command: RunningCommand) => {
    this.commands.set(command.key, command);
    this.resource?.commandChanged();
  };

  private readonly onCommandFinished = (key: string) => {
    this.commands.delete(key);
    if (this.attachedTo?.key === key) {
      this.attachedTo = undefined;
    }

    this.resource?.commandChanged();
  };
}

export const commandOutputMonitor = new CommandOutputMonitor();

function isVerbose(): boolean {
  return VerbosityLevel.get() > 0;
}

class WatchedResource {
  private readonly startedAt = Date.now();
  private readonly lines: string[] = [];
  private partial = '';
  private slow = false;
  private waitingForInput = false;
  private stopped = false;
  private slowTimer: NodeJS.Timeout | undefined;
  private idleTimer: NodeJS.Timeout | undefined;
  private publishTimer: NodeJS.Timeout | undefined;

  constructor(readonly id: string, private readonly monitor: CommandOutputMonitor) {
    this.scheduleSlowCheck(SLOW_RESOURCE_AFTER_MS);
  }

  record(chunk: string): void {
    let text = this.partial + stripVTControlCharacters(chunk);
    const parts = text.split(/\r?\n/);
    text = parts.pop() ?? '';
    this.partial = text.length > MAX_PARTIAL_LENGTH ? text.slice(-MAX_PARTIAL_LENGTH) : text;

    for (const part of parts) {
      const line = lastSegment(part);
      if (line.trim()) {
        this.lines.push(line);
      }
    }

    if (this.lines.length > RECENT_LINES) {
      this.lines.splice(0, this.lines.length - RECENT_LINES);
    }

    // New output: not (or no longer) stuck on a prompt
    this.waitingForInput = false;
    this.resetIdleTimer();
    this.schedulePublish();
  }

  commandChanged(): void {
    this.schedulePublish();
  }

  stop(): void {
    if (this.stopped) {
      return;
    }

    this.stopped = true;
    clearTimeout(this.slowTimer);
    clearTimeout(this.idleTimer);
    clearTimeout(this.publishTimer);
    if (this.slow) {
      this.monitor.publish(null);
    }
  }

  /** Last lines, including the line in progress (prompts usually don't end with a newline) */
  recentLines(): string[] {
    const current = lastSegment(this.partial);
    return (current.trim() ? [...this.lines, current] : this.lines).slice(-RECENT_LINES);
  }

  private scheduleSlowCheck(delay: number): void {
    this.slowTimer = setTimeout(() => {
      this.onSlow();
    }, delay);
    this.slowTimer.unref?.();
  }

  private resetIdleTimer(): void {
    clearTimeout(this.idleTimer);
    if (this.stopped) {
      return;
    }

    this.idleTimer = setTimeout(() => {
      this.onIdle();
    }, PROMPT_IDLE_MS);
    this.idleTimer.unref?.();
  }

  private onSlow(): void {
    if (this.stopped || this.slow) {
      return;
    }

    // The user is already interacting with the command: check again later
    if (this.monitor.currentCommand()?.hasTerminal) {
      this.scheduleSlowCheck(SLOW_RESOURCE_AFTER_MS);
      return;
    }

    const command = this.monitor.currentCommand();
    ctx.warn(`${this.id} is taking more than a minute${command ? ` (running "${command.command}")` : ''}`);
    this.slow = true;
    this.publishNow();
  }

  private onIdle(): void {
    if (this.stopped || this.waitingForInput) {
      return;
    }

    const command = this.monitor.currentCommand();
    const lines = this.recentLines();
    if (!command || command.hasTerminal || lines.length === 0 || !isPromptLike(lines.at(-1)!)) {
      return;
    }

    ctx.warn(`${this.id} may be waiting for input ("${command.command}")`);
    this.waitingForInput = true;
    this.slow = true;
    this.publishNow();
  }

  private schedulePublish(): void {
    if (!this.slow || this.stopped || this.publishTimer) {
      return;
    }

    this.publishTimer = setTimeout(() => {
      this.publishNow();
    }, PUBLISH_INTERVAL_MS);
    this.publishTimer.unref?.();
  }

  private publishNow(): void {
    clearTimeout(this.publishTimer);
    this.publishTimer = undefined;
    if (this.stopped) {
      return;
    }

    const command = this.monitor.currentCommand();
    this.monitor.publish({
      command: command && {
        acceptsInput: Boolean(command.write),
        canStop: Boolean(command.stop),
        command: command.command,
        startedAt: command.startedAt,
      },
      lines: this.recentLines(),
      resourceId: this.id,
      startedAt: this.startedAt,
      waitingForInput: this.waitingForInput,
    });
  }
}

/** Text after the last carriage return: what a terminal shows for progress bars that redraw a line */
function lastSegment(line: string): string {
  const segments = line.split('\r');
  for (let i = segments.length - 1; i >= 0; i--) {
    if (segments[i].trim()) return segments[i];
  }

  return '';
}
