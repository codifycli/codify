import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { InitializeOrchestrator } from '../../src/orchestrators/init.js';
import { Reporter } from '../../src/ui/reporters/reporter.js';

describe('init save location', () => {
  let dir: string;
  let cwd: string;

  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codify-init-')));
    cwd = process.cwd();
    process.chdir(dir);
  });

  afterEach(() => {
    process.chdir(cwd);
    fs.rmSync(dir, { force: true, recursive: true });
  });

  function reporterAnswering(...answers: string[]) {
    const promptInput = vi.fn(async () => answers.shift() ?? '');
    return { promptInput, reporter: { promptInput } as unknown as Reporter };
  }

  it('saves to codify.jsonc in the current directory when the answer is blank', async () => {
    const { reporter } = reporterAnswering('');
    expect(await InitializeOrchestrator.promptSaveLocation(reporter)).toBe(path.join(dir, 'codify.jsonc'));
  });

  it('saves to codify.jsonc inside a directory that is given', async () => {
    fs.mkdirSync(path.join(dir, 'configs'));
    const { reporter } = reporterAnswering('configs');
    expect(await InitializeOrchestrator.promptSaveLocation(reporter)).toBe(path.join(dir, 'configs', 'codify.jsonc'));
    expect(await InitializeOrchestrator.resolveSaveLocation(dir)).toBe(path.join(dir, 'codify.jsonc'));
  });

  it('asks again when the file already exists', async () => {
    fs.writeFileSync(path.join(dir, 'codify.jsonc'), '[]');
    const { promptInput, reporter } = reporterAnswering('codify.jsonc', 'other.jsonc');
    expect(await InitializeOrchestrator.promptSaveLocation(reporter)).toBe(path.join(dir, 'other.jsonc'));
    expect(promptInput).toHaveBeenCalledTimes(2);
    expect((promptInput.mock.calls[1] as unknown[])[1]).toContain('already exists. Type another file or folder');
  });

  it('defaults to the first free name when codify.jsonc is taken', async () => {
    fs.writeFileSync(path.join(dir, 'codify.jsonc'), '[]');
    fs.writeFileSync(path.join(dir, 'codify-2.jsonc'), '[]');
    const { promptInput, reporter } = reporterAnswering('');
    expect(await InitializeOrchestrator.promptSaveLocation(reporter)).toBe(path.join(dir, 'codify-3.jsonc'));
    expect(promptInput).toHaveBeenCalledTimes(1);
    expect((promptInput.mock.calls[0] as unknown[])[0]).toContain('codify-3.jsonc');
  });
});
