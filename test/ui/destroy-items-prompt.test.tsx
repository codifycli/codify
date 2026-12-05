import { Console } from 'node:console';
import { stripVTControlCharacters } from 'node:util';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { DestroyItemsRequest } from '../../src/orchestrators/destroy-items.js';
import { DestroyItemsPrompt } from '../../src/ui/components/widgets/DestroyItemsPrompt.js';
import { cleanup, render } from '../utils/helpers/ink-testing-library.js';

if (!console.Console) {
  // @ts-expect-error - Polyfilling console.Console for test environment (required by patch-console/Ink)
  console.Console = Console;
}

const request: DestroyItemsRequest = {
  items: [
    { declared: true, label: 'git-lfs', parameter: 'formulae', value: 'git-lfs' },
    { declared: true, label: 'jq', parameter: 'formulae', value: 'jq' },
  ],
  canDestroyResource: true,
  otherItemCount: 43,
  resourceId: 'homebrew',
  type: 'homebrew',
};

const tick = () => new Promise((resolve) => setTimeout(resolve, 20));

describe('DestroyItemsPrompt', () => {
  afterEach(() => {
    cleanup();
  });

  it('selects the declared items, not the resource itself', async () => {
    const onSubmit = vi.fn();
    const { lastFrame, stdin } = render(<DestroyItemsPrompt onSubmit={onSubmit} request={request} />);
    const frame = stripVTControlCharacters(lastFrame()!);

    expect(frame).toContain('homebrew: what do you want to remove?');
    expect(frame).toContain('git-lfs (formulae)');
    expect(frame).toContain('homebrew itself: also removes 43 other items');

    await tick();
    stdin.write('\r');
    await tick();

    expect(onSubmit).toHaveBeenCalledWith({ destroyResource: false, items: request.items });
  });

  it('has no row for the resource itself when it cannot be destroyed (apt)', () => {
    const { lastFrame } = render(<DestroyItemsPrompt onSubmit={vi.fn()} request={{ ...request, canDestroyResource: false, type: 'apt', resourceId: 'apt' }} />);
    const frame = stripVTControlCharacters(lastFrame()!);

    expect(frame).toContain('git-lfs (formulae)');
    expect(frame).not.toContain('itself');
  });

  it('can select the resource itself', async () => {
    const onSubmit = vi.fn();
    const { stdin } = render(<DestroyItemsPrompt onSubmit={onSubmit} request={request} />);

    await tick();
    stdin.write('k'); // up from the first item wraps to the last one: the resource itself
    await tick();
    stdin.write(' ');
    await tick();
    stdin.write('\r');
    await tick();

    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ destroyResource: true }));
  });
});
