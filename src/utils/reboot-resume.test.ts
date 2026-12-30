import { describe, expect, it } from 'vitest';

import { rebootMessage, resumeCommandLine } from './reboot-resume.js';

function decode(commandLine: string): string {
  return Buffer.from(commandLine.split(' ').at(-1)!, 'base64').toString('utf16le');
}

describe('Resuming after a restart', () => {
  it('opens a terminal in the same directory with the same command', () => {
    const commandLine = resumeCommandLine(['apply', '--path', "C:\\Users\\O'Neil\\setup"], "C:\\Users\\O'Neil", ['C:\\codify\\bin\\codify.exe'], {});
    expect(commandLine.startsWith('powershell.exe -NoExit -EncodedCommand ')).toBe(true);
    expect(decode(commandLine)).toBe("Set-Location -LiteralPath 'C:\\Users\\O''Neil'; & 'C:\\codify\\bin\\codify.exe' 'apply' '--path' 'C:\\Users\\O''Neil\\setup'");
  });

  it('keeps the variables that choose the plugins (CODIFY_BETA)', () => {
    const commandLine = resumeCommandLine(['apply'], 'C:\\setup', ['codify.exe'], { CODIFY_BETA: '1', PATH: 'C:\\Windows' });
    expect(decode(commandLine)).toBe("$env:CODIFY_BETA = '1'; Set-Location -LiteralPath 'C:\\setup'; & 'codify.exe' 'apply'");
  });

  it('tells the user what is left', () => {
    expect(rebootMessage({ notApplied: ['wsl:Ubuntu:nvm', 'wsl:Ubuntu:git'], reason: 'Windows must restart to finish installing WSL', resourceType: 'wsl' }))
      .toBe('wsl needs a restart. Windows must restart to finish installing WSL. 2 resources were not applied yet: restart, then run the same command again to apply them.');
    expect(rebootMessage({ notApplied: [] })).toBe('A resource needs a restart. Restart, then run the same command again to finish.');
  });
});
