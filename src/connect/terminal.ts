/**
 * The terminal the dashboard shows commands in (xterm.js) supports 256 colors and 24-bit color. Without saying so
 * (node-pty's default `xterm-color` and no COLORTERM), chalk and Ink use 16 colors. `FORCE_COLOR` decides over both
 * and comes from whatever started the connect server (the desktop app is started by the desktop, not a terminal), so
 * it is set too: 24-bit, which xterm.js always draws.
 */
export const TERMINAL_NAME = 'xterm-256color';

export function terminalEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return { ...env, COLORTERM: 'truecolor', FORCE_COLOR: '3' };
}
