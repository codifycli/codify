import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { codifyCommand } from '../connect/codify-command.js';
import { ConnectOrchestrator } from '../orchestrators/connect.js';
import { clockFix } from './clock-check.js';
import { parseNetstatListeners } from './kill-port.js';
import { OsUtils, powerShellProfiles, Shell, windowsVersion } from './os-utils.js';
import { killProcessTree } from './register-kill-listeners.js';
import { encodePowerShell } from './shell.js';
import { windowsKeepAwakeScript } from './sleep-inhibitor.js';
import { spawnSafe, stopPtyCommand } from './spawn.js';
import { powerShellHelperRunner } from './elevated-commands.js';
import { listenForHelper, runElevationHelper } from './elevation-protocol.js';

describe('windowsVersion', () => {
  it('tells Windows 10 and 11 apart by the build number', () => {
    expect(windowsVersion('10.0.19045')).toEqual({ build: 19_045, name: 'Windows 10', release: '10.0.19045' });
    expect(windowsVersion('10.0.22631')).toEqual({ build: 22_631, name: 'Windows 11', release: '10.0.22631' });
  });
});

describe('powerShellProfiles', () => {
  it('uses the Documents folder OneDrive moved when it has the profiles', () => {
    const home = mkdtempSync(path.join(os.tmpdir(), 'codify-profiles-'));
    try {
      const oneDrive = path.join(home, 'OneDrive');
      mkdirSync(path.join(oneDrive, 'Documents', 'WindowsPowerShell'), { recursive: true });
      const profiles = powerShellProfiles(home, { OneDrive: oneDrive });
      expect(profiles).toEqual([
        path.join(oneDrive, 'Documents', 'WindowsPowerShell', 'Microsoft.PowerShell_profile.ps1'),
        path.join(oneDrive, 'Documents', 'PowerShell', 'Microsoft.PowerShell_profile.ps1'),
      ]);
      // Without OneDrive: Documents in the home folder
      expect(powerShellProfiles(home, {})[0]).toBe(path.join(home, 'Documents', 'WindowsPowerShell', 'Microsoft.PowerShell_profile.ps1'));
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });
});

describe('parseNetstatListeners', () => {
  it('finds the pids listening on the port', () => {
    const output = [
      '  Proto  Local Address          Foreign Address        State           PID',
      '  TCP    0.0.0.0:51040          0.0.0.0:0              LISTENING       4242',
      '  TCP    [::]:51040             [::]:0                 LISTENING       4242',
      '  TCP    127.0.0.1:510400       0.0.0.0:0              LISTENING       1',
      '  TCP    127.0.0.1:51040        127.0.0.1:60000        ESTABLISHED     5555',
      '  TCP    0.0.0.0:3000           0.0.0.0:0              LISTENING       7777',
    ].join('\r\n');
    expect(parseNetstatListeners(output, 51_040)).toEqual([4242]);
  });
});

describe('clockFix', () => {
  it('points Windows users to the time settings and w32tm', () => {
    expect(clockFix('win32')).toContain('w32tm /resync');
    expect(clockFix('darwin')).toContain('System Settings');
    expect(clockFix('linux')).toContain('timedatectl');
  });
});

describe('codifyCommand', () => {
  it('starts node directly on Windows and through the shell elsewhere', () => {
    ConnectOrchestrator.nodeBinary = 'C:\\Program Files\\nodejs\\node.exe';
    ConnectOrchestrator.rootCommand = 'C:\\Users\\Me\\codify';
    expect(codifyCommand(['apply', '-p', 'C:\\Temp\\a b\\codify.jsonc'], 'win32')).toEqual([
      'C:\\Program Files\\nodejs\\node.exe', ['C:\\Users\\Me\\codify', 'apply', '-p', 'C:\\Temp\\a b\\codify.jsonc'],
    ]);

    ConnectOrchestrator.nodeBinary = '/usr/bin/node';
    ConnectOrchestrator.rootCommand = '/usr/local/lib/codify';
    const [, args] = codifyCommand(['plan', '-p', '/tmp/x/codify.jsonc'], 'linux');
    expect(args).toEqual(['-c', '/usr/bin/node /usr/local/lib/codify plan -p /tmp/x/codify.jsonc']);
  });
});

describe('PowerShell helpers', () => {
  it('encodes commands as base64 UTF-16LE for -EncodedCommand', () => {
    expect(Buffer.from(encodePowerShell("Write-Output 'é'"), 'base64').toString('utf16le')).toBe("Write-Output 'é'");
  });

  it('keeps the machine awake until the CLI exits', () => {
    const script = windowsKeepAwakeScript(1234);
    expect(script).toContain('SetThreadExecutionState([uint32]2147483649)');
    expect(script).toContain('Wait-Process -Id 1234');
  });
});

describe('stopPtyCommand', () => {
  it('ends the command without signals on Windows', () => {
    vi.useFakeTimers();
    try {
      const pty = { kill: vi.fn(), write: vi.fn() };
      stopPtyCommand(pty, () => false, 'win32');
      expect(pty.write).toHaveBeenCalledWith('\u0003');
      vi.advanceTimersByTime(6000);
      expect(pty.kill).toHaveBeenCalledTimes(1);
      expect(pty.kill).toHaveBeenCalledWith();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('killProcessTree', () => {
  it('sends the signal outside Windows', () => {
    const child = { kill: vi.fn(), pid: 99_999_999 };
    killProcessTree(child, 9, 'linux');
    expect(child.kill).toHaveBeenCalledWith(9);
  });
});

describe.runIf(process.platform === 'win32')('on Windows', () => {
  it('uses PowerShell, whatever SHELL says', () => {
    expect(OsUtils.getShell()).toBe(Shell.POWERSHELL);
    expect(OsUtils.getShellRcFiles()[0]).toMatch(/WindowsPowerShell\\Microsoft\.PowerShell_profile\.ps1$/);
  });

  it('runs commands in Windows PowerShell', async () => {
    const result = await spawnSafe('Write-Output "$($PSVersionTable.PSVersion.Major) $([Environment]::Is64BitProcess)"');
    expect(result.status).toBe('success');
    expect(result.data).toContain('5 True');
  });

  it('passes the exit code through', async () => {
    const result = await spawnSafe('exit 3');
    expect(result.exitCode).toBe(3);
  });

  it('runs the elevated helper\'s commands in PowerShell over a named pipe', async () => {
    const pipePath = `\\\\.\\pipe\\codify-test-${process.pid}`;
    const listener = listenForHelper(pipePath, 'secret', 10_000);
    const helper = runElevationHelper(pipePath, 'secret', powerShellHelperRunner);
    const connection = await listener.connection;

    const output: string[] = [];
    const run = connection.run('Write-Output "elevated $($PSVersionTable.PSVersion.Major)"; exit 4', {}, (data) => output.push(data));
    await expect(run.result).resolves.toMatchObject({ exitCode: 4 });
    expect(output.join('')).toContain('elevated 5');

    connection.close();
    await helper;
  });
});
