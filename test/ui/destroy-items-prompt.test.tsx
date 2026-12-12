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
    expect(frame).toContain('git-lfs');
    expect(frame).not.toContain('formulae');
    expect(frame).toContain('homebrew itself: also removes 43 other items');

    await tick();
    stdin.write('\r');
    await tick();

    expect(onSubmit).toHaveBeenCalledWith({ destroyResource: false, items: request.items });
  });

  it('has no row for the resource itself when it cannot be destroyed (apt)', () => {
    const { lastFrame } = render(<DestroyItemsPrompt onSubmit={vi.fn()} request={{ ...request, canDestroyResource: false, type: 'apt', resourceId: 'apt' }} />);
    const frame = stripVTControlCharacters(lastFrame()!);

    expect(frame).toContain('git-lfs');
    expect(frame).not.toContain('formulae');
    expect(frame).not.toContain('itself');
  });

  it('can select the resource itself', async () => {
    const onSubmit = vi.fn();
    const { stdin } = render(<DestroyItemsPrompt onSubmit={onSubmit} request={request} />);

    await tick();
    stdin.write(' '); // the resource itself is the first row
    await tick();
    stdin.write('\r');
    await tick();

    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ destroyResource: true }));
  });

  it('lists the resource itself first', () => {
    const frame = stripVTControlCharacters(render(<DestroyItemsPrompt onSubmit={vi.fn()} request={request} />).lastFrame()!);

    expect(frame.indexOf('homebrew itself')).toBeLessThan(frame.indexOf('git-lfs'));
  });

  it('names the parameter only when the items come from several', () => {
    const mixed = { ...request, items: [...request.items, { declared: false, label: 'firefox', parameter: 'casks', value: 'firefox' }] };
    const frame = stripVTControlCharacters(render(<DestroyItemsPrompt onSubmit={vi.fn()} request={mixed} />).lastFrame()!);

    expect(frame).toContain('git-lfs formulae');
    expect(frame).toContain('firefox casks');
  });

  it('says how many rows are hidden in a long list', () => {
    const many = {
      ...request,
      items: Array.from({ length: 30 }, (_, i) => ({ declared: false, label: `formula-${i}`, parameter: 'formulae', value: `formula-${i}` })),
    };
    const frame = stripVTControlCharacters(render(<DestroyItemsPrompt onSubmit={vi.fn()} request={many} />, { rows: 20 }).lastFrame()!);

    expect(frame).toMatch(/↓ \d+ more/);
    // The title, help and blank line, the list, its "more" line and the hints fit in 20 rows with the reporter's margin
    expect(frame.split('\n').length).toBeLessThanOrEqual(19);
    expect(frame).toContain('space select · a all · d none · enter confirm');
  });
});
