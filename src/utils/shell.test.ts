import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ShellValidationError } from '../common/errors.js';
import { shellFromPath } from './os-utils.js';
import { Shell, ShellUtils } from './shell.js';

describe('ShellUtils.validateShell', () => {
  it('passes on a clean shell', async () => {
    await expect(ShellUtils.validateShell()).resolves.toBeUndefined();
  });

  // The fake shells are sh scripts; Windows runs PowerShell without a profile, so it never prints on startup
  describe.skipIf(process.platform === 'win32')('dirty output', () => {
    let originalShell: string | undefined;
    let tmpScript: string;

    beforeEach(async () => {
      originalShell = process.env.SHELL;

      // Write a wrapper script that prints unexpected output before delegating
      const realShell = originalShell ?? '/bin/sh';
      tmpScript = path.join(os.tmpdir(), `codify-test-shell-${Date.now()}.sh`);
      await fs.writeFile(
        tmpScript,
        `#!/bin/sh\necho "unexpected banner output"\nexec ${realShell} "$@"\n`,
        { mode: 0o755 },
      );

      process.env.SHELL = tmpScript;
    });

    afterEach(async () => {
      process.env.SHELL = originalShell;
      await fs.unlink(tmpScript).catch(() => {});
    });

    it('throws ShellValidationError with timedOut=false when shell emits unexpected output', async () => {
      await expect(ShellUtils.validateShell()).rejects.toMatchObject({
        name: 'ShellValidationError',
        timedOut: false,
      });
    });

    it('includes the unexpected output in the error', async () => {
      try {
        await ShellUtils.validateShell();
        expect.fail('should have thrown');
      } catch (err) {
        expect(err).toBeInstanceOf(ShellValidationError);
        const shellErr = err as ShellValidationError;
        expect(shellErr.capturedOutput).toContain('unexpected banner output');
      }
    });
  });
});

describe('ShellUtils.validateShell with an oh-my-zsh style update prompt', () => {
  let originalShell: string | undefined;
  let tmpScript: string;

  beforeEach(async () => {
    originalShell = process.env.SHELL;

    // Mimics oh-my-zsh's update check: waits for a key unless DISABLE_AUTO_UPDATE=true
    const realShell = originalShell ?? '/bin/sh';
    tmpScript = path.join(os.tmpdir(), `codify-test-omz-shell-${Date.now()}.sh`);
    await fs.writeFile(
      tmpScript,
      `#!/bin/sh\nif [ "$DISABLE_AUTO_UPDATE" != "true" ]; then printf "[oh-my-zsh] Would you like to update? [Y/n] "; read option; fi\nexec ${realShell} "$@"\n`,
      { mode: 0o755 },
    );

    process.env.SHELL = tmpScript;
  });

  afterEach(async () => {
    process.env.SHELL = originalShell;
    await fs.unlink(tmpScript).catch(() => {});
  });

  it('turns off the update check so the shell does not wait for input', async () => {
    await expect(ShellUtils.validateShell()).resolves.toBeUndefined();
  });
});

describe('ShellValidationError', () => {
  it('suggests turning off the oh-my-zsh update check when its prompt was captured', () => {
    const error = new ShellValidationError(true, '[oh-my-zsh] Would you like to update? [Y/n]', ['~/.zshrc']);
    expect(error.formattedMessage()).toContain('zstyle \':omz:update\' mode disabled');
  });

  it('does not mention oh-my-zsh for other output', () => {
    const error = new ShellValidationError(true, 'Enter passphrase:', ['~/.zshrc']);
    expect(error.formattedMessage()).not.toContain('oh-my-zsh');
  });
});

// $SHELL and Unix rc files: on Windows the shell is always PowerShell (windows.test.ts)
describe.skipIf(process.platform === 'win32')('shell detection', () => {
  let originalShell: string | undefined;

  beforeEach(() => {
    originalShell = process.env.SHELL;
  });

  afterEach(() => {
    process.env.SHELL = originalShell;
  });

  it.each([
    ['/bin/bash', Shell.BASH],
    ['/bin/zsh', Shell.ZSH],
    ['-zsh', Shell.ZSH],
    ['/bin/sh', Shell.SH],
    ['/usr/bin/dash', Shell.SH],
    ['/bin/ksh', Shell.KSH],
    ['/bin/csh', Shell.CSH],
    ['/bin/tcsh', Shell.CSH],
    ['/opt/homebrew/bin/fish', Shell.FISH],
    ['/usr/bin/nu', undefined],
    ['', undefined],
  ])('detects %s', (shellPath, expected) => {
    expect(shellFromPath(shellPath)).toBe(expected);
    process.env.SHELL = shellPath;
    expect(ShellUtils.getShell()).toBe(expected);
  });

  it.each([
    ['/opt/homebrew/bin/fish', '.config/fish/config.fish'],
    ['/bin/tcsh', '.cshrc'],
    ['/bin/ksh', '.profile'],
    ['/bin/sh', '.profile'],
    ['/bin/zsh', '.zshrc'],
  ])('uses the rc files of %s', (shellPath, primaryRc) => {
    process.env.SHELL = shellPath;
    expect(ShellUtils.getPrimaryShellRc()).toBe(path.join(os.homedir(), primaryRc));
  });

  it('uses .kshrc for ksh', () => {
    process.env.SHELL = '/bin/ksh';
    expect(ShellUtils.getShellRcFiles()).toContain(path.join(os.homedir(), '.kshrc'));
  });
});
