import { Console } from 'node:console';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DefaultReporter } from '../../src/ui/reporters/default-reporter.js';
import { RenderEvent } from '../../src/ui/reporters/reporter.js';
import { RenderStatus, store } from '../../src/ui/store/index.js';

if (!console.Console) {
  // @ts-expect-error - Polyfilling console.Console for test environment (required by patch-console/Ink)
  console.Console = Console;
}

vi.mock('../../src/utils/sudo.js', () => ({
  SudoUtils: {
    invalidate: vi.fn(async () => {}),
    isPasswordless: vi.fn(async () => false),
    isRoot: vi.fn(() => false),
    validate: vi.fn(async () => true),
  },
}));

const request = { command: 'apt-get update', options: { requiresRoot: true } };
const status = () => store.get(store.renderState).status;

async function waitFor(condition: () => boolean): Promise<void> {
  const until = Date.now() + 5000;
  while (!condition()) {
    if (Date.now() > until) throw new Error('Timed out');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

// A plugin asks for root right after a command that had the terminal: taking the terminal back redraws the progress
// view (disableRawMode), which used to hide the sudo prompt while the apply waited for its password
describe('Sudo prompt and the progress view', () => {
  let reporter: DefaultReporter;

  beforeEach(() => {
    store.set(store.renderState, { status: RenderStatus.PROGRESS });
    // Embedded: no Ink app is started, the render state is all there is
    reporter = new DefaultReporter({ embedded: true });
  });

  afterEach(() => {
    reporter.dispose();
    store.set(store.renderState, { status: RenderStatus.PROGRESS });
  });

  const submitPassword = () => (reporter as any).renderEmitter.emit(RenderEvent.SUDO_PROMPT_RESULT, { password: 'secret', save: false });

  it('keeps the prompt when the progress view is drawn while it waits', async () => {
    const password = reporter.promptSudo('default', request as never);
    await waitFor(() => status() === RenderStatus.SUDO_PROMPT);

    await reporter.displayProgress();
    expect(status()).toBe(RenderStatus.SUDO_PROMPT);

    submitPassword();
    expect(await password).toBe('secret');
    expect(status()).toBe(RenderStatus.PROGRESS);
  }, 15_000);

  it('keeps the prompt when the progress view is drawn while the prompt is being shown', async () => {
    const password = reporter.promptSudo('default', request as never);
    // updateRenderState clears the screen first and waits before it shows the prompt: the redraw comes in between
    await new Promise((resolve) => setTimeout(resolve, 20));
    await reporter.displayProgress();

    // Long enough for every pending render state change to land
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(status()).toBe(RenderStatus.SUDO_PROMPT);

    submitPassword();
    expect(await password).toBe('secret');
    expect(status()).toBe(RenderStatus.PROGRESS);
  }, 15_000);
});
