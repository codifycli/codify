import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  combineHistory,
  MAX_STORED_PROMPTS,
  PromptHistoryFile,
  promptHistoryPath,
  TRIM_AFTER_LINES,
} from '../../src/prompt/prompt-history-file.js';

describe('PromptHistoryFile', () => {
  let home: string;
  let file: string;
  const originalHome = process.env.HOME;
  const originalUserProfile = process.env.USERPROFILE;

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'codify-history-'));
    process.env.HOME = home;
    process.env.USERPROFILE = home; // os.homedir() on Windows
    file = promptHistoryPath();
  });

  afterEach(() => {
    process.env.HOME = originalHome;
    if (originalUserProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = originalUserProfile;
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('lives in ~/.codify/prompt-history', () => {
    expect(file).toBe(path.join(home, '.codify', 'prompt-history'));
  });

  it('reads a missing file as an empty history', () => {
    expect(PromptHistoryFile.read()).toEqual([]);
  });

  it('reads an unreadable file as an empty history', () => {
    fs.mkdirSync(file, { recursive: true }); // a directory where the file should be
    expect(PromptHistoryFile.read()).toEqual([]);
    expect(() => PromptHistoryFile.append('install node')).not.toThrow();
  });

  it('creates the folder and the file (mode 0600) and appends JSON lines, oldest first', () => {
    PromptHistoryFile.append('install node', file, new Date('2026-01-02T03:04:05.000Z'));
    PromptHistoryFile.append('add git');

    expect(PromptHistoryFile.read()).toEqual(['install node', 'add git']);
    if (process.platform !== 'win32') expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(JSON.parse(fs.readFileSync(file, 'utf8').split('\n')[0])).toEqual({ text: 'install node', at: '2026-01-02T03:04:05.000Z' });
  });

  it('skips blank prompts and collapses a prompt equal to the newest stored one', () => {
    PromptHistoryFile.append('install node');
    PromptHistoryFile.append('install node  ');
    PromptHistoryFile.append('   ');
    PromptHistoryFile.append('add git');
    PromptHistoryFile.append('install node');

    expect(PromptHistoryFile.read()).toEqual(['install node', 'add git', 'install node']);
  });

  it('round trips multi-line prompts', () => {
    const prompt = 'install these:\n  - node\n  - "git" \\ lfs';
    PromptHistoryFile.append(prompt);
    expect(PromptHistoryFile.read()).toEqual([prompt]);
  });

  it('skips corrupt lines', () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{"text":"first","at":"x"}\nnot json\n{"text":\n{"other":1}\n42\n{"text":"second"}\n');

    expect(PromptHistoryFile.read()).toEqual(['first', 'second']);
    PromptHistoryFile.append('second');
    expect(PromptHistoryFile.read()).toEqual(['first', 'second']);
  });

  it('keeps the newest prompts once the file grows past the limit', () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const lines = Array.from({ length: TRIM_AFTER_LINES }, (_, i) => JSON.stringify({ text: `prompt ${i}`, at: 'x' }));
    fs.writeFileSync(file, `${lines.join('\n')}\n`, { mode: 0o600 });

    PromptHistoryFile.append('newest');

    const history = PromptHistoryFile.read();
    expect(history).toHaveLength(MAX_STORED_PROMPTS);
    expect(history.at(-1)).toBe('newest');
    expect(history[0]).toBe(`prompt ${TRIM_AFTER_LINES - MAX_STORED_PROMPTS + 1}`);
    if (process.platform !== 'win32') expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(fs.readdirSync(path.dirname(file))).toEqual(['prompt-history']);
  });
});

describe('combineHistory', () => {
  it('puts the stored prompts before the current thread', () => {
    expect(combineHistory(['a', 'b'], ['c', 'd'])).toEqual(['a', 'b', 'c', 'd']);
  });

  it('collapses consecutive repeats, also where the two lists meet', () => {
    expect(combineHistory(['a', 'b', 'b'], ['b', 'c', 'c', 'a'])).toEqual(['a', 'b', 'c', 'a']);
  });

  it('works with either side empty', () => {
    expect(combineHistory([], ['a'])).toEqual(['a']);
    expect(combineHistory(['a'], [])).toEqual(['a']);
    expect(combineHistory([], [])).toEqual([]);
  });
});
