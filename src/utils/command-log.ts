import { stripVTControlCharacters } from 'node:util';

// Moves the cursor to the start of the line (ESC [ G, ESC [ 0 G, ESC [ 1 G): spinners redraw with it instead of \r
// eslint-disable-next-line no-control-regex
const CURSOR_TO_LINE_START = /\u001B\[[01]?G/g;
// A spinner frame on its own: braille dots (npm, ora) or the classic | / - \
const SPINNER_FRAME = /^[⠀-⣿|/\\-]+$/;

/**
 * Cleans the output of commands kept by plugins for display: lines redrawn in place (progress bars, spinners) keep
 * only what a terminal would end up showing, lines that are only a spinner frame are dropped and runs of blank lines
 * are collapsed.
 */
export function cleanCommandLog(entries: string[]): string[] {
  const lines: string[] = [];
  for (const entry of entries) {
    for (const line of entry.split('\n')) {
      const text = lastSegment(stripVTControlCharacters(line.replaceAll(CURSOR_TO_LINE_START, '\r'))).trimEnd();
      // A spinner frame, or a line that only cleared one (blank lines the command printed are kept)
      if (SPINNER_FRAME.test(text.trim()) || (text.trim() === '' && line.trim() !== '')) {
        continue;
      }

      if (text.trim() === '' && (lines.length === 0 || lines.at(-1) === '')) {
        continue;
      }

      lines.push(text.trim() === '' ? '' : text);
    }
  }

  while (lines.at(-1) === '') {
    lines.pop();
  }

  return lines;
}

/** Text after the last carriage return that isn't blank: what a terminal shows for a line redrawn in place */
export function lastSegment(line: string): string {
  const segments = line.split('\r');
  for (let i = segments.length - 1; i >= 0; i--) {
    if (segments[i].trim()) return segments[i];
  }

  return '';
}
