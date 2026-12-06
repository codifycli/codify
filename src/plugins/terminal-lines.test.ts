import { describe, expect, it } from 'vitest';

import { TerminalLines } from './terminal-lines.js';

/** Feeds the chunks and returns every line shown, including the last one */
function lines(chunks: string[]): string[] {
  const terminal = new TerminalLines();
  const shown = chunks.flatMap((chunk) => terminal.push(chunk));
  const last = terminal.flush();
  return last ? [...shown, last] : shown;
}

describe('TerminalLines', () => {
  it('Keeps only the result of npm\'s spinner (cursor to line start, frame, clear line)', () => {
    const spinner = Array.from({ length: 500 }, (_, i) => `\u001B[1G${'⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'[i % 10]}\u001B[0K`);
    expect(lines([...spinner, '\u001B[1G\u001B[0K\nadded 1200 packages in 3s\n'])).toEqual(['added 1200 packages in 3s']);
  });

  it('Keeps the final state of progress bars redrawn with \\r (curl, Homebrew downloads)', () => {
    const progress = Array.from({ length: 100 }, (_, i) => `\r${'#'.repeat(i / 2)} ${(i + 1).toFixed(1)}%`);
    expect(lines(['==> Downloading https://ghcr.io/v2/homebrew/core/git/blobs/sha256:abc\n', ...progress, '\n',
      '==> Pouring git--2.47.0.arm64_sonoma.bottle.tar.gz\n',
      '🍺  /opt/homebrew/Cellar/git/2.47.0: 1,678 files, 54.4MB\n',
    ])).toEqual([
      '==> Downloading https://ghcr.io/v2/homebrew/core/git/blobs/sha256:abc',
      `${'#'.repeat(49)} 100.0%`,
      '==> Pouring git--2.47.0.arm64_sonoma.bottle.tar.gz',
      '🍺  /opt/homebrew/Cellar/git/2.47.0: 1,678 files, 54.4MB',
    ]);
  });

  it('Drops apt\'s progress bar drawn on the last row', () => {
    const bar = (percent: number) => `\u001B7\u001B[24;0f\u001B[42m\u001B[30mProgress: [${String(percent).padStart(3)}%]\u001B[49m\u001B[39m [${'#'.repeat(percent / 5).padEnd(20, '.')}] \u001B8`;
    expect(lines([
      'Reading package lists... Done\r\n',
      '0% [Working]\r            \rGet:1 http://archive.ubuntu.com/ubuntu noble/main amd64 curl amd64 8.5.0 [227 kB]\r\n',
      bar(0), 'Selecting previously unselected package curl.\r\n', bar(20),
      // The bar split between two chunks
      'Unpacking curl (8.5.0) ...\r\n\u001B7\u001B[24;0fProgress: [ 6', '0%] \u001B8Setting up curl (8.5.0) ...\r\n',
      '\u001B7\u001B[0;23r\u001B8\u001B[1A\u001B[J',
    ])).toEqual([
      'Reading package lists... Done',
      'Get:1 http://archive.ubuntu.com/ubuntu noble/main amd64 curl amd64 8.5.0 [227 kB]',
      'Selecting previously unselected package curl.',
      'Unpacking curl (8.5.0) ...',
      'Setting up curl (8.5.0) ...',
    ]);
  });

  it('Removes colors, blank lines and puts escape sequences split between chunks back together', () => {
    expect(lines(['\u001B[32mDown', 'loaded\u001B', '[0m node\r\n\r\n\r\n', '\u001B[1', 'G⠙\u001B[0', 'K\u001B[1G\u001B[0K', 'Done\u001B]0;title', '\u0007\n'])).toEqual(['Downloaded node', 'Done']);
  });

  it('Keeps text exactly (quotes, variables, multibyte characters)', () => {
    expect(lines(['echo "$HOME" \'`x`\' 🍺 ビール ñ\n'])).toEqual(['echo "$HOME" \'`x`\' 🍺 ビール ñ']);
  });

  it('Shows a prompt (no newline) as the line in progress', () => {
    const terminal = new TerminalLines();
    expect(terminal.push('Installing...\nContinue? [y/N] ')).toEqual(['Installing...']);
    expect(terminal.current()).toEqual('Continue? [y/N]');
    expect(terminal.flush()).toEqual('Continue? [y/N]');
    expect(terminal.current()).toEqual('');
  });

  it('Bounds the line in progress and handles floods of tiny chunks', () => {
    const terminal = new TerminalLines();
    const start = performance.now();
    for (let i = 0; i < 200_000; i++) {
      terminal.push(`\u001B[1G${'⠋⠙⠹⠸'[i % 4]}\u001B[0K`);
      terminal.push('#');
    }

    expect(performance.now() - start).toBeLessThan(5000);
    expect(terminal.current().length).toBeLessThanOrEqual(4096);
  });
});
