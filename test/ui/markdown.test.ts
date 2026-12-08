import chalk from 'chalk';
import { stripVTControlCharacters } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { tailLines } from '../../src/prompt/ui/message-view.js';
import { renderInline, renderMarkdown, visibleWidth } from '../../src/ui/markdown.js';

const plain = (markdown: string, width = 80) => renderMarkdown(markdown, { isLight: false, width })
  .map((line) => stripVTControlCharacters(line));

describe('renderMarkdown', () => {
  let level: typeof chalk.level;
  beforeEach(() => {
    level = chalk.level;
    chalk.level = 1;
  });
  afterEach(() => {
    chalk.level = level;
  });

  it('removes inline markers and styles the text', () => {
    expect(plain('Use **nvm** with *pnpm*, ~~npm~~ and `codify apply`.')).toEqual(['Use nvm with pnpm, npm and codify apply.']);
    expect(renderInline('**bold**')).toBe(chalk.bold('bold'));
    expect(renderInline('*it*')).toBe(chalk.italic('it'));
    expect(renderInline('`x`')).toBe(chalk.cyan('x'));
    expect(renderInline('***both***')).toBe(chalk.italic(chalk.bold('both')));
    expect(plain('*a **b** c*')).toEqual(['a b c']);
  });

  it('leaves text that only looks like markdown alone', () => {
    expect(plain('snake_case_name and 5 * 3 * 2 and a_b_c')).toEqual(['snake_case_name and 5 * 3 * 2 and a_b_c']);
    expect(plain('\\*not italic\\*')).toEqual(['*not italic*']);
    expect(plain('`a ** b`')).toEqual(['a ** b']);
  });

  it('shows unclosed markers as text while a reply streams', () => {
    expect(plain('Some **bold and `code')).toEqual(['Some **bold and `code']);
    expect(plain('```bash\nbrew install nvm')).toEqual(['  brew install nvm']);
  });

  it('renders links with their url', () => {
    expect(plain('See [the docs](https://codifycli.com/docs).')).toEqual(['See the docs (https://codifycli.com/docs).']);
    expect(plain('[https://a.dev](https://a.dev) and <https://b.dev>')).toEqual(['https://a.dev and https://b.dev']);
  });

  it('renders headings, rules and quotes', () => {
    const lines = plain('## Setting up\n\n> quoted **text**\n> second\n\n---');
    expect(lines[0]).toBe('Setting up');
    expect(lines.slice(2, 4).map((l) => l.slice(2))).toEqual(['quoted text', 'second']);
    expect(lines[5]).toMatch(/^[─-]{40}$/);
    expect(renderMarkdown('# Title', { width: 80 })[0]).toContain(chalk.bold.magenta('Title'));
  });

  it('keeps single line breaks and collapses blank lines', () => {
    expect(plain('one\ntwo\n\n\n\nthree\n\n')).toEqual(['one', 'two', '', 'three']);
  });

  it('wraps list items with a hanging indent', () => {
    const lines = plain('1. Install nvm first, then pick a version to use\n   continued here\n  - nested **item**', 30);
    expect(lines[0]).toBe('1. Install nvm first, then');
    expect(lines.slice(1, -1).every((l) => l.startsWith('   '))).toBe(true);
    expect(lines.join(' ').replaceAll(/\s+/g, ' ')).toContain('pick a version to use continued here');
    expect(lines.at(-1)).toMatch(/^ {2}[•*] nested item$/);
    expect(lines.every((l) => visibleWidth(l) <= 30)).toBe(true);
  });

  it('keeps code blocks as written and highlights shell', () => {
    const md = 'Run:\n\n```bash\nbrew install nvm && echo "$HOME"\n```\n\n```json\n{ "a":   1 }\n```';
    expect(plain(md, 20)).toEqual(['Run:', '', '  brew install nvm && echo "$HOME"', '', '  { "a":   1 }']);
    const shell = renderMarkdown('```sh\nbrew install\n```', { isLight: false, width: 80 })[0];
    expect(shell).not.toBe('  brew install');
    expect(renderMarkdown('```\n**not bold**\n```', { width: 80 })).toEqual(['  **not bold**']);
  });

  it('lines up tables that fit', () => {
    const lines = plain('| Tool | Version |\n|---|:---:|\n| nvm | 0.40 |\n| **pnpm** | 9 |');
    expect(lines).toHaveLength(4);
    expect(lines[0]).toMatch(/^Tool +[│|] Version$/);
    expect(lines[2].indexOf('0.40')).toBe(lines[0].indexOf('Version'));
    expect(lines[3]).toMatch(/^pnpm +[│|] 9$/);
  });

  it('shows tables too wide for the terminal as records', () => {
    const lines = plain('| Tool | Why |\n|---|---|\n| nvm | Manages several versions of Node side by side |', 30);
    expect(lines[0]).toBe('nvm');
    expect(lines[1]).toMatch(/^ {2}Why {2}Manages/);
    expect(lines.every((l) => visibleWidth(l) <= 30)).toBe(true);
  });
});

describe('tailLines', () => {
  it('measures lines without their escape codes', () => {
    const line = chalk.level > 0 ? chalk.bold('x'.repeat(10)) : `\u001B[1m${'x'.repeat(10)}\u001B[22m`;
    expect(tailLines([line, line, line].join('\n'), 4, 10)).toBe([line, line, line].join('\n'));
  });
});
