import { describe, expect, it } from 'vitest';

import { cleanCommandLog } from './command-log.js';

describe('cleanCommandLog', () => {
  it('Drops spinner frames and keeps what the terminal shows', () => {
    // Raw pty chunks as plugins keep them: npm redraws its spinner with ESC [ 1 G
    const entries = [
      'Running command: npm install',
      '\u001B[1G⠼', '\u001B[1G⠴', '\u001B[1G⠦', '\u001B[1G\u001B[0K',
      'added 337 packages, and audited 338 packages in 29s', '',
      '\u001B[1G\u001B[0K⠇', '', '\u001B[1G\u001B[0K⠇', '78 packages are looking for funding',
      'Downloading 10%\rDownloading 100%', '', '', '', '\u001B[1G\u001B[0K⠇', '',
    ];

    expect(cleanCommandLog(entries)).toEqual([
      'Running command: npm install',
      'added 337 packages, and audited 338 packages in 29s',
      '',
      '78 packages are looking for funding',
      'Downloading 100%',
    ]);
  });

  it('Keeps lines that only contain dashes in a sentence', () => {
    expect(cleanCommandLog(['--- a/file', '-', 'ok'])).toEqual(['--- a/file', 'ok']);
  });
});
