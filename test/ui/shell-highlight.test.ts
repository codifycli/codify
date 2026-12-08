import { stripVTControlCharacters } from 'node:util';
import { describe, expect, it } from 'vitest';

import { highlightShell, isLightBackground, layoutShell, tokenizeShell } from '../../src/ui/shell-highlight.js';

const LONG = 'curl -fsSL https://github.com/oven-sh/bun/releases/latest/download/bun-darwin-aarch64.zip -o /tmp/bun.zip'
  + ' && unzip -o /tmp/bun.zip -d "$HOME/.bun/bin" && chmod +x "$HOME/.bun/bin/bun"'
  + ' && echo \'export BUN_INSTALL="$HOME/.bun"\' >> ~/.zshrc && rm -f /tmp/bun.zip | tee -a "$HOME/.codify/bun-install.log"';

const COMMANDS = [
  LONG,
  'command -v bun',
  'if [ -d ~/x ]; then echo hi; else exit 1; fi # done',
  'FOO=1 sudo -E make install 2>&1 &> /dev/null',
  'echo $(date +%s) ${HOME} {a,b} `whoami` "a \\" b" \'single\' "unterminated',
  'cat <<EOF > out.txt\nline one\n  line "two"\nEOF',
  'for f in *.txt; do wc -l "$f"; done | sort -n',
  'a\\ b c|d&&e||f;g&h',
  '',
  '   ',
  '{ echo a; echo b; } > x',
  '$',
  '"',
  "'",
  '${',
  '$(',
];

const kinds = (command: string) => tokenizeShell(command).filter((t) => t.kind !== 'text').map((t) => `${t.kind}:${t.text}`);

describe('Shell highlighting', () => {
  it('never changes the text of a command', () => {
    for (const command of COMMANDS) {
      expect(tokenizeShell(command).map((t) => t.text).join('')).toBe(command);
    }
  });

  it('never changes the command when laying it out, only the spaces where lines break', () => {
    // Every character other than spaces and line breaks stays, in the same order
    const squash = (text: string) => text.replaceAll(/\s+/g, '');
    for (const command of COMMANDS) {
      for (const width of [10, 40, 80, 200]) {
        const lines = layoutShell(tokenizeShell(command), width).map((line) => line.map((t) => t.text).join(''));
        expect(squash(lines.join('\n'))).toBe(squash(command));
      }
    }
  });

  it('finds commands, strings, variables and operators', () => {
    expect(kinds('unzip -o x -d "$HOME/.bun" && echo \'$HOME\' >> ~/.zshrc')).toEqual([
      'command:unzip', 'string:"', 'variable:$HOME', 'string:/.bun"', 'operator:&&', 'command:echo', "string:'$HOME'", 'operator:>>',
    ]);
    expect(kinds('if true; then make; fi # done')).toEqual([
      'keyword:if', 'command:true', 'operator:;', 'keyword:then', 'command:make', 'operator:;', 'keyword:fi', 'comment:# done',
    ]);
  });

  it('reads the command after sudo, command and assignments', () => {
    expect(kinds('FOO=1 sudo -E make install 2>&1')).toEqual(['command:sudo', 'command:make', 'operator:2>&1']);
    expect(kinds('command -v bun')).toEqual(['command:command', 'command:bun']);
    expect(kinds('echo a &> /dev/null')).toEqual(['command:echo', 'operator:&>']);
  });

  it('keeps a command that fits on one line', () => {
    expect(highlightShell('make && make install', 80).map((l) => stripVTControlCharacters(l))).toEqual(['make && make install']);
  });

  it('splits a long command where a reader would', () => {
    expect(highlightShell(LONG, 80).map((l) => stripVTControlCharacters(l))).toEqual([
      'curl -fsSL',
      '    https://github.com/oven-sh/bun/releases/latest/download/bun-darwin-aarch64.zip',
      '    -o /tmp/bun.zip',
      '  && unzip -o /tmp/bun.zip -d "$HOME/.bun/bin"',
      '  && chmod +x "$HOME/.bun/bin/bun"',
      '  && echo \'export BUN_INSTALL="$HOME/.bun"\' >> ~/.zshrc',
      '  && rm -f /tmp/bun.zip',
      '  | tee -a "$HOME/.codify/bun-install.log"',
    ]);

    expect(highlightShell('cd /some/long/directory; make; make install', 30).map((l) => stripVTControlCharacters(l)))
      .toEqual(['cd /some/long/directory;', '  make;', '  make install']);
  });

  it('keeps the line breaks of a multi-line command', () => {
    expect(highlightShell('echo one\necho two', 80).map((l) => stripVTControlCharacters(l))).toEqual(['echo one', 'echo two']);
  });

  it('picks the light colors for light terminals', () => {
    expect(isLightBackground({ COLORFGBG: '0;15' })).toBe(true);
    expect(isLightBackground({ COLORFGBG: '15;default;0' })).toBe(false);
    expect(isLightBackground({ COLORFGBG: '0;7' })).toBe(true);
    expect(isLightBackground({})).toBe(false);
    expect(isLightBackground({ CODIFY_THEME: 'light', COLORFGBG: '15;0' })).toBe(true);
    expect(isLightBackground({ CODIFY_THEME: 'dark', COLORFGBG: '0;15' })).toBe(false);
  });
});
