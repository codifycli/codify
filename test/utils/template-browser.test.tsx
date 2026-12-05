import { Console } from 'node:console';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { TemplateSummary } from '../../src/api/dashboard/types.js';
import type { TemplateBrowserResults } from '../../src/templates/template-browser.js';
import { TemplateBrowserPrompt } from '../../src/ui/components/template-browser/template-browser.js';
import { cleanup, render } from './helpers/ink-testing-library.js';

// Polyfill console.Console for the test environment (required by patch-console/Ink)
if (!console.Console) {
  // @ts-expect-error - Polyfilling console.Console for test environment
  console.Console = Console;
}

function summary(name: string, overrides: Partial<TemplateSummary> = {}): TemplateSummary {
  return {
    id: name, name, profileName: 'codify', fullName: `@codify/${name}`, displayName: name.toUpperCase(),
    description: `About ${name}`, category: null, tags: [], os: [], applyCount: 0, weeklyApplies: 0, ratingAvg: null,
    ratingCount: 0, scriptCount: 0, resourceTypes: [], version: null, ...overrides,
  };
}

const listing: TemplateBrowserResults = {
  popular: [summary('web', { applyCount: 4, resourceTypes: ['nvm', 'pnpm'] })],
  searched: false,
  templates: [summary('go', { scriptCount: 2 }), summary('python')],
  total: 3,
};

const ARROW_DOWN = '\u001B[B';
const ENTER = '\r';
const ESCAPE = '\u001B';

// Wait for what the test needs instead of a fixed time: rendering is much slower on busy CI machines
const WAIT = { interval: 10, timeout: 5000 };

async function setup(search: (query: string) => Promise<TemplateBrowserResults>, query?: string) {
  const onSelect = vi.fn();
  const onCancel = vi.fn();
  const instance = render(
    <TemplateBrowserPrompt onCancel={onCancel} onSelect={onSelect} request={{ osLabel: 'macOS', query, search }} />,
  );

  // The first search finished (it shows "searching…" until then) and the keys are read
  await vi.waitFor(() => {
    expect(instance.lastFrame() ?? '').toContain('↑↓ move');
    expect(instance.lastFrame()).not.toContain('searching…');
  }, WAIT);

  const waitForFrame = (text: string) => vi.waitFor(() => expect(instance.lastFrame()).toContain(text), WAIT);
  return { ...instance, onCancel, onSelect, waitForFrame };
}

describe('TemplateBrowserPrompt', () => {
  afterEach(() => {
    cleanup();
  });

  it('shows the popular templates, then every template, and details of the highlighted one', async () => {
    const { lastFrame } = await setup(async () => listing);
    const frame = lastFrame()!;

    expect(frame).toContain('Codify templates for macOS');
    expect(frame.indexOf('Popular')).toBeLessThan(frame.indexOf('WEB'));
    expect(frame.indexOf('WEB')).toBeLessThan(frame.indexOf('All templates'));
    expect(frame).toContain('4 applies');
    expect(frame).toContain('runs scripts');
    expect(frame).toContain('Installs: nvm, pnpm');
  });

  it('moves with the arrow keys and picks the highlighted template with enter', async () => {
    const { lastFrame, onSelect, stdin, waitForFrame } = await setup(async () => listing);

    stdin.write(ARROW_DOWN);
    await waitForFrame('About go');
    expect(lastFrame()).toContain("Runs 2 scripts: you'll be asked to approve them first.");

    stdin.write(ENTER);
    await vi.waitFor(() => expect(onSelect).toHaveBeenCalledWith(listing.templates[0]), WAIT);
  });

  it('searches as the user types (after a pause)', async () => {
    const search = vi.fn(async (query: string) => (query
      ? { popular: [], searched: true, templates: [summary('python')], total: 1 }
      : listing));
    const { lastFrame, stdin, waitForFrame } = await setup(search);

    stdin.write('p');
    stdin.write('y');
    await waitForFrame('Results (1)');

    // Typed within the pause: only the last query is searched
    expect(search.mock.calls.map(([query]) => query)).toEqual(['', 'py']);
    expect(lastFrame()).toContain('Search: py');
    expect(lastFrame()).not.toContain('Popular');
  });

  it('starts with the given search and says when nothing matched it', async () => {
    const search = vi.fn(async () => listing);
    const { lastFrame } = await setup(search, 'pythn');

    expect(search).toHaveBeenCalledWith('pythn', expect.anything());
    expect(lastFrame()).toContain('No templates match "pythn". Showing every template.');
  });

  it('cancels with esc', async () => {
    const { onCancel, onSelect, stdin } = await setup(async () => listing);

    stdin.write(ESCAPE);
    await vi.waitFor(() => expect(onCancel).toHaveBeenCalled(), WAIT);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('shows the error when the templates cannot be loaded', async () => {
    const { lastFrame } = await setup(async () => {
      throw new Error('offline');
    });

    expect(lastFrame()).toContain("Couldn't load the templates: offline");
  });
});
