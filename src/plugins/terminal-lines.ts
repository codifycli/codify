import { stripVTControlCharacters } from 'node:util';

/**
 * Longest line in progress kept (a progress bar that never prints a newline). It may grow to twice this before it is
 * cut, so a flood of small chunks without newlines doesn't copy the whole line for every chunk.
 */
const MAX_PARTIAL_LENGTH = 4096;

// An escape sequence cut off at the end of a chunk (`ESC`, `ESC[1`, an unfinished `ESC]` title): kept for the next chunk
// eslint-disable-next-line no-control-regex
const INCOMPLETE_ESCAPE = /\u001B(?:\[[\d;?]*|\][^\u0007\u001B]{0,256})?$/;

// Text drawn somewhere else on the screen between saving and restoring the cursor (`ESC 7` … `ESC 8`, `ESC[s` … `ESC[u`):
// apt's progress bar on the last row. It isn't part of the output's lines
// eslint-disable-next-line no-control-regex
const DRAWN_ELSEWHERE = /\u001B7[\s\S]*?\u001B8|\u001B\[s[\s\S]*?\u001B\[u/g;

// A cursor save without its restore yet (the rest is in the next chunk)
// eslint-disable-next-line no-control-regex
const UNFINISHED_DRAWN_ELSEWHERE = /(?:\u001B7|\u001B\[s)(?![\s\S]*(?:\u001B8|\u001B\[u))[\s\S]*$/;

/** Longest unfinished cursor save kept for the next chunk */
const MAX_PENDING_LENGTH = 1024;

// Cursor to the start of the line (`ESC[G`, `ESC[0G`, `ESC[1G`): progress bars redraw the line with it instead of \r
// eslint-disable-next-line no-control-regex
const CURSOR_TO_LINE_START = /\u001B\[[01]?G/g;

// A line that only holds spinner frames (npm's `⠼ ⠴ ⠦`, `| / - \`)
const SPINNER_LINE = /^[⠀-⣿|/\\-]+$/;

/**
 * Turns command output (chunks as they come from a terminal) into the lines a terminal would end up showing:
 * - a line redrawn with `\r` or cursor-to-line-start (spinners, progress bars) keeps only its final state
 * - spinner-only and blank lines are dropped, escape codes (colors) removed
 * - an escape sequence split between two chunks is put back together
 * - text drawn elsewhere on the screen (apt's progress bar on the last row, between a cursor save and restore) is dropped
 *
 * Only the new chunk is processed: a chunk costs its own size, however long the line in progress is.
 */
export class TerminalLines {
  private partial = '';
  private pendingEscape = '';

  /** Adds a chunk of output and returns the lines it completed */
  push(chunk: string): string[] {
    let raw = (this.pendingEscape + chunk).replaceAll(DRAWN_ELSEWHERE, '');
    const incomplete = UNFINISHED_DRAWN_ELSEWHERE.exec(raw) ?? INCOMPLETE_ESCAPE.exec(raw);
    this.pendingEscape = incomplete && incomplete[0].length <= MAX_PENDING_LENGTH ? incomplete[0] : '';
    if (incomplete) {
      raw = raw.slice(0, incomplete.index);
    }

    // \r\n line endings: the \r stays at the end of the line, where cleanLine ignores it
    const parts = stripVTControlCharacters(raw.replaceAll(CURSOR_TO_LINE_START, '\r')).split('\n');
    if (parts.length === 1) {
      this.partial += parts[0];
      if (this.partial.length > MAX_PARTIAL_LENGTH * 2) {
        this.partial = this.partial.slice(-MAX_PARTIAL_LENGTH);
      }

      return [];
    }

    const lines: string[] = [];
    const add = (text: string) => {
      const line = cleanLine(text);
      if (line) {
        lines.push(line);
      }
    };

    add(this.partial + parts[0]);
    for (let i = 1; i < parts.length - 1; i++) {
      add(parts[i]);
    }

    this.partial = parts.at(-1)!;
    if (this.partial.length > MAX_PARTIAL_LENGTH * 2) {
      this.partial = this.partial.slice(-MAX_PARTIAL_LENGTH);
    }

    return lines;
  }

  /** The line in progress, as a terminal shows it ('' if there is nothing to show) */
  current(): string {
    return cleanLine(this.partial.slice(-MAX_PARTIAL_LENGTH));
  }

  /** Ends the line in progress (the command finished): returns it, or '' */
  flush(): string {
    const line = this.current();
    this.partial = '';
    this.pendingEscape = '';
    return line;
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
