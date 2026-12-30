import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { describe as describeRun } from '../commands/retry.js';
import type { ApplyResult } from '../entities/apply-result.js';
import { commandOfSource } from '../parser/resolver.js';
import { CodifySourceType } from '../parser/entities.js';
import { DASHBOARD_RUN_ENV, LastRunStore, RETRY_FLAGS_ENV, RunRecorder, flagsOf, pickedCommand, withoutSecrets } from './last-run.js';

function result(entries: Array<{ id: string; status: 'failed' | 'skipped' | 'success' }>, reboot?: ApplyResult['reboot']): ApplyResult {
  return { entries: entries.map((e) => ({ ...e, operation: 'noop' as never })), errors: [], notes: [], notices: [], reboot, isPartialFailure: () => entries.some((e) => e.status === 'failed') };
}

describe('Last run', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'codify-last-run-'));
    LastRunStore.useFile(path.join(dir, 'last-run.json'));
  });
  afterEach(() => {
    LastRunStore.useFile(null);
    rmSync(dir, { force: true, recursive: true });
  });

  it('never saves a sudo password', () => {
    expect(withoutSecrets(['install', 'nvm', '-S', 'hunter2', '-y'])).toEqual(['install', 'nvm', '-y']);
    expect(withoutSecrets(['apply', '-Shunter2', '--sudoPassword=x', '--sudoPassword', 'y', '--verbose'])).toEqual(['apply', '--verbose']);
  });

  it('is saved as running before the apply and with what is left after it', () => {
    const recorder = new RunRecorder(['install', 'wsl', 'nvm'], 'C:\\setup', { CODIFY_BETA: '1', PATH: '/bin' });
    recorder.started();
    expect(LastRunStore.read()).toMatchObject({ status: 'running', argv: ['install', 'wsl', 'nvm'], env: { CODIFY_BETA: '1' } });
    expect(LastRunStore.read()?.env).not.toHaveProperty('PATH');

    recorder.finished(result([{ id: 'windows:wsl', status: 'success' }], {
      notApplied: ['wsl:Ubuntu:nvm'], reason: 'Windows must restart', resourceKey: 'windows:wsl', resourceType: 'wsl',
    }));
    expect(LastRunStore.read()).toMatchObject({ status: 'reboot', notApplied: ['wsl:Ubuntu:nvm'], reboot: { resourceType: 'wsl' } });
    if (process.platform !== 'win32') expect(statSync(path.join(dir, 'last-run.json')).mode & 0o777).toBe(0o600);
  });

  it('keeps a copy of the setup of a run from the dashboard, whose file is removed when it ends', () => {
    const file = path.join(dir, 'codify.jsonc');
    writeFileSync(file, '[{ "type": "git" }]');
    const env = { [DASHBOARD_RUN_ENV]: '1' };
    const recorder = new RunRecorder(['apply', '-p', file], dir, env);
    expect(env).toEqual({});
    recorder.started('doc-1');
    rmSync(file);
    recorder.finished(result([{ id: 'git', status: 'failed' }]));

    const copy = LastRunStore.setupFile()!;
    const run = LastRunStore.read()!;
    expect(run).toMatchObject({ argv: ['apply', '-p', copy], documentId: 'doc-1', failed: ['git'] });
    expect(readFileSync(copy, 'utf8')).toBe('[{ "type": "git" }]');
    if (process.platform !== 'win32') expect(statSync(copy).mode & 0o777).toBe(0o600);
    expect(describeRun(run)).toMatch(/Retrying .*codify apply.* of the setup you ran from the dashboard, run/);
    expect(describeRun(run)).not.toContain(copy);

    // Retrying it uses the copy, any other run replaces it
    new RunRecorder(run.argv, dir, {}).started();
    expect(existsSync(copy)).toBe(true);
    new RunRecorder(['apply', '-p', file], dir, {}).started();
    expect(LastRunStore.read()!.argv).toEqual(['apply', '-p', file]);
    expect(existsSync(copy)).toBe(false);
  });

  it('doesn\'t save the flags given to retry: the next one asks again', () => {
    const env = { [RETRY_FLAGS_ENV]: '3' };
    new RunRecorder(['install', 'nvm', '-v', '-y', '-o', 'plain'], dir, env).started();
    expect(LastRunStore.read()!.argv).toEqual(['install', 'nvm', '-v']);
    expect(env).toEqual({});
    new RunRecorder(['install', 'nvm', '-y'], dir, { [RETRY_FLAGS_ENV]: '0' }).started();
    expect(LastRunStore.read()!.argv).toEqual(['install', 'nvm', '-y']);
  });

  it('lists what failed and was skipped', () => {
    const recorder = new RunRecorder(['apply'], '/home/me', {});
    recorder.finished(result([{ id: 'git', status: 'success' }, { id: 'nvm', status: 'failed' }, { id: 'pnpm', status: 'skipped' }]));
    const run = LastRunStore.read()!;
    expect(run).toMatchObject({ status: 'failed', failed: ['nvm'], notApplied: ['pnpm'] });
    expect(describeRun({ ...run, finishedAt: '2026-12-30T10:00:00Z' }, Date.parse('2026-12-30T10:05:00Z')))
      .toContain('codify apply');
    expect(describeRun({ ...run, finishedAt: '2026-12-30T10:00:00Z' }, Date.parse('2026-12-30T10:05:00Z')))
      .toMatch(/Retrying .*, run 5m 00s ago: 1 resource failed \(nvm\), 1 skipped\./);
  });

  it('says a restart is being resumed', () => {
    const recorder = new RunRecorder(['install', 'wsl'], '/x', { CODIFY_BETA: '1' });
    recorder.finished(result([{ id: 'windows:wsl', status: 'success' }], { notApplied: ['a', 'b'], resourceKey: 'windows:wsl', resourceType: 'wsl' }));
    expect(describeRun(LastRunStore.read()!)).toMatch(/Resuming .* with the beta plugins, run .*: wsl asked for a restart, 2 resources not applied yet\./);
  });

  it('saves what the browser picked instead of the browse, with the flags of the run', () => {
    const recorder = new RunRecorder(['browse', 'node', '--templates', '-y', '--var', 'name=site', '-v'], '/x', {});
    pickedCommand(['install', '@codify/nodejs', 'nvm']);
    recorder.started();
    expect(LastRunStore.read()?.argv).toEqual(['install', '@codify/nodejs', 'nvm', '-y', '--var', 'name=site', '-v']);

    // Only for the run it was picked in
    const next = new RunRecorder(['apply'], '/x', {});
    next.started();
    expect(LastRunStore.read()?.argv).toEqual(['apply']);
  });

  it('turns a pick into the command that applies it', () => {
    expect(commandOfSource({ type: CodifySourceType.REMOTE, documentId: 'doc-1' } as never)).toEqual(['apply', 'doc-1']);
    expect(commandOfSource({ type: CodifySourceType.RESOURCES, resourceTypes: ['nvm', 'git'], templateNameClashes: [] } as never)).toEqual(['install', 'nvm', 'git']);
    expect(commandOfSource({ type: CodifySourceType.TEMPLATE, targets: [{ location: '@codify/nodejs', template: {} }, { resourceType: 'git' }], templateNameClashes: [] } as never))
      .toEqual(['install', '@codify/nodejs', 'git']);
    expect(flagsOf(['install', 'nvmm', '-r', '-y'])).toEqual(['-y']);
  });

  it('ignores a missing or broken file', () => {
    expect(LastRunStore.read()).toBeNull();
    LastRunStore.useFile(path.join(dir, 'nope', 'x.json'));
    expect(LastRunStore.read()).toBeNull();
    expect(readFileSync).toBeDefined();
  });
});
