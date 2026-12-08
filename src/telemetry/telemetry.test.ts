import * as fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApplyResult } from '../entities/apply-result.js';
import { Plan } from '../entities/plan.js';
import { CodifySourceType } from '../parser/entities.js';
import { PluginManager } from '../plugins/plugin-manager.js';
import { RunStats, errorClassOf, flagNamesFromArgv } from './run-stats.js';
import { TELEMETRY_NOTICE, Telemetry, telemetry } from './telemetry.js';

const env = (overrides: Partial<{ debug: boolean; disabledByEnv: boolean; disabledBySetting: boolean }> = {}) => () => ({ debug: false, disabledByEnv: false, disabledBySetting: false, ...overrides });

describe('Telemetry', () => {
  let dir: string;
  let statePath: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codify-telemetry-'));
    statePath = path.join(dir, 'telemetry.json');
  });

  afterEach(() => {
    fs.rmSync(dir, { force: true, recursive: true });
    vi.restoreAllMocks();
  });

  it('keeps a random install id between runs', () => {
    const id = new Telemetry(statePath, undefined, env()).installId;
    expect(id).toMatch(/^[\da-f-]{36}$/);
    expect(new Telemetry(statePath, undefined, env()).installId).toBe(id);
  });

  it('shows the notice once, on stderr', () => {
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    new Telemetry(statePath, undefined, env()).start('apply', { outputMode: 'default' });
    new Telemetry(statePath, undefined, env()).start('apply', { outputMode: 'default' });

    expect(write).toHaveBeenCalledTimes(1);
    expect(write.mock.calls[0][0]).toContain(TELEMETRY_NOTICE);
  });

  it('shows no notice and sends nothing when turned off', async () => {
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const fetchImpl = vi.fn();

    const byEnv = new Telemetry(statePath, fetchImpl as never, env({ disabledByEnv: true }));
    byEnv.start('apply', { outputMode: 'default' });
    byEnv.track('command_completed', { outcome: 'success' });
    await byEnv.flush();

    const byUser = new Telemetry(statePath, fetchImpl as never, env({ disabledBySetting: true }));
    byUser.start('apply', { outputMode: 'default' });
    byUser.track('command_completed', { outcome: 'success' });
    await byUser.flush();

    expect(write).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('sends the install id and events, without a user id', async () => {
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const fetchImpl = vi.fn(async () => new Response(null, { status: 202 }));
    const t = new Telemetry(statePath, fetchImpl as never, env());
    t.start('apply', { outputMode: 'json' });
    t.track('command_completed', { outcome: 'success' });
    await t.flush();

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/v1\/telemetry\/events$/);
    const body = JSON.parse(init.body as string);
    expect(body.install_id).toBe(t.installId);
    expect(body.events).toHaveLength(1);
    expect(body.events[0]).toMatchObject({
      event: 'command_completed',
      properties: { command: 'apply', logged_in: false, os: process.platform, outcome: 'success', output_mode: 'json' },
    });
    expect(JSON.stringify(body)).not.toContain('user_id');
    expect(t.pending()).toEqual([]);
  });

  it('adds the install id header only when telemetry is on', () => {
    const on = new Telemetry(statePath, undefined, env());
    expect(on.installIdHeader()).toEqual({ 'X-Codify-Install-Id': on.installId });

    expect(new Telemetry(statePath, undefined, env({ disabledByEnv: true })).installIdHeader()).toEqual({});
    expect(new Telemetry(statePath, undefined, env({ disabledBySetting: true })).installIdHeader()).toEqual({});
  });

  it('sends flushes in order, so the last one waits for earlier ones', async () => {
    const sent: string[] = [];
    let releaseFirst!: () => void;
    const firstSent = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const fetchImpl = vi.fn(async (_url: string, init: RequestInit) => {
      const { events } = JSON.parse(init.body as string);
      if (events[0].event === 'command_started') await firstSent;
      sent.push(events[0].event);
      return new Response(null, { status: 202 });
    });

    const t = new Telemetry(statePath, fetchImpl as never, env());
    t.track('command_started', {});
    void t.flush();
    t.track('command_completed', { outcome: 'success' });
    const last = t.flush();

    releaseFirst();
    await last;
    expect(sent).toEqual(['command_started', 'command_completed']);
  });

  it('prints events instead of sending them in debug mode', async () => {
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const fetchImpl = vi.fn();
    const t = new Telemetry(statePath, fetchImpl as never, env({ debug: true }));
    t.track('command_completed', { outcome: 'success' });
    await t.flush();

    expect(fetchImpl).not.toHaveBeenCalled();
    expect(write.mock.calls.some(([line]) => String(line).startsWith('[telemetry] '))).toBe(true);
  });

  it('never throws when the API cannot be reached', async () => {
    const t = new Telemetry(statePath, (async () => {
      throw new Error('offline');
    }) as never, env());
    t.track('command_completed', { outcome: 'success' });
    await expect(t.flush()).resolves.toBeUndefined();
  });
});

describe('RunStats', () => {
  const pluginManager = {
    getPluginVersion: (type: string) => (type === 'private-tool' ? '0.0.0' : '1.2.3'),
    isOfficialResourceType: (type: string) => type !== 'private-tool',
  } as unknown as PluginManager;

  const resourcePlan = (resourceType: string, operation: string, resourceName?: string) => ({
    id: resourceName ? `${resourceType}.${resourceName}` : resourceType,
    operation,
    resourceType,
  });

  const plan = {
    getResourcePlan(id: string) {
      return this.resources.find((r) => r.id === id) ?? null;
    },
    resources: [
      resourcePlan('homebrew', 'create'),
      resourcePlan('git-repository', 'create', 'work-project'),
      resourcePlan('private-tool', 'modify'),
    ],
  } as unknown as Plan;

  beforeEach(() => {
    RunStats.reset();
  });

  it('counts resource types and replaces types of other plugins', () => {
    RunStats.recordPlan(plan, pluginManager, CodifySourceType.LOCAL);
    expect(RunStats.info.resourceCounts).toEqual({ custom: 1, 'git-repository': 1, homebrew: 1 });
    expect(RunStats.info.operationCounts).toEqual({ create: 2, modify: 1 });
    expect(RunStats.info.sourceKind).toBe('file');
  });

  it('tracks one outcome per resource, without names or messages', () => {
    const track = vi.spyOn(telemetry, 'track').mockImplementation(() => {});
    const result = {
      entries: [
        { id: 'git-repository.work-project', operation: 'create', status: 'success' },
        { error: { errorData: { errorType: 'apply_validation', message: '/Users/me/secret' }, resourceType: 'homebrew' }, id: 'homebrew', operation: 'noop', status: 'failed' },
      ],
    } as unknown as ApplyResult;

    RunStats.recordPlan(plan, pluginManager);
    RunStats.recordApplyResult(plan, result, pluginManager);

    expect(track.mock.calls).toEqual([
      ['resource_outcome', { error_type: null, operation: 'create', plugin_version: '1.2.3', resource_type: 'git-repository', status: 'success' }],
      ['resource_outcome', { error_type: 'apply_validation', operation: 'create', plugin_version: '1.2.3', resource_type: 'homebrew', status: 'failed' }],
    ]);
    expect(JSON.stringify(track.mock.calls)).not.toMatch(/work-project|secret/);
    expect([...RunStats.info.failedResourceTypes]).toEqual(['homebrew']);
    track.mockRestore();
  });

  it('reports declined approvals as cancelled', () => {
    const track = vi.spyOn(telemetry, 'track').mockImplementation(() => {});
    const error = new Error('You declined');
    error.name = 'TemplateCommandsDeclinedError';
    RunStats.commandCompleted('failed', { durationMs: 12.4, error, flagsUsed: [] });

    expect(track.mock.calls[0][1]).toMatchObject({ duration_ms: 12, error_class: 'TemplateCommandsDeclinedError', outcome: 'cancelled' });
    track.mockRestore();
  });

  it('never reports an error name that could hold a message', () => {
    const error = new Error('x');
    error.name = 'Failed at /Users/me/project';
    expect(errorClassOf(error)).toBe('Error');
    expect(errorClassOf('a string')).toBe('Error');
  });

  it('keeps flag names only', () => {
    const flags = {
      output: { char: 'o', type: 'option' },
      path: { char: 'p', type: 'option' },
      sudoPassword: { char: 'S', type: 'option' },
      yes: { char: 'y', type: 'boolean' },
    };

    expect(flagNamesFromArgv(['--path=~/work', '-yy', '-Spassword', 'nvm', '--unknown', '-o', 'json'], flags))
      .toEqual(['output', 'path', 'sudoPassword', 'yes']);
  });
});
