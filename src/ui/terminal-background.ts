/**
 * Asks the terminal for its background color (OSC 11), for the Auto theme in terminals that don't set COLORFGBG
 * (Terminal.app, Ghostty, WezTerm, kitty, VS Code). The query is followed by a device attributes request (DA1), which
 * every terminal answers, so a terminal that ignores OSC 11 costs one round trip instead of the whole timeout.
 */

const OSC11_QUERY = '\u001B]11;?\u001B\\';
const DA1_QUERY = '\u001B[c';
const TIMEOUT_MS = 500;

/** The background's lightness from an OSC 11 answer (`ESC ] 11 ; rgb:ffff/ffff/ffff ESC \`), or null without one */
export function parseBackgroundLuminance(answer: string): null | number {
  const match = /\]11;rgba?:([\da-f]+)\/([\da-f]+)\/([\da-f]+)/i.exec(answer);
  if (!match) {
    return null;
  }

  // Each channel has 1 to 4 hex digits
  const [r, g, b] = match.slice(1, 4).map((hex) => Number.parseInt(hex, 16) / (16 ** hex.length - 1));
  // Relative luminance (sRGB)
  const linear = (c: number) => (c <= 0.039_28 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

/** Whether the background the terminal reports is light, or null when it doesn't say (or there is no terminal) */
export async function queryTerminalBackground(
  stdin: NodeJS.ReadStream = process.stdin,
  stdout: NodeJS.WriteStream = process.stdout,
): Promise<boolean | null> {
  if (!stdin.isTTY || !stdout.isTTY || process.env.CI || typeof stdin.setRawMode !== 'function') {
    return null;
  }

  const wasRaw = stdin.isRaw;
  return new Promise((resolve) => {
    let answer = '';
    const finish = () => {
      clearTimeout(timer);
      stdin.off('data', onData);
      stdin.setRawMode(wasRaw);
      stdin.pause();
      const luminance = parseBackgroundLuminance(answer);
      resolve(luminance === null ? null : luminance > 0.4);
    };

    const onData = (data: Buffer) => {
      answer += data.toString('latin1');
      // The DA1 answer (ESC [ ? ... c) comes after the OSC 11 one, if there is one
      if (/\u001B\[\?[\d;]*c/.test(answer)) {
        finish();
      }
    };

    const timer = setTimeout(finish, TIMEOUT_MS);
    stdin.setRawMode(true);
    stdin.on('data', onData);
    stdin.resume();
    stdout.write(OSC11_QUERY + DA1_QUERY);
  });
}
