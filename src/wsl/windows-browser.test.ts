import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { OPEN_IN_WINDOWS_SCRIPT, useWindowsBrowser } from './windows-browser.js';

describe.skipIf(process.platform === 'win32')('Opening links in the Windows browser from WSL', () => {
  const dirs: string[] = [];
  const tmp = () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'codify-browser-'));
    dirs.push(dir);
    return dir;
  };

  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { force: true, recursive: true })));

  it('points BROWSER at the script inside WSL only, and keeps the user\'s BROWSER', () => {
    const home = tmp();
    const env: NodeJS.ProcessEnv = { WSL_DISTRO_NAME: 'Ubuntu' };
    const script = useWindowsBrowser(env, home);
    expect(env.BROWSER).toBe(script);
    expect(readFileSync(script!, 'utf8')).toBe(OPEN_IN_WINDOWS_SCRIPT);
    expect(statSync(script!).mode & 0o111).not.toBe(0);

    expect(useWindowsBrowser({}, home)).toBeNull();
    const mine: NodeJS.ProcessEnv = { BROWSER: 'firefox', WSL_DISTRO_NAME: 'Ubuntu' };
    expect(useWindowsBrowser(mine, home)).toBeNull();
    expect(mine.BROWSER).toBe('firefox');
  });

  it('passes the link to rundll32 as one argument', () => {
    const dir = tmp();
    const fake = path.join(dir, 'rundll32.exe');
    writeFileSync(fake, '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o755 });
    const script = path.join(dir, 'open');
    writeFileSync(script, OPEN_IN_WINDOWS_SCRIPT, { mode: 0o755 });
    const out = execFileSync(script, ['https://github.com/login/device?a=1&b=2'], { env: { PATH: `${dir}:/usr/bin:/bin` } }).toString();
    expect(out).toBe('url.dll,FileProtocolHandler\nhttps://github.com/login/device?a=1&b=2\n');
  });
});
