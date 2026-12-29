import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { MissingParameterPrompt, ResourceMissingParameters } from '../../entities/missing-parameter.js';
import type { RunEvent, RunMessage } from '../../run/protocol.js';
import type { RunChannel } from '../../run/run-channel.js';

import { ResourceConfig } from '../../entities/resource-config.js';
import { ctx, Event, ProcessName, SubProcessName, SubprocessFinishStatus } from '../../events/context.js';
import { SudoUtils } from '../../utils/sudo.js';
import { DashboardReporter } from './dashboard-reporter.js';

const tick = () => new Promise((resolve) => { setTimeout(resolve, 5); });

describe('DashboardReporter', () => {
  let events: RunEvent[];
  let send: (message: RunMessage) => Promise<void>;
  let reporter: DashboardReporter;
  const onCancel = vi.fn();

  beforeEach(() => {
    events = [];
    const channel = {
      close() {},
      async flush() {},
      onMessage(listener: (message: RunMessage) => void) {
        send = async (message) => { listener(message); await tick(); };
      },
      async send(event: RunEvent) { events.push(structuredClone(event)); },
    };
    reporter = new DashboardReporter(channel as unknown as RunChannel, { command: 'apply', version: '9.9.9' }, onCancel);
    vi.spyOn(SudoUtils, 'validate').mockImplementation(async (password) => password === 'right');
    vi.spyOn(SudoUtils, 'invalidate').mockResolvedValue(undefined as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    ctx.emitter.removeAllListeners();
  });

  const last = <T extends RunEvent['type']>(type: T) => events.filter((e) => e.type === type).at(-1) as Extract<RunEvent, { type: T }>;

  it('asks for the sudo password until it works, and saves it only when asked to', async () => {
    const save = vi.fn(async () => true);
    reporter.onSudoPasswordSubmitted(save);
    const command = { command: 'apt-get install jq', options: { requiresRoot: true } } as never;

    const first = reporter.promptSudo('default', command);
    const { id, request } = last('request');
    expect(request).toMatchObject({ canSave: true, command: 'apt-get install jq', kind: 'sudo' });
    await send({ answer: { password: 'wrong' }, id, type: 'answer' });
    expect(last('rejected')).toMatchObject({ id, message: 'That password didn\'t work' });
    await send({ answer: { password: 'right' }, id, type: 'answer' });
    expect(await first).toBe('right');
    expect(save).not.toHaveBeenCalled();

    const second = reporter.promptSudo('default', command);
    await send({ answer: { password: 'right', save: true }, id: last('request').id, type: 'answer' });
    expect(await second).toBe('right');
    expect(save).toHaveBeenCalledWith('right');
    expect(last('sudo').saved).toBe(true);
    expect(JSON.stringify(events)).not.toContain('"right"');
  });

  it('can\'t save the password when Codify asks every time', async () => {
    void reporter.promptSudo('default', { command: 'x', options: {} } as never);
    expect(last('request').request).toMatchObject({ canSave: false });
    await send({ password: 'right', type: 'save-password' });
    expect(last('sudo')).toMatchObject({ canSave: false, saved: false });
    expect(last('sudo').error).toBeTruthy();
  });

  it('never sends sensitive values, and gives the answers back per resource', async () => {
    const parameter = (name: string, extra: Partial<MissingParameterPrompt>) => ({
      label: name, name, path: [name], reason: 'missing', sensitive: false, type: 'string', ...extra,
    }) as unknown as MissingParameterPrompt;
    const requests: ResourceMissingParameters[] = [
      {
        parameters: [parameter('key', { default: 'default-secret', sensitive: true }), parameter('region', { reason: 'optional' as never })],
        resource: ResourceConfig.fromJson({ core: { type: 'aws' }, parameters: { token: 'sekret' } }),
        sensitiveParameters: ['token'],
      } as never,
      { parameters: [parameter('port', { type: 'number' })], resource: ResourceConfig.fromJson({ core: { type: 'web' }, parameters: {} }) } as never,
    ];

    const answers = reporter.promptMissingParameters(requests);
    expect(JSON.stringify(events)).not.toMatch(/sekret|default-secret/);
    const { id } = last('request');
    await send({ answer: { '0.0': 'k' }, id, type: 'answer' });
    expect(last('rejected').errors).toEqual({ '1.0': 'A value is required' });
    await send({ answer: { '0.0': 'k', '1.0': '80' }, id, type: 'answer' });
    expect(await answers).toEqual([['k', undefined], [80]]);
  });

  it('only takes items of the list, and the resource when it can be removed', async () => {
    const items = [{ declared: true, label: 'git', parameter: 'formulae' }, { declared: false, label: 'jq', parameter: 'formulae' }];
    const selection = reporter.promptDestroyItems({ canDestroyResource: false, items, otherItemCount: 0, resourceId: 'apt', type: 'apt' } as never);
    const { id } = last('request');
    await send({ answer: { destroyResource: true }, id, type: 'answer' });
    await send({ answer: { items: [5] }, id, type: 'answer' });
    expect(events.filter((e) => e.type === 'rejected')).toHaveLength(2);
    await send({ answer: { items: [1, 1] }, id, type: 'answer' });
    expect(await selection).toEqual({ destroyResource: false, items: [items[1]] });
  });

  it('fails a step the page can\'t show, and cancels', async () => {
    const confirm = reporter.promptConfirmation('Apply?');
    const failure = expect(confirm).rejects.toThrow('can\'t show this step');
    await send({ id: last('request').id, type: 'unsupported' });
    await failure;
    await send({ type: 'cancel' });
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it('sends the log before what comes after it, marked with the resource', async () => {
    ctx.emitter.emit(Event.PROCESS_START, ProcessName.APPLY);
    ctx.emitter.emit(Event.PLUGIN_STDOUT, 'default', 'a check of the plan\n');
    ctx.emitter.emit(Event.SUB_PROCESS_START, SubProcessName.APPLYING_RESOURCE, 'wsl:git');
    ctx.emitter.emit(Event.PLUGIN_STDOUT, 'default', '\u001B[32mdone\u001B[0m\n');
    ctx.emitter.emit(Event.SUB_PROCESS_FINISH, SubProcessName.APPLYING_RESOURCE, 'wsl:git', SubprocessFinishStatus.SUCCESS);

    const idx = events.findIndex((e) => e.type === 'log');
    expect(events.filter((e) => e.type === 'log')).toEqual([{ resourceKey: 'wsl:git', text: 'done\n', type: 'log' }]);
    expect(events[idx + 1]).toMatchObject({ progress: { steps: [{ label: 'git', resourceKey: 'wsl:git', status: 'finished' }] }, type: 'progress' });
  });
});
