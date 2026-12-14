/**
 * The terminal the dashboard shows commands in (xterm.js) supports 256 colors and 24-bit color. Without saying so
 * (node-pty's default `xterm-color` and no COLORTERM), chalk and Ink use 16 colors, and the light palette's shades
 * (src/ui/palette.ts) are rounded to black or gray.
 */
export const TERMINAL_NAME = 'xterm-256color';

export function terminalEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return { ...env, COLORTERM: 'truecolor' };
}
