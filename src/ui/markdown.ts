import chalk from 'chalk';
import { stripVTControlCharacters } from 'node:util';

import { colorShellToken, isLightBackground, tokenizeShell } from './shell-highlight.js';
import { HEADING } from './theme.js';

/**
 * Markdown for the terminal: the agent's replies in `codify prompt`. Only what chat replies use: headings, lists,
 * quotes, rules, fenced code, tables and the inline styles (bold, italic, strikethrough, code, links).
 *
 * Text is wrapped here, not by Ink, so list items and quotes keep their indent on every line. Single line breaks are
 * kept (like GitHub comments), since models use them for short lines that belong apart.
 *
 * Replies are rendered while they stream, so unfinished syntax must not break the rest: an inline marker without its
 * closing one stays plain text, and a code fence that isn't closed yet runs to the end.
 */

export type MarkdownOptions = {
  /** Columns to wrap at */
  width: number;
  isLight?: boolean;
}

const IS_UNICODE = process.platform !== 'win32' && process.env.TERM !== 'linux';
const BULLET = IS_UNICODE ? '•' : '*';
const QUOTE = IS_UNICODE ? '│' : '|';
const RULE = IS_UNICODE ? '─' : '-';
const COLUMN = IS_UNICODE ? '│' : '|';

const SHELL_LANGUAGES = new Set(['bash', 'console', 'sh', 'shell', 'shellscript', 'zsh']);

const FENCE = /^(\s*)(`{3,}|~{3,})\s*([^\s`]*)/;
const HEADING_LINE = /^\s{0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/;
const RULE_LINE = /^\s{0,3}([*_-])(?:\s*\1){2,}\s*$/;
const QUOTE_LINE = /^\s{0,3}>\s?(.*)$/;
const LIST_ITEM = /^(\s*)([*+-]|\d{1,9}[.)])\s+(.*)$/;
const TABLE_SEPARATOR = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;

/** The rendered lines, each no wider than `width` except code and words longer than the width */
export function renderMarkdown(markdown: string, options: MarkdownOptions): string[] {
  const width = Math.max(10, options.width);
  const isLight = options.isLight ?? isLightBackground();
  return renderBlocks(markdown.replaceAll('\r\n', '\n').split('\n'), width, isLight);
}

/** Width of a rendered line as the terminal shows it (escape codes removed) */
export function visibleWidth(line: string): number {
  return [...stripVTControlCharacters(line)].length;
}

function renderBlocks(lines: string[], width: number, isLight: boolean): string[] {
  const out: string[] = [];
  const blank = () => {
    if (out.length > 0 && out.at(-1) !== '') {
      out.push('');
    }
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    if (line.trim() === '') {
      blank();
      i++;
      continue;
    }

    const fence = FENCE.exec(line);
    if (fence) {
      const [, indent, marker, language] = fence;
      const code: string[] = [];
      i++;
      while (i < lines.length && !isClosingFence(lines[i], marker)) {
        code.push(lines[i].startsWith(indent) ? lines[i].slice(indent.length) : lines[i].trimStart());
        i++;
      }

      i++; // The closing fence (past the end when the block isn't closed yet)
      out.push(...renderCode(code, language.toLowerCase(), isLight));
      continue;
    }

    const heading = HEADING_LINE.exec(line);
    if (heading) {
      out.push(...wrapInline(heading[2], width, (text) => chalk.bold[HEADING](text)));
      i++;
      continue;
    }

    if (RULE_LINE.test(line)) {
      out.push(chalk.dim(RULE.repeat(Math.min(width, 40))));
      i++;
      continue;
    }

    if (QUOTE_LINE.test(line)) {
      const quoted: string[] = [];
      while (i < lines.length && QUOTE_LINE.test(lines[i])) {
        quoted.push(QUOTE_LINE.exec(lines[i])![1]);
        i++;
      }

      const prefix = chalk.dim(`${QUOTE} `);
      out.push(...renderBlocks(quoted, width - 2, isLight).map((l) => prefix + l));
      continue;
    }

    if (isTableStart(lines, i)) {
      const rows: string[] = [lines[i]];
      i += 2; // The header and the separator
      while (i < lines.length && lines[i].includes('|') && lines[i].trim() !== '') {
        rows.push(lines[i]);
        i++;
      }

      out.push(...renderTable(rows.map((row) => splitRow(row)), width));
      continue;
    }

    const item = LIST_ITEM.exec(line);
    if (item) {
      const [, indent, marker, first] = item;
      // Continuation lines: indented under the item, not a new item or another block
      const text = [first];
      i++;
      while (i < lines.length && /^\s+\S/.test(lines[i]) && !isBlockStart(lines, i)) {
        text.push(lines[i].trim());
        i++;
      }

      const shown = /^\d/.test(marker) ? marker : BULLET;
      const lead = ' '.repeat(Math.min(indent.length, 12));
      const hang = ' '.repeat(lead.length + shown.length + 1);
      const body = text.flatMap((t) => wrapInline(t, width - hang.length));
      out.push(...body.map((l, idx) => (idx === 0 ? `${lead}${shown} ${l}` : hang + l)));
      continue;
    }

    // A paragraph: up to the next block. Its line breaks are kept.
    out.push(...wrapInline(line.trim(), width));
    i++;
  }

  while (out.at(-1) === '') {
    out.pop();
  }

  return out;
}

function isClosingFence(line: string, marker: string): boolean {
  const trimmed = line.trim();
  return trimmed.startsWith(marker) && trimmed.split('').every((c) => c === marker[0]);
}

function isBlockStart(lines: string[], i: number): boolean {
  const line = lines[i];
  return FENCE.test(line) || HEADING_LINE.test(line) || RULE_LINE.test(line) || QUOTE_LINE.test(line)
    || LIST_ITEM.test(line) || isTableStart(lines, i);
}

function renderCode(code: string[], language: string, isLight: boolean): string[] {
  const indent = '  ';
  if (SHELL_LANGUAGES.has(language)) {
    return code.map((line) => indent + tokenizeShell(line).map((token) => colorShellToken(token, isLight)).join(''));
  }

  return code.map((line) => indent + line);
}

// Tables

function isTableStart(lines: string[], i: number): boolean {
  return lines[i].includes('|') && i + 1 < lines.length && lines[i + 1].includes('-')
    && TABLE_SEPARATOR.test(lines[i + 1]) && lines[i + 1].includes('|');
}

function splitRow(row: string): string[] {
  let text = row.trim();
  if (text.startsWith('|')) {
    text = text.slice(1);
  }

  if (text.endsWith('|') && !text.endsWith('\\|')) {
    text = text.slice(0, -1);
  }

  // `\|` is a pipe inside a cell
  return text.split(/(?<!\\)\|/).map((cell) => cell.trim().replaceAll('\\|', '|'));
}

/**
 * Columns padded to line up, when they fit in the width. Wider tables become one record per row (the first column
 * bold, then `Header  value` lines), which reads better than columns wrapped across the screen.
 */
function renderTable(rows: string[][], width: number): string[] {
  const [header, ...body] = rows;
  const count = Math.max(...rows.map((r) => r.length));
  const cells = rows.map((r) => Array.from({ length: count }, (_, c) => renderInline(r[c] ?? '')));
  const widths = Array.from({ length: count }, (_, c) => Math.max(...cells.map((r) => visibleWidth(r[c]))));
  const separator = chalk.dim(` ${COLUMN} `);
  const total = widths.reduce((sum, w) => sum + w, 0) + (3 * (count - 1));

  if (total <= width) {
    const pad = (cell: string, c: number) => cell + ' '.repeat(widths[c] - visibleWidth(cell));
    const line = (row: string[]) => row.map((cell, c) => pad(cell, c)).join(separator).trimEnd();
    return [
      line(cells[0].map((cell) => chalk.bold(cell))),
      chalk.dim(widths.map((w) => RULE.repeat(w)).join(IS_UNICODE ? '─┼─' : '-+-')),
      ...cells.slice(1).map((row) => line(row)),
    ];
  }

  const labels = header.map((h) => stripVTControlCharacters(renderInline(h)));
  const labelWidth = Math.min(20, Math.max(...labels.slice(1).map((l) => [...l].length), 0));
  const out: string[] = [];
  for (const row of body) {
    if (out.length > 0) {
      out.push('');
    }

    out.push(...wrapInline(row[0] ?? '', width, chalk.bold));
    for (let c = 1; c < count; c++) {
      if (!row[c]) {
        continue;
      }

      const label = (labels[c] ?? '').padEnd(labelWidth);
      const indent = ' '.repeat(2 + labelWidth + 2);
      const value = wrapInline(row[c], Math.max(10, width - indent.length));
      out.push(...value.map((l, idx) => (idx === 0 ? `  ${chalk.dim(label)}  ${l}` : indent + l)));
    }
  }

  return out;
}

// Inline

type Style = {
  bold?: boolean;
  code?: boolean;
  italic?: boolean;
  link?: boolean;
  strike?: boolean;
  url?: boolean;
}

type Segment = {
  style: Style;
  text: string;
}

/** Inline markdown as one styled string, not wrapped (table cells) */
export function renderInline(text: string): string {
  return parseInline(text, {}).map((s) => styleText(s.text, s.style)).join('');
}

function styleText(text: string, style: Style): string {
  let styled = text;
  if (style.code) {
    styled = chalk.cyan(styled);
  }

  if (style.url) {
    styled = chalk.dim(styled);
  }

  if (style.link) {
    styled = chalk.underline(styled);
  }

  if (style.bold) {
    styled = chalk.bold(styled);
  }

  if (style.italic) {
    styled = chalk.italic(styled);
  }

  if (style.strike) {
    styled = chalk.strikethrough(styled);
  }

  return styled;
}

/**
 * Wraps a line of inline markdown at spaces. Each word is styled on its own, so a style never runs across a line break
 * and the widths are measured without escape codes. `outer` styles the whole line (headings).
 */
function wrapInline(text: string, width: number, outer?: (text: string) => string): string[] {
  const words: Array<{ styled: string; width: number }> = [];
  let current: { styled: string; width: number } | null = null;

  for (const segment of parseInline(text, {})) {
    for (const part of segment.text.split(/( +)/)) {
      if (part === '') {
        continue;
      }

      if (part.trim() === '') {
        current = null;
        continue;
      }

      const styled = styleText(part, segment.style);
      if (current) {
        current.styled += styled;
        current.width += [...part].length;
      } else {
        current = { styled, width: [...part].length };
        words.push(current);
      }
    }
  }

  const lines: string[] = [];
  let line: string[] = [];
  let used = 0;
  for (const word of words) {
    if (line.length > 0 && used + 1 + word.width > width) {
      lines.push(line.join(' '));
      line = [];
      used = 0;
    }

    used += (line.length > 0 ? 1 : 0) + word.width;
    line.push(outer ? outer(word.styled) : word.styled);
  }

  lines.push(line.join(' '));
  return lines;
}

const isWordChar = (char: string | undefined) => char !== undefined && /[\p{L}\p{N}]/u.test(char);

function parseInline(text: string, style: Style): Segment[] {
  const segments: Segment[] = [];
  let plain = '';
  const flush = () => {
    if (plain) {
      segments.push({ style, text: plain });
      plain = '';
    }
  };

  let i = 0;
  while (i < text.length) {
    const char = text[i];
    const rest = text.slice(i);

    // Escapes: `\*` is a star
    if (char === '\\' && i + 1 < text.length && /[!"#$%&'()*+,./:;<=>?@[\\\]^_`{|}~-]/.test(text[i + 1])) {
      plain += text[i + 1];
      i += 2;
      continue;
    }

    // Code: `x` or ``x ` y``, its content as written
    if (char === '`') {
      const run = /^`+/.exec(rest)![0];
      const end = text.indexOf(run, i + run.length);
      if (end > i + run.length && text[end + run.length] !== '`') {
        flush();
        const content = text.slice(i + run.length, end);
        const trimmed = /^ .* $/.test(content) && content.trim() !== '' ? content.slice(1, -1) : content;
        segments.push({ style: { ...style, code: true }, text: trimmed });
        i = end + run.length;
        continue;
      }

      plain += run;
      i += run.length;
      continue;
    }

    // Links: [text](url), and autolinks <https://...>
    if (char === '[') {
      const link = /^\[([^\]]+)\]\(\s*<?([^\s)>]+)>?(?:\s+"[^"]*")?\s*\)/.exec(rest);
      if (link) {
        flush();
        const [whole, label, url] = link;
        if (label === url || label === url.replace(/^(?:https?:\/\/|mailto:)/, '')) {
          segments.push({ style: { ...style, link: true }, text: url });
        } else {
          segments.push(...parseInline(label, { ...style, link: true }), { style: { ...style, url: true }, text: ` (${url})` });
        }

        i += whole.length;
        continue;
      }
    }

    if (char === '<') {
      const autolink = /^<((?:https?:\/\/|mailto:)[^\s>]+)>/.exec(rest);
      if (autolink) {
        flush();
        segments.push({ style: { ...style, link: true }, text: autolink[1] });
        i += autolink[0].length;
        continue;
      }
    }

    // Bold, italic and strikethrough: only with a closing marker, so a reply cut mid-stream shows the marker as text
    const delimiter = /^(\*\*\*|___|\*\*|__|~~|\*|_)/.exec(rest)?.[0];
    if (delimiter) {
      const end = findClosing(text, i, delimiter);
      if (end !== -1) {
        flush();
        const inner = text.slice(i + delimiter.length, end);
        const added: Style = delimiter === '~~'
          ? { strike: true }
          : { bold: delimiter.length >= 2 || undefined, italic: delimiter.length !== 2 || undefined };
        segments.push(...parseInline(inner, { ...style, ...added }));
        i = end + delimiter.length;
        continue;
      }

      plain += delimiter;
      i += delimiter.length;
      continue;
    }

    plain += char;
    i++;
  }

  flush();
  return segments;
}

/**
 * Where the closing `delimiter` of the one at `start` is, or -1. The content can't start or end with a space, and `_`
 * only works at word boundaries (`snake_case_name` stays as it is).
 */
function findClosing(text: string, start: number, delimiter: string): number {
  const open = start + delimiter.length;
  if (open >= text.length || /\s/.test(text[open])) {
    return -1;
  }

  const isUnderscore = delimiter.startsWith('_');
  if (isUnderscore && isWordChar(text[start - 1])) {
    return -1;
  }

  let from = open;
  while (from < text.length) {
    const end = text.indexOf(delimiter, from);
    if (end === -1) {
      return -1;
    }

    const isValid = end > open
      && !/\s/.test(text[end - 1])
      && text[end - 1] !== '\\'
      // `*a **b** c*`: a single marker doesn't close on part of a double one
      && (delimiter.length > 1 || (text[end + 1] !== delimiter && text[end - 1] !== delimiter))
      && (!isUnderscore || !isWordChar(text[end + delimiter.length]));
    if (isValid) {
      return end;
    }

    from = end + 1;
  }

  return -1;
}
