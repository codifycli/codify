import chalk from 'chalk';

import { config } from '../config.js';
import { DashboardReporter } from '../ui/reporters/dashboard-reporter.js';
import { DefaultReporter } from '../ui/reporters/default-reporter.js';
import { PlainReporter } from '../ui/reporters/plain-reporter.js';
import { Reporter } from '../ui/reporters/reporter.js';
import { OsUtils } from './os-utils.js';
import { spawnSafe } from './spawn.js';
import { SudoUtils } from './sudo.js';

/** Clocks further off than this get a warning. apt can reject package lists published in that gap ("not valid yet"). */
export const MAX_CLOCK_OFFSET_MS = 5 * 60_000;

const TIMEOUT_MS = 5000;
let syncWaitMs = 30_000;
// chronyc burst takes a few seconds to collect new measurements before makestep can use them
let burstWaitMs = 10_000;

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

export type TimeService = 'chrony' | 'none' | 'timesyncd';

/**
 * The time sync service that runs. Ubuntu 25.10+ and Fedora use chrony, older Ubuntu and Debian systemd-timesyncd.
 * Turning time sync on (`timedatectl set-ntp true`) isn't enough when one already runs: chrony only jumps the clock in
 * its first updates after it starts (Ubuntu's `makestep 1 3`), after that it corrects at most 1/12 faster, so a VM
 * resumed 10 hours behind would take days. It has to be told to jump the clock.
 */
export async function detectTimeService(): Promise<TimeService> {
  for (const unit of ['chrony', 'chronyd']) {
    if ((await spawnSafe(`systemctl is-active --quiet ${unit}`)).status === 'success') {
      return 'chrony';
    }
  }

  if ((await spawnSafe('systemctl is-active --quiet systemd-timesyncd')).status === 'success') {
    return 'timesyncd';
  }

  return 'none';
}

/** The commands (as root) that make the time service set the clock now */
export function syncCommands(service: TimeService): string[] {
  switch (service) {
    // burst takes new measurements, makestep jumps the clock by the whole offset instead of slewing
    case 'chrony': {
      return ['chronyc burst 4/4', 'chronyc makestep'];
    }

    // timesyncd jumps the clock on its first sync after it starts
    case 'timesyncd': {
      return ['systemctl restart systemd-timesyncd'];
    }

    // Time sync is off: turn it on, then the service that starts is nudged too
    case 'none': {
      return ['timedatectl set-ntp true'];
    }
  }
}

let say = (message: string): void => { process.stderr.write(`${message}\n`); };

function status(message: string): void {
  say(chalk.dim(message));
}

function warn(message: string): void {
  say(chalk.yellow(message));
}

/**
 * How to fix the clock by hand. Windows only gets the advice: `w32tm /resync` needs an administrator terminal, which
 * Codify can't open yet (src/utils/windows-elevation.ts).
 */
export function clockFix(platform = process.platform): string {
  switch (platform) {
    case 'darwin': {
      return 'Turn on "Set time and date automatically" in System Settings > General > Date & Time.';
    }

    case 'win32': {
      return 'Turn on "Set time automatically" and click "Sync now" in Settings > Time & language > Date & time, or run `w32tm /resync` in a terminal opened as administrator.';
    }

    default: {
      return 'Turn on time sync with `sudo timedatectl set-ntp true`.';
    }
  }
}

/** Polls the server until the clock is within the limit. The last offset, or null when the server can't be reached. */
async function waitForClock(waitMs: number): Promise<number | null> {
  const deadline = Date.now() + waitMs;
  let current = await serverClockOffset();
  while (current !== null && Math.abs(current) > MAX_CLOCK_OFFSET_MS && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    current = await serverClockOffset();
  }

  return current;
}

/** The sudo password: undefined when none is needed, null when the user cancelled */
async function sudoPassword(reporter: Reporter, command: string): Promise<null | string | undefined> {
  if (await SudoUtils.isPasswordless()) {
    return undefined;
  }

  const password = await reporter.promptSudo('codify', { command, options: { requiresRoot: true } });
  return password === undefined ? null : password;
}

/**
 * Before a command changes the system (apply, destroy): warns when this machine's clock is more than 5 minutes off and,
 * on Linux in an interactive terminal, offers to fix it (macOS and Windows get how to fix it). The running time service sets the clock now (chrony,
 * timesyncd), and if that doesn't work (NTP blocked) the clock can be set from the server's time. Nothing is changed
 * without the user's answer, and an unreachable server or a declined fix never stops the command. Runs once per process.
 */
export async function checkClock(reporter: Reporter, options: { autoApprove?: boolean } = {}): Promise<void> {
  if (checked) {
    return;
  }

  checked = true;
  // Nobody sees the terminal of a run shown by the dashboard
  if (reporter instanceof DashboardReporter) {
    say = (message) => { void reporter.displayMessage(message); };
  }

  const offset = await serverClockOffset();
  if (offset === null || Math.abs(offset) <= MAX_CLOCK_OFFSET_MS) {
    return;
  }

  const interactive = reporter instanceof DefaultReporter || reporter instanceof PlainReporter || reporter instanceof DashboardReporter;
  if (!OsUtils.isLinux() || !interactive || options.autoApprove) {
    warn(`${clockMessage(offset)} ${clockFix()}`);
    return;
  }

  let service = await detectTimeService();
  let commands = syncCommands(service);
  const confirmed = await reporter.promptConfirmation(`${clockMessage(offset)}\nSync the clock now? Codify runs \`sudo ${commands.join(' && sudo ')}\` and waits up to 30 seconds.`);
  if (!confirmed) {
    return;
  }

  const password = await sudoPassword(reporter, commands[0]);
  if (password === null) {
    return;
  }

  const run = async (command: string): Promise<boolean> => {
    const result = await spawnSafe(command, { requiresRoot: true }, undefined, password);
    if (result.status !== 'success') {
      warn(`\`${command}\` failed: ${result.data.trim()}`);
    }

    return result.status === 'success';
  };

  status('Syncing the clock (up to 30 seconds)...');
  if (service === 'none') {
    if (!(await run(commands[0]))) return;
    service = await detectTimeService();
    commands = service === 'none' ? [] : syncCommands(service);
  }

  for (const [index, command] of commands.entries()) {
    if (!(await run(command))) break;
    if (service === 'chrony' && index === 0) {
      await new Promise((resolve) => setTimeout(resolve, burstWaitMs));
    }
  }

  const current = await waitForClock(syncWaitMs);
  if (current === null || Math.abs(current) <= MAX_CLOCK_OFFSET_MS) {
    status('The clock is correct now.');
    return;
  }

  // The time service couldn't reach its servers (NTP blocked) or rejected the gap: set it from the server's time
  const setTime = await reporter.promptConfirmation(`The clock is still ${describeClockOffset(current)}: the time service may not reach its servers (NTP, port 123, can be blocked). Set the clock from Codify's server time instead? Codify runs \`sudo date -u -s @<time>\`, accurate to about a second.`);
  if (!setTime) {
    return;
  }

  const latest = await serverClockOffset();
  if (latest === null) {
    warn('Codify\'s server can\'t be reached anymore, so the clock wasn\'t set.');
    return;
  }

  const seconds = Math.round((Date.now() + latest) / 1000);
  if (await run(`date -u -s @${seconds}`)) {
    const after = await serverClockOffset();
    if (after === null || Math.abs(after) <= MAX_CLOCK_OFFSET_MS) {
      status('The clock is correct now.');
    } else {
      warn(`The clock is still ${describeClockOffset(after)}.`);
    }
  }
}

/** For tests */
export function resetClockCheck(options: { burstWaitMs?: number; syncWaitMs?: number } = {}): void {
  checked = false;
  burstWaitMs = options.burstWaitMs ?? 10_000;
  syncWaitMs = options.syncWaitMs ?? 30_000;
}
