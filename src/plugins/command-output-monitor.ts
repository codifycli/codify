import { ctx, Event } from '../events/context.js';
import { VerbosityLevel } from '../utils/verbosity-level.js';
import { formatRunningCommand, type RunningCommand } from './running-command.js';
import { TerminalLines } from './terminal-lines.js';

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

/** A resource apply taking longer than this is "taking a while" (the Plain reporter prints it) */
export const SLOW_RESOURCE_AFTER_MS = 60_000;

/** Output previews (and the plan's commands) show up after this, so quick resources and checks don't flash on screen. A
 * resource's command is shown as soon as it starts. */
export const PREVIEW_AFTER_MS = 500;

/** Silence after a line that looks like a prompt before warning that the command may be waiting for input */
export const PROMPT_IDLE_MS = 15_000;

/** Lines kept of the resource being applied (shown when the user starts interacting with the command) */
export const RECENT_LINES = 20;

/** Lines shown in a preview (output of a resource apply, or the commands of a plan) */
export const PREVIEW_LINES = 5;

/** Lines of output (and `Running command: ...` lines) kept as the logs of a resource, shown when it fails */
export const LOG_LINES = 30;

/** The live window is updated at most this often */
const PUBLISH_INTERVAL_MS = 100;

// Endings of lines that ask for input: `Continue? [y/N]`, `Password:`, `(yes/no/[fingerprint])?`, `Press RETURN to continue`
const PROMPT_PATTERN = /(?:[?:]|\[y\/n]|\(y\/n\)|\[yes\/no]|\(yes\/no\)|password|passphrase|press\s+(?:return|enter|any key)\b.*)$/i;

export function isPromptLike(line: string): boolean {
  return PROMPT_PATTERN.test(line.trim());
}

/** The preview of the resource being applied (Event.SLOW_RESOURCE): what it runs and its last lines */
export interface SlowResourceState {
  resourceId: string;
  /** When the resource apply started */
  startedAt: number;
  /** The command running now, else the last one the resource ran (it can't be typed into or stopped then) */
  command?: { acceptsInput: boolean; canStop: boolean; command: string; startedAt: number };
  /** Last lines of output, including the line in progress */
  lines: string[];
  /** Running for more than SLOW_RESOURCE_AFTER_MS, or waiting for input */
  slow: boolean;
  /** The output stopped on something that looks like a prompt */
  waitingForInput: boolean;
}

/**
 * Decides what to show of plugin stdout (command output) and keeps track of the commands plugins run.
 *
 * - Verbose mode: all output is shown (Event.OUTPUT) as the lines a terminal would end up showing (TerminalLines):
 *   spinners and progress bars only show their final state instead of a line per redraw.
 * - Otherwise output is hidden, and the last RECENT_LINES lines of the resource being applied are kept. Its state
 *   (Event.SLOW_RESOURCE) is a preview under the resource in the progress view: the command it runs, from the moment
 *   it starts until the next one, and its last lines (after PREVIEW_AFTER_MS). The user can interact with the command
 *   (attach) or stop it. After SLOW_RESOURCE_AFTER_MS, or when the output stops on a prompt for PROMPT_IDLE_MS, the
 *   resource becomes "slow" (the Plain reporter only prints slow resources). The state is cleared when the resource
 *   finishes.
 * - During a plan (watchCommands), the last PREVIEW_LINES commands started are published (Event.COMMAND_PREVIEW):
 *   plans run their checks in parallel, so their output would be mixed.
 * - While attached, the output of the command is shown as it comes (the reporter hands the terminal to it).
 */
export class CommandOutputMonitor {
  private attached = false;
  private resource: undefined | WatchedResource;
  private commandList: CommandList | undefined;
  private readonly commands = new Map<string, RunningCommand>();
  private attachedTo: RunningCommand | undefined;
  /** Output shown in verbose mode, line by line */
  private verboseOutput = new TerminalLines();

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
    this.commandList?.stop();
    this.commandList = undefined;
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

  /** Publishes the commands started until finish() is called (a plan: the checks of every resource) */
  watchCommands(): { finish(): void } {
    this.commandList?.stop();

    const list = new CommandList();
    this.commandList = list;

    return {
      finish: () => {
        list.stop();
        if (this.commandList === list) {
          this.commandList = undefined;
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
    this.verboseOutput = new TerminalLines();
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

    // The user is typing into the command: the terminal gets its output as is
    if (this.attachedTo) {
      ctx.emitter.emit(Event.OUTPUT, text);
      return;
    }

    if (isVerbose()) {
      this.showLines(this.verboseOutput.push(text));
    }
  };

  private showLines(lines: string[]): void {
    // One event per chunk: the Default reporter redraws its live area for each write
    if (lines.length > 0) {
      ctx.emitter.emit(Event.OUTPUT, lines.map((line) => `${line}\n`).join(''));
    }
  }

  private readonly onCommandStarted = (command: RunningCommand) => {
    this.commands.set(command.key, command);
    this.resource?.commandStarted(formatRunningCommand(command), Boolean(command.hasTerminal));
    this.commandList?.add(`${command.requiresRoot ? 'sudo ' : ''}${command.command}`);
  };

  private readonly onCommandFinished = (key: string) => {
    // The last line of the command if it didn't end with a newline (output arrives before the event)
    const last = this.verboseOutput.flush();
    if (isVerbose() && last) {
      this.showLines([last]);
    }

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
  private readonly output = new TerminalLines();
  private slow = false;
  private visible = false;
  private waitingForInput = false;
  private stopped = false;
  /** The command the resource ran last: shown until the next one starts */
  private lastCommand: SlowResourceState['command'];
  private showTimer: NodeJS.Timeout | undefined;
  private slowTimer: NodeJS.Timeout | undefined;
  private idleTimer: NodeJS.Timeout | undefined;
  private publishTimer: NodeJS.Timeout | undefined;

  constructor(readonly id: string, private readonly monitor: CommandOutputMonitor) {
    this.showTimer = setTimeout(() => {
      this.visible = true;
      this.publishNow();
    }, PREVIEW_AFTER_MS);
    this.showTimer.unref?.();
    this.scheduleSlowCheck(SLOW_RESOURCE_AFTER_MS);
  }

  record(chunk: string): void {
    for (const line of this.output.push(chunk)) {
      this.lines.push(line);
      this.logLines.push(line);
    }

    trim(this.lines, RECENT_LINES);
    trim(this.logLines, LOG_LINES);

    // New output: not (or no longer) stuck on a prompt
    this.waitingForInput = false;
    this.resetIdleTimer();
    this.schedulePublish();
  }

  commandStarted(line: string, hasTerminal: boolean): void {
    // The line in progress of the previous command ends here
    const current = this.output.flush();
    if (current) {
      this.lines.push(current);
      this.logLines.push(current);
      trim(this.lines, RECENT_LINES);
    }

    this.logLines.push(line);
    trim(this.logLines, LOG_LINES);
    // The command is shown as soon as it starts (or the preview is hidden right away when it writes to the terminal)
    this.visible = !hasTerminal || this.visible;
    this.publishNow();
  }

  commandChanged(): void {
    this.schedulePublish();
  }

  stop(): void {
    if (this.stopped) {
      return;
    }

    this.stopped = true;
    clearTimeout(this.showTimer);
    clearTimeout(this.slowTimer);
    clearTimeout(this.idleTimer);
    clearTimeout(this.publishTimer);
    if (this.visible) {
      this.monitor.publish(null);
    }
  }

  /** Last lines, including the line in progress (prompts usually don't end with a newline) */
  recentLines(): string[] {
    const current = this.output.current();
    return (current ? [...this.lines, current] : this.lines).slice(-RECENT_LINES);
  }

  /** The logs of the resource: output and the commands it ran, as a terminal would show them */
  logs(): string[] {
    const current = this.output.current();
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

    ctx.debug(`${this.id} is taking more than a minute`);
    this.slow = true;
    this.visible = true;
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
    this.visible = true;
    this.publishNow();
  }

  private schedulePublish(): void {
    if (!this.visible || this.stopped || this.publishTimer) {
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

    if (!this.visible) {
      return;
    }

    const command = this.monitor.currentCommand();
    // The user is interacting with the command (stdin: true): it has the terminal, the preview comes back after it
    if (command?.hasTerminal) {
      this.monitor.publish(null);
      return;
    }

    if (command) {
      this.lastCommand = { acceptsInput: false, canStop: false, command: command.command, startedAt: command.startedAt };
    }

    this.monitor.publish({
      command: command
        ? {
          acceptsInput: Boolean(command.write),
          canStop: Boolean(command.stop),
          command: command.command,
          startedAt: command.startedAt,
        }
        : this.lastCommand,
      lines: this.recentLines(),
      resourceId: this.id,
      slow: this.slow,
      startedAt: this.startedAt,
      waitingForInput: this.waitingForInput,
    });
  }
}

/** The commands started during a plan: the last PREVIEW_LINES, shown after PREVIEW_AFTER_MS */
class CommandList {
  private readonly commands: string[] = [];
  private visible = false;
  private stopped = false;
  private readonly showTimer: NodeJS.Timeout;
  private publishTimer: NodeJS.Timeout | undefined;

  constructor() {
    this.showTimer = setTimeout(() => {
      this.visible = true;
      this.publishNow();
    }, PREVIEW_AFTER_MS);
    this.showTimer.unref?.();
  }

  add(command: string): void {
    this.commands.push(command);
    trim(this.commands, PREVIEW_LINES);

    if (!this.visible || this.stopped || this.publishTimer) {
      return;
    }

    this.publishTimer = setTimeout(() => {
      this.publishNow();
    }, PUBLISH_INTERVAL_MS);
    this.publishTimer.unref?.();
  }

  stop(): void {
    if (this.stopped) {
      return;
    }

    this.stopped = true;
    clearTimeout(this.showTimer);
    clearTimeout(this.publishTimer);
    if (this.visible) {
      ctx.emitter.emit(Event.COMMAND_PREVIEW, null);
    }
  }

  private publishNow(): void {
    clearTimeout(this.publishTimer);
    this.publishTimer = undefined;
    if (!this.stopped && this.commands.length > 0) {
      ctx.emitter.emit(Event.COMMAND_PREVIEW, [...this.commands]);
    }
  }
}

function trim(lines: string[], max: number): void {
  if (lines.length > max) {
    lines.splice(0, lines.length - max);
  }
}
