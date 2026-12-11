import type { Key } from 'ink';

/**
 * The key with `return` set when the input is only line breaks. Between two prompts (one form closes, the next opens)
 * the terminal is briefly out of raw mode, and an Enter pressed then reaches the next prompt as "\n", which Ink reads as
 * text. Typed into a text field it replaced the default (the remembered answer) with a blank line.
 */
export function withEnter(input: string, key: Key): Key {
  return !key.return && input.length > 0 && /^[\n\r]+$/u.test(input) ? { ...key, return: true } : key;
}

/** What was typed, without line breaks and other control characters (they never belong in a one line answer) */
export function printable(input: string): string {
  // eslint-disable-next-line no-control-regex
  return input.replaceAll(/[\u{0}-\u{1F}\u{7F}]/gu, '');
}
