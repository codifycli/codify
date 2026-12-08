import chalk from 'chalk';

import { Settings } from '../settings/settings.js';

/**
 * Shell commands for people to read: split into tokens, laid out on lines at the places a reader would split them, and
 * colored like VS Code's shell highlighting (Dark+ or Light+, by the terminal's background).
 *
 * Only colors and line breaks are added. Joining the tokens gives back exactly the command, and the layout only
 * replaces the spaces around the places where it breaks a line. Syntax it doesn't know stays plain text.
 */

export type ShellTokenKind = 'command' | 'comment' | 'keyword' | 'operator' | 'string' | 'text' | 'variable';

export type ShellToken = {
  kind: ShellTokenKind;
  text: string;
}

const KEYWORDS = new Set([
  '!', 'case', 'do', 'done', 'elif', 'else', 'esac', 'fi', 'for', 'function', 'if', 'in', 'select', 'then', 'time',
  'until', 'while',
]);

// After these keywords a command comes next (`if grep ...`, `then make`)
const KEYWORDS_BEFORE_COMMAND = new Set(['!', 'do', 'elif', 'else', 'if', 'then', 'time', 'until', 'while']);

// Commands that run the command after them: `sudo make install`, `command -v bun`
const PRECOMMANDS = new Set(['builtin', 'command', 'env', 'exec', 'nice', 'nohup', 'sudo', 'xargs']);

// Separators between commands, longest first
const SEPARATOR = /^(?:&&|\|\||;;|\|&|\||;|&)/;
// Redirections: >, >>, 2>&1, &>, <, <<, <<<, <&3
const REDIRECTION = /^(?:\d+|&)?(?:>>|>\||>&|>|<<<|<<-|<<|<&|<>|<)(?:\d+|-)?/;
const VARIABLE = /^\$(?:\{[^}]*\}?|[A-Za-z_]\w*|[\d!#$*?@-])/;
const ASSIGNMENT = /^[A-Za-z_]\w*\+?=/;

/** Splits a command into tokens. `tokens.map((t) => t.text).join('')` is always the command. */
export function tokenizeShell(command: string): ShellToken[] {
  const tokens: ShellToken[] = [];
  const push = (kind: ShellTokenKind, text: string) => {
    if (text === '') {
      return;
    }

    const last = tokens.at(-1);
    if (last && last.kind === kind && kind !== 'command' && kind !== 'keyword' && kind !== 'operator') {
      last.text += text;
    } else {
      tokens.push({ kind, text });
    }
  };

  let i = 0;
  let isCommandPosition = true;
  // After `sudo`, `command`...: their flags (`sudo -E make`) come before the command
  let isAfterPrecommand = false;

  while (i < command.length) {
    const rest = command.slice(i);
    const char = command[i];

    if (char === '\n') {
      push('text', char);
      isCommandPosition = true;
      isAfterPrecommand = false;
      i += 1;
      continue;
    }

    if (char === ' ' || char === '\t') {
      const spaces = /^[\t ]+/.exec(rest)![0];
      push('text', spaces);
      i += spaces.length;
      continue;
    }

    if (char === '#') {
      const end = command.indexOf('\n', i);
      const comment = end === -1 ? rest : command.slice(i, end);
      push('comment', comment);
      i += comment.length;
      continue;
    }

    // Before separators: `&>` is a redirection
    const redirection = REDIRECTION.exec(rest);
    if (redirection) {
      tokens.push({ kind: 'operator', text: redirection[0] });
      i += redirection[0].length;
      continue;
    }

    const separator = SEPARATOR.exec(rest);
    if (separator) {
      tokens.push({ kind: 'operator', text: separator[0] });
      isCommandPosition = true;
      isAfterPrecommand = false;
      i += separator[0].length;
      continue;
    }

    // `{ ...; }` groups; `{a,b}` is a word
    if (char === '(' || char === ')' || ((char === '{' || char === '}') && /^.(?:[\s;&|)]|$)/.test(rest))) {
      tokens.push({ kind: 'operator', text: char });
      isCommandPosition = char === '(' || char === '{';
      isAfterPrecommand = false;
      i += 1;
      continue;
    }

    // A word: plain characters, quoted strings and variables until a space or an operator
    const word = readWord(command, i);
    const plain = word.parts.every((part) => part.kind === 'text') ? word.text : null;

    if (isCommandPosition && isAfterPrecommand && word.text.startsWith('-')) {
      for (const part of word.parts) push(part.kind, part.text);
    } else if (isCommandPosition && plain !== null && KEYWORDS.has(plain)) {
      tokens.push({ kind: 'keyword', text: plain });
      isCommandPosition = KEYWORDS_BEFORE_COMMAND.has(plain);
      isAfterPrecommand = false;
    } else if (isCommandPosition && ASSIGNMENT.test(word.text)) {
      // `FOO=bar make`: the command comes after the assignments
      for (const part of word.parts) push(part.kind, part.text);
    } else if (isCommandPosition && plain !== null) {
      tokens.push({ kind: 'command', text: plain });
      isAfterPrecommand = PRECOMMANDS.has(plain.slice(plain.lastIndexOf('/') + 1));
      isCommandPosition = isAfterPrecommand;
    } else {
      for (const part of word.parts) push(part.kind, part.text);
      isCommandPosition = false;
      isAfterPrecommand = false;
    }

    i += word.text.length;
  }

  return tokens;
}

/** Reads one word starting at `start`: its text and its parts (plain text, strings, variables) */
function readWord(command: string, start: number): { parts: ShellToken[]; text: string } {
  const parts: ShellToken[] = [];
  const add = (kind: ShellTokenKind, text: string) => {
    const last = parts.at(-1);
    if (last && last.kind === kind) {
      last.text += text;
    } else {
      parts.push({ kind, text });
    }
  };

  let i = start;
  while (i < command.length) {
    const char = command[i];
    const rest = command.slice(i);

    // `a{b,c}` and `${...}` are part of a word; a `{` or `}` alone is read as a group by the tokenizer
    if (/[\s&();<>|]/.test(char)) {
      break;
    }

    if (char === '\\') {
      add('text', command.slice(i, i + 2));
      i += 2;
      continue;
    }

    if (char === "'") {
      const end = command.indexOf("'", i + 1);
      const text = end === -1 ? rest : command.slice(i, end + 1);
      add('string', text);
      i += text.length;
      continue;
    }

    if (char === '"') {
      i = readDoubleQuoted(command, i, add);
      continue;
    }

    if (char === '$') {
      const length = variableLength(command, i);
      add('variable', command.slice(i, i + length));
      i += length;
      continue;
    }

    if (char === '`') {
      const end = command.indexOf('`', i + 1);
      const text = end === -1 ? rest : command.slice(i, end + 1);
      add('variable', text);
      i += text.length;
      continue;
    }

    add('text', char);
    i += 1;
  }

  // A word is at least one character, so the tokenizer always moves on
  if (i === start) {
    add('text', command[i]);
    i += 1;
  }

  return { parts, text: command.slice(start, i) };
}

/** A "double quoted" string with the variables in it. Returns where it ends. */
function readDoubleQuoted(command: string, start: number, add: (kind: ShellTokenKind, text: string) => void): number {
  add('string', '"');
  let i = start + 1;

  while (i < command.length && command[i] !== '"') {
    if (command[i] === '\\') {
      add('string', command.slice(i, i + 2));
      i += 2;
    } else if (command[i] === '$' || command[i] === '`') {
      const length = command[i] === '`'
        ? (command.includes('`', i + 1) ? command.indexOf('`', i + 1) - i + 1 : command.length - i)
        : variableLength(command, i);
      add(length > 1 ? 'variable' : 'string', command.slice(i, i + length));
      i += length;
    } else {
      add('string', command[i]);
      i += 1;
    }
  }

  if (i < command.length) {
    add('string', '"');
    i += 1;
  }

  return i;
}

/** The length of `$NAME`, `${...}`, `$(...)` or `$((...))` at `start`; 1 for a lone `$` */
function variableLength(command: string, start: number): number {
  if (command[start + 1] === '(') {
    let depth = 0;
    for (let i = start + 1; i < command.length; i++) {
      if (command[i] === '(') depth++;
      if (command[i] === ')' && --depth === 0) {
        return i - start + 1;
      }
    }

    return command.length - start;
  }

  return VARIABLE.exec(command.slice(start))?.[0].length ?? 1;
}

// Separators a line is broken before (`&& next`) or after (`first;`)
const BREAK_BEFORE = new Set(['&&', '|', '|&', '||']);
const BREAK_AFTER = new Set(['&', ';']);
const CHAIN_INDENT = '  ';
const ARGUMENT_INDENT = ' '.repeat(4);

/**
 * Lays the command out on lines no wider than `width` where it can. A command that fits stays on one line. Otherwise
 * each chained command starts a line (before `&&`, `||`, `|`, after `;`), indented by 2, and a command still too wide
 * continues before an argument, indented by 4. Line breaks in the command are kept. Returns the tokens of each line.
 */
export function layoutShell(tokens: ShellToken[], width: number): ShellToken[][] {
  const length = (line: ShellToken[]) => line.reduce((sum, token) => sum + token.text.length, 0);
  const sourceLines = splitAtNewlines(tokens);
  if (sourceLines.every((line) => length(line) <= width)) {
    return sourceLines;
  }

  const result: ShellToken[][] = [];
  for (const sourceLine of sourceLines) {
    for (const [idx, segment] of splitChain(sourceLine).entries()) {
      const indent = idx === 0 ? '' : CHAIN_INDENT;
      result.push(...wrapArguments(segment, indent, width));
    }
  }

  return result;
}

/** Splits at the newlines in the command (a token can span lines, like a multi-line string) */
function splitAtNewlines(tokens: ShellToken[]): ShellToken[][] {
  const lines: ShellToken[][] = [[]];
  for (const token of tokens) {
    const pieces = token.text.split('\n');
    for (const [idx, piece] of pieces.entries()) {
      if (idx > 0) lines.push([]);
      if (piece !== '') lines.at(-1)!.push({ kind: token.kind, text: piece });
    }
  }

  return lines;
}

/** Splits one line into its chained commands, without the spaces around the breaks */
function splitChain(line: ShellToken[]): ShellToken[][] {
  const segments: ShellToken[][] = [[]];
  for (const token of line) {
    const current = segments.at(-1)!;
    if (token.kind === 'operator' && BREAK_BEFORE.has(token.text) && current.length > 0) {
      trimEnd(current);
      segments.push([token]);
    } else if (token.kind === 'text' && /^\s+$/.test(token.text) && current.length === 0) {
      // Leading spaces after a break
    } else {
      current.push(token);
      if (token.kind === 'operator' && BREAK_AFTER.has(token.text)) {
        segments.push([]);
      }
    }
  }

  return segments.filter((segment) => segment.length > 0);
}

/** Breaks a command that is too wide before its arguments (at the spaces between words) */
function wrapArguments(segment: ShellToken[], indent: string, width: number): ShellToken[][] {
  const words = splitWords(segment);
  const lines: ShellToken[][] = [];
  let line: ShellToken[] = indent ? [{ kind: 'text', text: indent }] : [];
  let lineLength = indent.length;

  for (const [idx, word] of words.entries()) {
    const wordLength = word.reduce((sum, token) => sum + token.text.length, 0);
    const gap = idx === 0 ? 0 : 1;
    if (idx > 0 && lineLength + gap + wordLength > width) {
      lines.push(line);
      line = [{ kind: 'text', text: ARGUMENT_INDENT }];
      lineLength = ARGUMENT_INDENT.length;
    } else if (gap) {
      line.push({ kind: 'text', text: ' ' });
      lineLength += 1;
    }

    line.push(...word);
    lineLength += wordLength;
  }

  lines.push(line);
  return lines;
}

/** The words of a command: the tokens between spaces (spaces inside strings are part of the string token) */
function splitWords(segment: ShellToken[]): ShellToken[][] {
  const words: ShellToken[][] = [];
  let word: ShellToken[] = [];

  for (const token of segment) {
    if (token.kind !== 'text' || !/\s/.test(token.text)) {
      word.push(token);
      continue;
    }

    // A text token can hold spaces and characters: `a b` or ` -o`
    for (const [idx, piece] of token.text.split(/\s+/).entries()) {
      if (idx > 0 && word.length > 0) {
        words.push(word);
        word = [];
      }

      if (piece !== '') word.push({ kind: 'text', text: piece });
    }
  }

  if (word.length > 0) words.push(word);
  return words;
}

function trimEnd(tokens: ShellToken[]): void {
  while (tokens.length > 0 && tokens.at(-1)!.kind === 'text' && /^\s+$/.test(tokens.at(-1)!.text)) {
    tokens.pop();
  }
}

type Palette = Record<Exclude<ShellTokenKind, 'operator' | 'text'>, string>;

/** VS Code Dark+ */
const DARK: Palette = {
  command: '#DCDCAA',
  comment: '#6A9955',
  keyword: '#C586C0',
  string: '#CE9178',
  variable: '#9CDCFE',
};

/** VS Code Light+ */
const LIGHT: Palette = {
  command: '#795E26',
  comment: '#008000',
  keyword: '#AF00DB',
  string: '#A31515',
  variable: '#001080',
};

/**
 * Whether the terminal has a light background. `CODIFY_THEME=light|dark` decides, then the theme setting, else
 * `COLORFGBG` (set by iTerm2, Konsole, rxvt and others: `foreground;background`, colors 7 and 9 to 15 are light).
 * Unknown means dark.
 */
export function isLightBackground(env: NodeJS.ProcessEnv = process.env, setting: string = Settings.get('theme')): boolean {
  const theme = env.CODIFY_THEME?.toLowerCase();
  if (theme === 'light' || theme === 'dark') {
    return theme === 'light';
  }

  if (setting === 'light' || setting === 'dark') {
    return setting === 'light';
  }

  const background = Number(env.COLORFGBG?.split(';').at(-1));
  return Number.isSafeInteger(background) && (background === 7 || (background >= 9 && background <= 15));
}

/** Colors one token. Operators and plain text keep the terminal's own color. */
export function colorShellToken(token: ShellToken, isLight = isLightBackground()): string {
  if (token.kind === 'operator' || token.kind === 'text') {
    return token.text;
  }

  return chalk.hex((isLight ? LIGHT : DARK)[token.kind])(token.text);
}

/** The command laid out on lines no wider than `width` (where it can) and colored. */
export function highlightShell(command: string, width: number, isLight = isLightBackground()): string[] {
  return layoutShell(tokenizeShell(command), width)
    .map((line) => line.map((token) => colorShellToken(token, isLight)).join(''));
}
