import { Console } from 'node:console';
import React from 'react';
import stringWidth from 'string-width';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { DocumentSummary, TemplateSummary } from '../../src/api/dashboard/types.js';
import type { BrowseKind } from '../../src/browse/browser.js';
import type { ResourceBrowserResults, ResourceSummary } from '../../src/browse/resource-catalog.js';
import { SetupCatalog } from '../../src/browse/setup-catalog.js';
import type { TemplateBrowserResults } from '../../src/templates/template-browser.js';
import { BrowserPrompt, fixedLines } from '../../src/ui/components/browser/browser.js';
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

function resource(type: string, overrides: Partial<ResourceSummary> = {}): ResourceSummary {
  return { asksFor: [], category: null, description: null, keywords: [], templateCount: 0, type, ...overrides };
}

const resources: ResourceBrowserResults = {
  popular: [resource('nvm', { category: 'languages-runtimes', templateCount: 9 })],
  resources: [
    resource('homebrew', { category: 'package-managers', description: 'macOS package manager' }),
    resource('nvm', { asksFor: ['Node versions', 'Global'], category: 'languages-runtimes', description: 'Node.js versions', templateCount: 9 }),
  ],
  searched: false,
};

const TAB = '\t';
const CTRL_T = '\u0014';
const CTRL_C = '\u0003';

async function setup(
  search: (query: string) => Promise<TemplateBrowserResults>,
  query?: string,
  options: { kinds?: BrowseKind[]; searchResources?: (query: string) => Promise<ResourceBrowserResults>; setups?: DocumentSummary[] } = {},
) {
  const onSelect = vi.fn();
  const onCancel = vi.fn();
  const kinds = options.kinds ?? ['template'];
  const instance = render(
    <BrowserPrompt
      onCancel={onCancel}
      onSelect={onSelect}
      request={{
        kinds,
        osLabel: 'macOS',
        query,
        searchResources: kinds.includes('resource') ? (options.searchResources ?? (async () => resources)) : undefined,
        searchSetups: kinds.includes('setup') ? async (q) => SetupCatalog.search(options.setups ?? [], q) : undefined,
        searchTemplates: kinds.includes('template') ? search : undefined,
      }}
    />,
  );

  // The first search finished (it shows "searching…" until then) and the keys are read
  await vi.waitFor(() => {
    expect(instance.lastFrame() ?? '').toContain('↑↓ move');
    expect(instance.lastFrame()).not.toContain('searching…');
  }, WAIT);

  const waitForFrame = (text: string) => vi.waitFor(() => expect(instance.lastFrame()).toContain(text), WAIT);
  return { ...instance, onCancel, onSelect, waitForFrame };
}

describe('BrowserPrompt', () => {
  afterEach(() => {
    cleanup();
  });

  it('shows the popular templates, then every template, and details of the highlighted one', async () => {
    const { lastFrame } = await setup(async () => listing);
    const frame = lastFrame()!;

    expect(frame).toContain('Codify templates  for macOS');
    expect(frame).not.toContain('Resources');
    expect(frame.indexOf('Popular')).toBeLessThan(frame.indexOf('WEB'));
    expect(frame.indexOf('WEB')).toBeLessThan(frame.indexOf('All templates'));
    expect(frame).not.toContain('applies');
    expect(frame).toContain('runs scripts');
    expect(frame).toContain('Installs nvm, pnpm');
  });

  it('moves with the arrow keys and picks the highlighted template with enter', async () => {
    const { lastFrame, onSelect, stdin, waitForFrame } = await setup(async () => listing);

    stdin.write(ARROW_DOWN);
    await waitForFrame('About go');
    expect(lastFrame()).toContain("Runs 2 scripts: you'll be asked to approve them first.");

    stdin.write(ENTER);
    await vi.waitFor(() => expect(onSelect).toHaveBeenCalledWith([{ kind: 'template', template: listing.templates[0] }]), WAIT);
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

  it('cancels with ctrl+c, and esc only clears the search', async () => {
    const { lastFrame, onCancel, onSelect, stdin } = await setup(async () => listing);
    await vi.waitFor(() => expect(lastFrame()).toContain('ctrl+c cancel'), WAIT);
    expect(lastFrame()).not.toContain('esc');

    stdin.write('nv');
    await vi.waitFor(() => expect(lastFrame()).toContain('Search: nv'), WAIT);
    expect(lastFrame()).toContain('esc clear');
    stdin.write(ESCAPE);
    await vi.waitFor(() => expect(lastFrame()).not.toContain('Search: nv'), WAIT);
    // Nothing left to clear: esc does nothing
    stdin.write(ESCAPE);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(onCancel).not.toHaveBeenCalled();

    stdin.write(CTRL_C);
    await vi.waitFor(() => expect(onCancel).toHaveBeenCalled(), WAIT);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('shows the error when the templates cannot be loaded', async () => {
    const { lastFrame } = await setup(async () => {
      throw new Error('offline');
    });

    expect(lastFrame()).toContain("Couldn't load the templates: offline");
  });

  it('shows templates and resources on the All tab, and switches tabs with tab', async () => {
    const { lastFrame, onSelect, stdin, waitForFrame } = await setup(async () => listing, undefined, { kinds: ['template', 'resource'] });
    const frame = lastFrame()!;

    expect(frame).toContain('All   Templates  Resources');
    expect(frame.indexOf('Popular templates')).toBeLessThan(frame.indexOf('Popular resources'));
    expect(frame).toContain('tab templates');

    stdin.write(TAB);
    await waitForFrame('All templates');
    stdin.write(TAB);
    await waitForFrame('Package managers');
    expect(lastFrame()).toContain('macOS package manager');

    stdin.write(ARROW_DOWN);
    await waitForFrame('Asks for Node versions, Global');
    expect(lastFrame()).not.toContain('Used by');

    stdin.write(ENTER);
    await vi.waitFor(() => expect(onSelect).toHaveBeenCalledWith([{ kind: 'resource', resource: resources.resources[1] }]), WAIT);
  });

  it('lists only resources by category without tabs', async () => {
    const { lastFrame } = await setup(async () => listing, undefined, { kinds: ['resource'] });
    const frame = lastFrame()!;

    expect(frame).toContain('Codify resources  for macOS');
    expect(frame).not.toContain('Templates');
    expect(frame.indexOf('Package managers')).toBeLessThan(frame.indexOf('Languages & runtimes'));
    expect(frame).not.toContain('tab ');
  });
  it('lists the user\'s setups first, the default one selected, and applies the one picked', async () => {
    const days = (n: number) => new Date(Date.now() - (n * 86_400_000)).toISOString();
    const setups: DocumentSummary[] = [
      { id: 'home', isDefault: false, name: 'Home Mac', owned: true, ownerName: null, resources: ['nvm'], updatedAt: days(8) },
      { id: 'work', isDefault: true, name: 'Work laptop', owned: true, ownerName: null, resources: ['homebrew', 'nvm'], updatedAt: days(2) },
    ];
    const { lastFrame, onSelect, stdin, waitForFrame } = await setup(async () => listing, undefined, {
      kinds: ['setup', 'template', 'resource'], setups,
    });

    const frame = lastFrame() ?? '';
    expect(frame).toMatch(/All\s+Your setups {2}Templates {2}Resources/);
    expect(frame).toContain('Your setups\n');
    expect(frame).toMatch(/[❯>] Work laptop default\s+2 resources · edited 2 days ago/);
    expect(frame).toContain('Home Mac');
    expect(frame).toContain('your default setup · edited 2 days ago');
    expect(frame).toContain('Installs homebrew, nvm');
    expect(frame).toContain('enter apply');
    expect(frame.indexOf('Work laptop')).toBeLessThan(frame.indexOf('Popular templates'));

    stdin.write(TAB);
    await waitForFrame('Yours');
    stdin.write(ARROW_DOWN);
    await waitForFrame('your setup · edited last week');
    stdin.write(ENTER);
    await vi.waitFor(() => expect(onSelect).toHaveBeenCalledWith([{ kind: 'setup', setup: setups[0] }]), WAIT);
  });
  it('keeps rows within the terminal in select mode', async () => {
    const long = 'Installs this tool and keeps going with a description much longer than the terminal is wide, so it is cut';
    const { lastFrame, stdin, waitForFrame } = await setup(async () => listing, undefined, {
      kinds: ['resource'],
      searchResources: async () => ({ popular: [], resources: [resource('apt', { description: long }), resource('dnf', { description: long })], searched: false }),
    });

    stdin.write(CTRL_T);
    await waitForFrame('Selecting');
    // The checkbox used to shrink to nothing while still drawn: the row was a column too wide and wrapped
    const lines = lastFrame()!.split('\n');
    expect(Math.max(...lines.map((line) => stringWidth(line)))).toBeLessThanOrEqual(100);
    expect(lines.filter((line) => line.trim() === '…')).toEqual([]);
  });

  it('picks several templates and resources in select mode, across tabs, and applies them in order', async () => {
    const setups: DocumentSummary[] = [
      { id: 'work', isDefault: true, name: 'Work laptop', owned: true, ownerName: null, resources: ['nvm'], updatedAt: null },
    ];
    const { lastFrame, onCancel, onSelect, stdin, waitForFrame } = await setup(async () => listing, undefined, {
      kinds: ['setup', 'template', 'resource'], setups,
    });
    expect(lastFrame()).toContain('ctrl+t select several');

    stdin.write(CTRL_T);
    await waitForFrame('Selecting');
    const frame = lastFrame() ?? '';
    expect(frame).not.toContain('Work laptop');
    expect(frame).not.toContain('Your setups');
    expect(frame).toContain('◯');
    expect(frame).toContain('esc stop selecting');

    // The first row is the popular template (web)
    stdin.write(ENTER);
    await waitForFrame('Selected (1): @codify/web');
    expect(lastFrame()).toContain('ctrl+t apply 1');
    expect(onSelect).not.toHaveBeenCalled();

    // Resources tab: the pick is kept
    stdin.write(TAB);
    await waitForFrame('tab resources');
    stdin.write(TAB);
    await waitForFrame('tab all');
    stdin.write(ENTER);
    await waitForFrame('Selected (2): @codify/web, homebrew');

    // Esc leaves select mode and keeps the picks; ctrl+t comes back to them
    stdin.write(ESCAPE);
    await waitForFrame('back to the 2 selected');
    expect(onCancel).not.toHaveBeenCalled();
    stdin.write(CTRL_T);
    await waitForFrame('ctrl+t apply 2');

    // Enter on a picked item unpicks it
    stdin.write(ENTER);
    await waitForFrame('Selected (1): @codify/web');
    stdin.write(ENTER);
    await waitForFrame('Selected (2): @codify/web, homebrew');

    stdin.write(CTRL_T);
    await vi.waitFor(() => expect(onSelect).toHaveBeenCalledWith([
      { kind: 'template', template: listing.popular[0] },
      { kind: 'resource', resource: resources.resources[0] },
    ]), WAIT);
  });
});

describe('fixedLines', () => {
  // A frame as tall as the terminal pushes its first line into the history on every redraw
  it('counts the wrapped message, the notice and the details around the list', () => {
    const base = fixedLines(undefined, 80, false, true);
    expect(fixedLines('a '.repeat(60).trim(), 80, false, true)).toBe(base + 3); // two lines and a margin
    expect(fixedLines(undefined, 80, true, true)).toBe(base + 2);
    expect(fixedLines(undefined, 80, false, false)).toBe(base - 7);
  });
});

describe('fixedLines', () => {
  // A frame as tall as the terminal pushes its first line into the history on every redraw
  it('counts the wrapped message, the notice and the details around the list', () => {
    const base = fixedLines(undefined, 80, false, true);
    expect(fixedLines('a '.repeat(60).trim(), 80, false, true)).toBe(base + 3); // two lines and a margin
    expect(fixedLines(undefined, 80, true, true)).toBe(base + 2);
    expect(fixedLines(undefined, 80, false, false)).toBe(base - 7);
  });
});
