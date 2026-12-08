import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PluginError } from '../../src/common/errors.js';
import { createApplyResult } from '../../src/entities/apply-result.js';
import { buildDiagnoseMessage, diagnoseSummary } from '../../src/diagnose/diagnose-context.js';
import { DiagnoseOffer, limitHint } from '../../src/diagnose/diagnose-offer.js';
import { allowanceText, diagnoseQuestion } from '../../src/diagnose/diagnose-request.js';
import { DiagnoseSettings } from '../../src/diagnose/diagnose-settings.js';

function failure(type: string, message: string, logs: string[] = []): PluginError {
  const error = new PluginError('default', type, { errorType: 'unknown', message });
  error.logs = logs;
  return error;
}

describe('diagnose message', () => {
  it('names the failures, their errors and the last lines of output, without colors', () => {
    const message = buildDiagnoseMessage({
      operation: 'apply',
      platform: 'Darwin 24.0 (arm64)',
      errors: [failure('nvm', '\u001B[31mCommand failed\u001B[39m: nvm install 22', ['Running command: nvm install 22', 'curl: (6) Could not resolve host'])],
    });

    expect(message).toContain('My `codify apply` failed for 1 resource.');
    expect(message).toContain('Platform: Darwin 24.0 (arm64)');
    expect(message).toContain('## nvm (plugin default)');
    expect(message).toContain('Error (unknown):\n```\nCommand failed: nvm install 22\n```');
    expect(message).toContain('Last lines of output:\n```\nRunning command: nvm install 22\ncurl: (6) Could not resolve host\n```');
    expect(message).not.toContain('\u001B');
  });

  it("uses a fence the output can't close", () => {
    const message = buildDiagnoseMessage({ operation: 'destroy', platform: 'Linux', errors: [failure('action', 'failed', ['```', 'echo'])] });
    expect(message).toContain('````\n```\necho\n````');
  });

  it('describes the first five failures and names the others', () => {
    const errors = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((t) => failure(t, 'failed'));
    const message = buildDiagnoseMessage({ operation: 'apply', platform: 'Linux', errors });
    expect(message).toContain('failed for 7 resources');
    expect(message).toContain('## e (plugin default)');
    expect(message).not.toContain('## f');
    expect(message).toContain('Also failed: f, g');
  });

  it('summarizes the request for the transcript', () => {
    expect(diagnoseSummary([failure('nvm', 'x')], 'apply')).toBe('Diagnose the failed apply: nvm');
    expect(diagnoseSummary(['a', 'b', 'c', 'd', 'e'].map((t) => failure(t, 'x')), 'destroy'))
      .toBe('Diagnose the failed destroy: a, b, c and 2 more');
  });
});

describe('diagnose prompt text', () => {
  it('asks about one or several resources', () => {
    expect(diagnoseQuestion({ operation: 'apply', failed: ['nvm'] })).toBe('Diagnose nvm with AI?');
    expect(diagnoseQuestion({ operation: 'apply', failed: ['nvm', 'git'] })).toBe('Diagnose the 2 failed resources with AI?');
  });

  it('shows what is left of a limited allowance only', () => {
    expect(allowanceText({ used: 1, limit: 5, remaining: 4, period: 'lifetime' })).toBe('4 of 5 free diagnoses left');
    expect(allowanceText({ used: 4, limit: 5, remaining: 1, period: 'month' })).toBe('1 of 5 free diagnoses left this month');
    expect(allowanceText({ used: 3, limit: null, remaining: null, period: null })).toBeUndefined();
    expect(allowanceText()).toBeUndefined();
  });

  it('tells anonymous users to log in and free users to upgrade when none are left', () => {
    expect(limitHint({ used: 5, limit: 5, remaining: 0, period: 'lifetime' }, true)).toContain('codify login');
    expect(limitHint({ used: 5, limit: 5, remaining: 0, period: 'month' }, false)).toContain("this month's 5 free AI diagnoses");
  });
});

describe('DiagnoseOffer', () => {
  let home: string;
  const originalHome = process.env.HOME;
  const tty = { stdin: process.stdin.isTTY, stdout: process.stdout.isTTY, ci: process.env.CI };

  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), 'codify-diagnose-'));
    process.env.HOME = home;
    process.stdin.isTTY = true;
    process.stdout.isTTY = true;
    delete process.env.CI;
  });

  afterEach(async () => {
    process.env.HOME = originalHome;
    process.stdin.isTTY = tty.stdin;
    process.stdout.isTTY = tty.stdout;
    if (tty.ci !== undefined) process.env.CI = tty.ci;
    await fs.rm(home, { force: true, recursive: true });
  });

  const failedResult = () => createApplyResult([], [failure('nvm', 'failed')], new Set());

  it('remembers "don\'t ask again" and stops asking', async () => {
    const promptDiagnose = vi.fn().mockResolvedValue('never');
    const reporter = { promptDiagnose, release: vi.fn(), hide: vi.fn() } as any;

    expect(await DiagnoseOffer.run({ operation: 'apply', reporter, result: failedResult() })).toBe(false);
    expect(await DiagnoseSettings.isDisabled()).toBe(true);
    expect(await DiagnoseOffer.run({ operation: 'apply', reporter, result: failedResult() })).toBe(false);
    expect(promptDiagnose).toHaveBeenCalledTimes(1);
    expect(promptDiagnose.mock.calls[0][0]).toMatchObject({ failed: ['nvm'], operation: 'apply' });
    expect(reporter.release).not.toHaveBeenCalled();
  });

  it("doesn't ask without failures, a terminal, or a reporter that can ask", async () => {
    const promptDiagnose = vi.fn().mockResolvedValue('no');
    const reporter = { promptDiagnose, release: vi.fn() } as any;

    expect(await DiagnoseOffer.run({ operation: 'apply', reporter, result: createApplyResult([], [], new Set()) })).toBe(false);
    expect(await DiagnoseOffer.run({ operation: 'apply', reporter: {} as any, result: failedResult() })).toBe(false);
    process.stdout.isTTY = false;
    expect(await DiagnoseOffer.run({ operation: 'apply', reporter, result: failedResult() })).toBe(false);
    expect(promptDiagnose).not.toHaveBeenCalled();
  });
});
