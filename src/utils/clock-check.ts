import chalk from 'chalk';

import { config } from '../config.js';
import { DefaultReporter } from '../ui/reporters/default-reporter.js';
import { PlainReporter } from '../ui/reporters/plain-reporter.js';
import { Reporter } from '../ui/reporters/reporter.js';
import { OsUtils } from './os-utils.js';
import { spawnSafe } from './spawn.js';
import { SudoUtils } from './sudo.js';

/** Clocks further off than this get a warning. apt can reject package lists published in that gap ("not valid yet"). */
export const MAX_CLOCK_OFFSET_MS = 5 * 60_000;

const TIMEOUT_MS = 5000;
const SYNC_WAIT_MS = 30_000;

let checked = false;

/**
 * How far the server's clock is ahead of this machine's (negative: this machine is ahead), from the `Date` header of a
 * request to Codify's API. Half the round trip is added to the server's time. Null when the server can't be reached or
 * sends no date: then nothing is checked.
 */
export async function serverClockOffset(url = config.apiUrl, fetchImpl: typeof fetch = fetch): Promise<number | null> {
  const sent = Date.now();
  try {
    const response = await fetchImpl(url, { method: 'HEAD', signal: AbortSignal.timeout(TIMEOUT_MS) });
    const received = Date.now();
    const serverTime = Date.parse(response.headers.get('date') ?? '');
    if (Number.isNaN(serverTime)) {
      return null;
    }

    return serverTime + (received - sent) / 2 - received;
  } catch {
    return null;
  }
}

/** "10h 12m behind", "7m ahead" */
export function describeClockOffset(offsetMs: number): string {
  const minutes = Math.round(Math.abs(offsetMs) / 60_000);
  const days = Math.floor(minutes / (24 * 60));
  const hours = Math.floor((minutes % (24 * 60)) / 60);
  const rest = minutes % 60;
  const amount = [days && `${days}d`, hours && `${hours}h`, (rest || (!days && !hours)) && `${rest}m`].filter(Boolean).join(' ');
  return `${amount} ${offsetMs > 0 ? 'behind' : 'ahead'}`;
}

function clockMessage(offsetMs: number): string {
  return `The clock on this machine is ${describeClockOffset(offsetMs)}. Package managers reject package lists that look`
    + ' like they come from the future, and HTTPS downloads can fail, so installs may fail.';
}

/**
 * Before a command changes the system (apply, destroy): warns when this machine's clock is more than 5 minutes off and,
 * on Linux in an interactive terminal, offers to turn on time sync (`timedatectl set-ntp true`). Nothing is changed
 * without the user's answer, and an unreachable server or a declined fix never stops the command. Runs once per process.
 */
export async function checkClock(reporter: Reporter, options: { autoApprove?: boolean } = {}): Promise<void> {
  if (checked) {
    return;
  }

  checked = true;
  const offset = await serverClockOffset();
  if (offset === null || Math.abs(offset) <= MAX_CLOCK_OFFSET_MS) {
    return;
  }

  const interactive = reporter instanceof DefaultReporter || reporter instanceof PlainReporter;
  if (!OsUtils.isLinux() || !interactive || options.autoApprove) {
    const fix = OsUtils.isMacOS()
      ? 'Turn on "Set time and date automatically" in System Settings > General > Date & Time.'
      : 'Turn on time sync with `sudo timedatectl set-ntp true`.';
    process.stderr.write(chalk.yellow(`${clockMessage(offset)} ${fix}\n`));
    return;
  }

  const confirmed = await reporter.promptConfirmation(`${clockMessage(offset)}\nTurn on time sync now? Codify runs \`sudo timedatectl set-ntp true\` and waits up to 30 seconds for the clock to catch up.`);
  if (!confirmed) {
    return;
  }

  const command = 'timedatectl set-ntp true';
  const password = await SudoUtils.isPasswordless()
    ? undefined
    : await reporter.promptSudo('codify', { command, options: { requiresRoot: true } });
  if (password === undefined && !(await SudoUtils.isPasswordless())) {
    return;
  }

  const result = await spawnSafe(command, { requiresRoot: true }, undefined, password);
  if (result.status !== 'success') {
    process.stderr.write(chalk.yellow(`Couldn't turn on time sync: ${result.data.trim()}\n`));
    return;
  }

  const deadline = Date.now() + SYNC_WAIT_MS;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    const current = await serverClockOffset();
    if (current !== null && Math.abs(current) <= MAX_CLOCK_OFFSET_MS) {
      return;
    }
  }

  const current = await serverClockOffset();
  if (current !== null && Math.abs(current) > MAX_CLOCK_OFFSET_MS) {
    process.stderr.write(chalk.yellow(`Time sync is on, but the clock is still ${describeClockOffset(current)}. The network may`
      + ' block NTP (port 123): check `timedatectl timesync-status`, or set the time by hand with `sudo date -s`.\n'));
  }
}

/** For tests */
export function resetClockCheck(): void {
  checked = false;
}
