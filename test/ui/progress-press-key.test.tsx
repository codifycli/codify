import { Console } from 'node:console';
import { EventEmitter } from 'node:events';
import { stripVTControlCharacters } from 'node:util';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ProcessName } from '../../src/events/context.js';
import { ProgressDisplay, ProgressStatus } from '../../src/ui/components/progress/progress-display.js';
import { RenderEvent } from '../../src/ui/reporters/reporter.js';
import { store } from '../../src/ui/store/index.js';
import { cleanup, render } from '../utils/helpers/ink-testing-library.js';

if (!console.Console) {
  // @ts-expect-error - Polyfilling console.Console for test environment (required by patch-console/Ink)
  console.Console = Console;
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 20));

describe('ProgressDisplay with a press key prompt', () => {
  beforeEach(() => {
    store.set(store.progressState, {
      label: 'Codify apply...',
      name: ProcessName.APPLY,
      status: ProgressStatus.IN_PROGRESS,
      subProgresses: [{
        label: 'Applying resource cloudflare-worker.nextjs-site',
        name: 'apply_resource_cloudflare-worker.nextjs-site',
        startedAt: Date.now(),
        status: ProgressStatus.IN_PROGRESS,
      }],
    });
    store.set(store.slowResource, {
      command: { command: 'npx opennextjs-cloudflare deploy' },
      lines: ['You need to verify your email address to use Workers.'],
      resourceId: 'cloudflare-worker.nextjs-site',
      startedAt: Date.now(),
    } as never);
  });

  afterEach(() => {
    cleanup();
    store.set(store.pressKeyPrompt, null);
    store.set(store.slowResource, null);
    store.set(store.progressState, null);
  });

  it('shows the message under the resource instead of the command preview', () => {
    store.set(store.pressKeyPrompt, { message: 'Verify your email\nClick the link Cloudflare sent you.' });
    const { lastFrame } = render(<ProgressDisplay emitter={new EventEmitter()} />);
    const frame = stripVTControlCharacters(lastFrame()!);

    expect(frame).toContain('Applying resource cloudflare-worker.nextjs-site');
    expect(frame).toContain('Waiting for you');
    expect(frame).toContain('Click the link Cloudflare sent you.');
    expect(frame).toContain('any key continue');
    expect(frame).not.toContain('opennextjs-cloudflare deploy');
    expect(frame).not.toContain('enter sudo password');
  });

  it('continues on any key, but not on Ctrl+C', async () => {
    store.set(store.pressKeyPrompt, { message: 'Verify your email' });
    const emitter = new EventEmitter();
    const onResult = vi.fn();
    emitter.on(RenderEvent.PROMPT_RESULT, onResult);
    const onToggle = vi.fn();
    emitter.on(RenderEvent.SUDO_PASSWORD_TOGGLE, onToggle);
    const { stdin } = render(<ProgressDisplay emitter={emitter} />);

    await tick();
    stdin.write('\u0003');
    await tick();
    expect(onResult).not.toHaveBeenCalled();

    stdin.write('p');
    await tick();
    expect(onResult).toHaveBeenCalledTimes(1);
    expect(onToggle).not.toHaveBeenCalled();
  });

  it('shows the command preview again without a prompt', () => {
    const { lastFrame } = render(<ProgressDisplay emitter={new EventEmitter()} />);
    const frame = stripVTControlCharacters(lastFrame()!);

    expect(frame).not.toContain('Waiting for you');
    expect(frame).toContain('opennextjs-cloudflare deploy');
  });
});
