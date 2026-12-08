import { randomUUID } from 'node:crypto';

/** Initialize response field: this plugin drops the shell's startup output from its commands' output */
export const IGNORES_SHELL_STARTUP_OUTPUT = 'ignoresShellStartupOutput';

/**
 * A copy of plugin-core's src/pty/startup-output.ts (the CLI runs the sudo and stdin commands of plugins itself).
 *
 * Shell rc files can print things when the shell starts (a greeting, a fortune, an update message). Commands that
 * source them (an interactive shell, and zsh's .zshenv for every shell) would get that text in front of their output,
 * and resources would parse it as a version or a package name.
 *
 * Each command prints a marker first (`startupMarkerCommand`): what comes before it is the shell's startup output and is
 * dropped, from the output a command returns and from the output shown to the user.
 */
export interface StartupMarker {
  /** The line the marker command prints */
  marker: string;
  /** Run this before the command. The marker is printed in two parts, so a shell tracing commands (set -x) doesn't print it */
  command: string;
}

export function startupMarker(): StartupMarker {
  const id = randomUUID().replaceAll('-', '').slice(0, 12);
  return {
    marker: `__codify_start_${id}__`,
    command: `printf '%s%s\\n' '__codify_start_' '${id}__';`,
  };
}

/**
 * Drops what a command's output has before its marker. Output is held back until the marker arrives (it can be split
 * between chunks); if it never does (the shell exited during startup), everything is returned by `finish`.
 */
export class StartupOutputFilter {
  private pending = '';
  private found = false;
  private lineBreakPending = false;

  constructor(private readonly marker: string) {}

  /** Returns the part of the chunk that is the command's own output ('' while the shell is still starting) */
  push(chunk: string): string {
    if (this.found) return this.trimLineBreak(chunk);

    this.pending += chunk;
    const index = this.pending.indexOf(this.marker);
    if (index === -1) return '';

    this.found = true;
    this.lineBreakPending = true;
    const rest = this.pending.slice(index + this.marker.length);
    this.pending = '';
    return this.trimLineBreak(rest);
  }

  /** Drops the marker's own line break (the pty turns \n into \r\n), which can come in the next chunk */
  private trimLineBreak(text: string): string {
    if (!this.lineBreakPending || text === '') return text;
    if (text === '\r') return '';

    this.lineBreakPending = false;
    return text.replace(/^\r?\n/, '');
  }

  /** What was held back when the marker never came (the whole output) */
  finish(): string {
    const rest = this.found ? '' : this.pending;
    this.pending = '';
    return rest;
  }

  get markerFound(): boolean {
    return this.found;
  }
}

/** The command's output without what came before its marker (all of it when the marker isn't there) */
export function stripStartupOutput(output: string, marker: string): string {
  const filter = new StartupOutputFilter(marker);
  return filter.push(output) + filter.finish();
}
