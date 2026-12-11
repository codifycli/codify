import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const spawnSafe = vi.fn();
let isLinux = true;
vi.mock('./spawn.js', () => ({ spawnSafe: (...args: unknown[]) => spawnSafe(...args) }));
vi.mock('./sudo.js', () => ({ SudoUtils: { isPasswordless: async () => true } }));
vi.mock('./os-utils.js', () => ({ OsUtils: { isLinux: () => isLinux, isMacOS: () => !isLinux } }));

const { checkClock, describeClockOffset, resetClockCheck, serverClockOffset } = await import('./clock-check.js');
const { PlainReporter } = await import('../ui/reporters/plain-reporter.js');

const HOUR = 3_600_000;

/** A fetch whose server clock is `offsetMs` ahead of this machine */
function serverAhead(offsetMs: number) {
  return vi.fn(async () => new Response(null, { headers: { date: new Date(Date.now() + offsetMs).toUTCString() } }));
}

function plainReporter(answer: boolean) {
  const reporter = Object.create(PlainReporter.prototype);
  reporter.promptConfirmation = vi.fn(async () => answer);
  return reporter;
}

describe('serverClockOffset', () => {
  it('measures how far this clock is behind the server (Date has 1 s precision)', async () => {
    const offset = await serverClockOffset('https://x', serverAhead(10 * HOUR) as unknown as typeof fetch);
    expect(Math.abs(offset! - 10 * HOUR)).toBeLessThan(2000);
  });

  it('is null when the server is unreachable or sends no date', async () => {
    expect(await serverClockOffset('https://x', vi.fn(async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch)).toBeNull();
    expect(await serverClockOffset('https://x', vi.fn(async () => new Response(null)) as unknown as typeof fetch)).toBeNull();
  });
});

describe('describeClockOffset', () => {
  it('describes the offset', () => {
    expect(describeClockOffset(10 * HOUR + 12 * 60_000)).toBe('10h 12m behind');
    expect(describeClockOffset(-7 * 60_000)).toBe('7m ahead');
    expect(describeClockOffset(26 * HOUR)).toBe('1d 2h behind');
  });
});

describe('checkClock', () => {
  let stderr: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    resetClockCheck({ burstWaitMs: 0, syncWaitMs: 0 });
    isLinux = true;
    spawnSafe.mockReset();
    stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('does nothing when the clock is within 5 minutes, or the server is unreachable', async () => {
    vi.stubGlobal('fetch', serverAhead(60_000));
    const reporter = plainReporter(true);
    await checkClock(reporter);
    expect(reporter.promptConfirmation).not.toHaveBeenCalled();

    resetClockCheck();
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline'); }));
    await checkClock(reporter);
    expect(reporter.promptConfirmation).not.toHaveBeenCalled();
    expect(stderr).not.toHaveBeenCalled();
  });

  it('only warns with auto-approve, on macOS or without a terminal to ask in', async () => {
    vi.stubGlobal('fetch', serverAhead(10 * HOUR));
    const reporter = plainReporter(true);
    await checkClock(reporter, { autoApprove: true });
    expect(reporter.promptConfirmation).not.toHaveBeenCalled();
    expect(String(stderr.mock.calls[0][0])).toContain('10h behind');
    expect(spawnSafe).not.toHaveBeenCalled();
  });

  it('changes nothing when the user declines', async () => {
    vi.stubGlobal('fetch', serverAhead(10 * HOUR));
    spawnSafe.mockResolvedValue({ status: 'error', data: '', exitCode: 3 });
    const reporter = plainReporter(false);
    await checkClock(reporter);
    expect(reporter.promptConfirmation).toHaveBeenCalledWith(expect.stringContaining('Sync the clock now?'));
    expect(rootCommands()).toEqual([]);
  });

  /** A machine whose clock is 10 hours behind until `fixedBy` runs as root, with the given time services running */
  function machine(active: string[], fixedBy: string) {
    let synced = false;
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, {
      headers: { date: new Date(Date.now() + (synced ? 0 : 10 * HOUR)).toUTCString() },
    })));
    spawnSafe.mockImplementation(async (command: string, options?: { requiresRoot?: boolean }) => {
      const unit = command.match(/^systemctl is-active --quiet (\S+)$/)?.[1];
      if (unit) {
        return { status: active.includes(unit) ? 'success' : 'error', data: '', exitCode: active.includes(unit) ? 0 : 3 };
      }

      expect(options?.requiresRoot).toBe(true);
      if (command === 'timedatectl set-ntp true') active.push('chrony');
      if (command.startsWith(fixedBy)) synced = true;
      return { status: 'success', data: '', exitCode: 0 };
    });
  }

  const rootCommands = () => spawnSafe.mock.calls.filter(([, options]) => options?.requiresRoot).map(([command]) => command);

  it('makes chrony jump the clock: turning time sync on is not enough, it already runs', async () => {
    machine(['chrony'], 'chronyc makestep');
    const reporter = plainReporter(true);
    await checkClock(reporter);

    expect(reporter.promptConfirmation).toHaveBeenCalledWith(expect.stringContaining('sudo chronyc burst 4/4 && sudo chronyc makestep'));
    expect(rootCommands()).toEqual(['chronyc burst 4/4', 'chronyc makestep']);
    expect(String(stderr.mock.calls.at(-1)?.[0])).toContain('The clock is correct now.');
  });

  it('restarts systemd-timesyncd, which jumps the clock on its first sync', async () => {
    machine(['systemd-timesyncd'], 'systemctl restart systemd-timesyncd');
    await checkClock(plainReporter(true));
    expect(rootCommands()).toEqual(['systemctl restart systemd-timesyncd']);
  });

  it('turns time sync on when nothing runs, then nudges the service that started', async () => {
    machine([], 'chronyc makestep');
    await checkClock(plainReporter(true));
    expect(rootCommands()).toEqual(['timedatectl set-ntp true', 'chronyc burst 4/4', 'chronyc makestep']);
  });

  it('offers to set the clock from the server time when the time service can\'t fix it', async () => {
    machine(['chrony'], 'date -u -s @');
    const reporter = plainReporter(true);
    await checkClock(reporter);

    expect(reporter.promptConfirmation).toHaveBeenCalledTimes(2);
    expect(reporter.promptConfirmation).toHaveBeenLastCalledWith(expect.stringContaining('Set the clock from Codify\'s server time instead?'));
    const setDate = rootCommands().at(-1)!;
    expect(setDate).toMatch(/^date -u -s @\d+$/);
    // The server's time: 10 hours ahead of this machine
    expect(Math.abs(Number(setDate.split('@')[1]) * 1000 - (Date.now() + 10 * HOUR))).toBeLessThan(5000);
  });

  it('runs once per process', async () => {
    vi.stubGlobal('fetch', serverAhead(10 * HOUR));
    spawnSafe.mockResolvedValue({ status: 'error', data: '', exitCode: 3 });
    const reporter = plainReporter(false);
    await checkClock(reporter);
    await checkClock(reporter);
    expect(reporter.promptConfirmation).toHaveBeenCalledTimes(1);
  });
});
