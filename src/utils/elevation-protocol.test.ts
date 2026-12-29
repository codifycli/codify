import { spawn } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { type HelperCommandRunner, listenForHelper, runElevationHelper } from './elevation-protocol.js';
import { helperStartScript, quoteWindowsArgument } from './windows-elevation.js';

/** Runs commands with sh instead of PowerShell: the protocol is the same on every OS */
const shRunner: HelperCommandRunner = (message, onOutput) => {
  const child = spawn('sh', ['-c', message.command], { cwd: message.cwd, env: { ...process.env, ...message.env } });
  child.stdout.on('data', (data: Buffer) => onOutput(data.toString()));
  child.stderr.on('data', (data: Buffer) => onOutput(data.toString()));
  return {
    done: new Promise((resolve) => child.on('close', (code) => resolve(code ?? 1))),
    input: (data) => child.stdin.write(data),
    stop: () => child.kill('SIGKILL'),
  };
};

describe.runIf(process.platform !== 'win32')('Elevated helper protocol', () => {
  let dir: string;
  const pipe = () => path.join(dir, 'pipe.sock');

  afterEach(() => rmSync(dir, { force: true, recursive: true }));

  function setUp() {
    dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'codify-elevation-')));
  }

  it('runs commands, streams their output and returns the exit code', async () => {
    setUp();
    const listener = listenForHelper(pipe(), 'secret', 5000);
    const helper = runElevationHelper(pipe(), 'secret', shRunner);
    const connection = await listener.connection;

    const output: string[] = [];
    const run = connection.run('echo "$GREETING from $(pwd)"; exit 3', { cwd: dir, env: { GREETING: 'hello' } }, (data) => output.push(data));
    await expect(run.result).resolves.toEqual({ exitCode: 3, output: `hello from ${dir}\n` });
    expect(output.join('')).toBe(`hello from ${dir}\n`);

    connection.close();
    await helper;
  });

  it('passes keystrokes and stops commands', async () => {
    setUp();
    const listener = listenForHelper(pipe(), 'secret', 5000);
    const helper = runElevationHelper(pipe(), 'secret', shRunner);
    const connection = await listener.connection;

    const read = connection.run('read line; echo "got $line"', {}, () => {});
    read.input('yes\n');
    await expect(read.result).resolves.toMatchObject({ exitCode: 0, output: 'got yes\n' });

    // exec: dash would run it as a child, which keeps the output open after the shell is killed
    const long = connection.run('exec sleep 30', {}, () => {});
    long.stop();
    await expect(long.result).resolves.toMatchObject({ exitCode: 1 });

    connection.close();
    await helper;
  });

  it('accepts only the helper with the secret, and only once', async () => {
    setUp();
    const listener = listenForHelper(pipe(), 'secret', 5000);

    // A process that doesn't know the secret is disconnected
    const intruder = net.connect(pipe());
    intruder.write(JSON.stringify({ secret: 'guess', type: 'hello' }) + '\n');
    await new Promise((resolve) => intruder.on('close', resolve));

    const helper = runElevationHelper(pipe(), 'secret', shRunner);
    const connection = await listener.connection;

    // The server stopped listening once the helper connected
    const late = net.connect(pipe());
    await new Promise((resolve) => late.on('error', resolve).on('close', resolve));

    connection.close();
    await helper;
  });

  it('stops waiting when the helper never connects (UAC declined)', async () => {
    setUp();
    const listener = listenForHelper(pipe(), 'secret', 50);
    await expect(listener.connection).rejects.toThrow(/weren't granted/);
  });

  it('fails the commands still running when the helper goes away', async () => {
    setUp();
    const listener = listenForHelper(pipe(), 'secret', 5000);
    let stopHelper!: () => void;
    void runElevationHelper(pipe(), 'secret', (message, onOutput) => {
      const command = shRunner(message, onOutput);
      stopHelper = () => command.stop();
      return command;
    });
    const connection = await listener.connection;
    const run = connection.run('sleep 30', {}, () => {});
    await new Promise((resolve) => setTimeout(resolve, 50));
    connection.close();
    stopHelper();
    await expect(run.result).rejects.toThrow(/stopped/);
  });
});

describe('Starting the elevated helper', () => {
  it('quotes arguments the way Windows programs parse them', () => {
    expect(quoteWindowsArgument('plain')).toBe('plain');
    expect(quoteWindowsArgument(String.raw`C:\Program Files\codify\run.js`)).toBe(String.raw`"C:\Program Files\codify\run.js"`);
    expect(quoteWindowsArgument('say "hi"')).toBe(String.raw`"say \"hi\""`);
    expect(quoteWindowsArgument(String.raw`C:\dir with space\\`)).toBe(String.raw`"C:\dir with space\\\\"`);
    expect(quoteWindowsArgument('')).toBe('""');
  });

  it('starts the same node and entry script with Start-Process -Verb RunAs', () => {
    const script = helperStartScript(String.raw`\\.\pipe\codify-abc`, 'f00', String.raw`C:\Users\O'Neil\codify\node.exe`, [String.raw`C:\Users\O'Neil\codify\run.js`]);
    expect(script).toBe(
      String.raw`Start-Process -FilePath 'C:\Users\O''Neil\codify\node.exe' -ArgumentList 'C:\Users\O''Neil\codify\run.js elevated-helper --pipe \\.\pipe\codify-abc --secret f00' -Verb RunAs -WindowStyle Hidden -ErrorAction Stop`,
    );
  });
});
