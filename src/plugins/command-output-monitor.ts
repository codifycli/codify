import { stripVTControlCharacters } from 'node:util';

import { ctx, Event } from '../events/context.js';
import { VerbosityLevel } from '../utils/verbosity-level.js';
import { formatRunningCommand, type RunningCommand } from './running-command.js';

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
/**
 * Plugin → CLI, no reply: `{ data }`, the plugin's stdout (plugin-core >= 2.3.0). Sent on the IPC channel so output,
 * command events and responses arrive in order. Older plugins write to the stdout pipe.
 */
export const OUTPUT_MESSAGE_CMD = 'output';

/** A resource apply taking longer than this shows its output */
export const SLOW_RESOURCE_AFTER_MS = 60_000;

/** Silence after a line that looks like a prompt before warning that the command may be waiting for input */
export const PROMPT_IDLE_MS = 15_000;

/** Lines kept of the resource being applied (shown when the user starts interacting with the command) */
export const RECENT_LINES = 20;

/** Lines shown in the preview of a slow resource */
export const PREVIEW_LINES = 5;

/** Lines of output (and `Running command: ...` lines) kept as the logs of a resource, shown when it fails */
export const LOG_LINES = 30;

/**
 * Longest line in progress kept (a progress bar that never prints a newline). It may grow to twice this before it is
 * cut, so a flood of small chunks without newlines doesn't copy the whole line for every chunk.
 */
const MAX_PARTIAL_LENGTH = 4096;

// An escape sequence cut off at the end of a chunk (`ESC`, `ESC[1`, an unfinished `ESC]` title): kept for the next chunk
// eslint-disable-next-line no-control-regex
const INCOMPLETE_ESCAPE = /\u001B(?:\[[\d;?]*|\][^\u0007\u001B]{0,256})?$/;

/** The live window is updated at most this often */
const PUBLISH_INTERVAL_MS = 100;

// Cursor to the start of the line (`ESC[G`, `ESC[0G`, `ESC[1G`): progress bars redraw the line with it instead of \r
// eslint-disable-next-line no-control-regex
const CURSOR_TO_LINE_START = /\u001B\[[01]?G/g;

// A line that only holds spinner frames (npm's `⠼ ⠴ ⠦`, `| / - \`)
const SPINNER_LINE = /^[\u2800-\u28FF|/\\-]+$/;

// Endings of lines that ask for input: `Continue? [y/N]`, `Password:`, `(yes/no/[fingerprint])?`, `Press RETURN to continue`
const PROMPT_PATTERN = /(?:[?:]|\[y\/n]|\(y\/n\)|\[yes\/no]|\(yes\/no\)|password|passphrase|press\s+(?:return|enter|any key)\b.*)$/i;

export function isPromptLike(line: string): boolean {
  return PROMPT_PATTERN.test(line.trim());
}

/** The preview the reporters show for a resource apply that is taking a while (Event.SLOW_RESOURCE) */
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
 *   SLOW_RESOURCE_AFTER_MS, or when the output stops on a prompt for PROMPT_IDLE_MS, the resource becomes "slow": its
 *   state (Event.SLOW_RESOURCE) is a preview of its last lines under the resource in the progress view. It is not a
 *   warning: some resources just take a while. The user can then interact with the command (attach) or stop it. The
 *   state is cleared when the resource finishes.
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

  /**
   * Starts watching the apply of a resource. Call finish() on the result when the apply ends (success or not): it
   * returns the logs of the resource (its last LOG_LINES lines of output, with the commands it ran).
   */
  watch(id: string): { finish(): string[] } {
    this.resource?.stop();

    const resource = new WatchedResource(id, this);
    this.resource = resource;

    return {
      finish: () => {
        resource.stop();
        if (this.resource === resource) {
          this.resource = undefined;
        }

        return resource.logs();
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
    this.resource?.commandStarted(formatRunningCommand(command));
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
  /** Output and `Running command: ...` lines, for the logs */
  private readonly logLines: string[] = [];
  private partial = '';
  private pendingEscape = '';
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
    // Only the new chunk is processed: the cost of a chunk is its size, however long the line in progress is
    let raw = this.pendingEscape + chunk;
    const incomplete = INCOMPLETE_ESCAPE.exec(raw);
    this.pendingEscape = incomplete ? incomplete[0] : '';
    if (incomplete) {
      raw = raw.slice(0, incomplete.index);
    }

    // \r\n line endings: the \r stays at the end of the line, where cleanLine ignores it
    const parts = stripVTControlCharacters(raw.replaceAll(CURSOR_TO_LINE_START, '\r')).split('\n');
    if (parts.length === 1) {
      this.partial += parts[0];
    } else {
      this.addLine(this.partial + parts[0]);
      for (let i = 1; i < parts.length - 1; i++) {
        this.addLine(parts[i]);
      }

      this.partial = parts.at(-1)!;
    }

    if (this.partial.length > MAX_PARTIAL_LENGTH * 2) {
      this.partial = this.partial.slice(-MAX_PARTIAL_LENGTH);
    }

    trim(this.lines, RECENT_LINES);
    trim(this.logLines, LOG_LINES);

    // New output: not (or no longer) stuck on a prompt
    this.waitingForInput = false;
    this.resetIdleTimer();
    this.schedulePublish();
  }

  commandStarted(line: string): void {
    // The line in progress of the previous command ends here
    const current = this.currentLine();
    this.partial = '';
    this.pendingEscape = '';
    if (current) {
      this.lines.push(current);
      this.logLines.push(current);
      trim(this.lines, RECENT_LINES);
    }

    this.logLines.push(line);
    trim(this.logLines, LOG_LINES);
    this.schedulePublish();
  }

  /** The line in progress, as a terminal shows it */
  private currentLine(): string {
    return cleanLine(this.partial.slice(-MAX_PARTIAL_LENGTH));
  }

  private addLine(text: string): void {
    const line = cleanLine(text);
    if (line) {
      this.lines.push(line);
      this.logLines.push(line);
    }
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
    const current = this.currentLine();
    return (current ? [...this.lines, current] : this.lines).slice(-RECENT_LINES);
  }

  /** The logs of the resource: output and the commands it ran, as a terminal would show them */
  logs(): string[] {
    const current = this.currentLine();
    return (current ? [...this.logLines, current] : [...this.logLines]).slice(-LOG_LINES);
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

    ctx.debug(`${this.id} is taking more than a minute, showing a preview of its output`);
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

    ctx.debug(`${this.id} may be waiting for input ("${command.command}")`);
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

/**
 * What a terminal shows of a line: the text after the last carriage return (progress bars redraw the line), or ''
 * when nothing is left to show (blank, or only spinner frames).
 */
function cleanLine(line: string): string {
  const segments = line.split('\r');
  for (let i = segments.length - 1; i >= 0; i--) {
    const segment = segments[i].trimEnd();
    if (segment.trim()) {
      return SPINNER_LINE.test(segment.trim()) ? '' : segment;
    }
  }

  return '';
}

function trim(lines: string[], max: number): void {
  if (lines.length > max) {
    lines.splice(0, lines.length - max);
  }
}
