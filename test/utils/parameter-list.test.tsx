import { Console } from 'node:console';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { pageSuggestions, ParameterList, ParameterListResource, wrapWords } from '../../src/ui/components/parameter-list/parameter-list.js';
import { cleanup, render } from './helpers/ink-testing-library.js';

// Polyfill console.Console for the test environment (required by patch-console/Ink)
if (!console.Console) {
  // @ts-expect-error - Polyfilling console.Console for test environment
  console.Console = Console;
}

const KEYS = {
  up: '\u001B[A',
  down: '\u001B[B',
  enter: '\r',
  escape: '\u001B',
  ctrlC: '\u0003',
  backspace: '\u007F',
  left: '\u001B[D',
  right: '\u001B[C',
  tab: '\t',
};

const resources: ParameterListResource[] = [
  {
    id: 'git-repositories.work',
    config: { type: 'git-repositories', name: 'work', parentDirectory: '~/work', repositories: ['<Replace me here!>'] },
    fields: [{ path: ['repositories'], type: 'array', itemsType: 'string', description: 'Remote repository URLs to clone.' }],
  },
  {
    id: 'ssh-config',
    config: { type: 'ssh-config', hosts: [{ Host: 'github.com' }] },
    fields: [{ path: ['hosts', 0, 'Port'], type: 'number' }],
  },
  {
    id: 'aws-profile',
    config: { type: 'aws-profile', awsAccessKeyId: 'AKIA-existing' },
    sensitiveKeys: ['awsAccessKeyId', 'awsSecretAccessKey'],
    fields: [{ path: ['awsSecretAccessKey'], type: 'string', sensitive: true }],
  },
];

// React 19 commits updates from input asynchronously; leave room for that under a loaded test run
const tick = () => new Promise((resolve) => setTimeout(resolve, 50));

async function type(stdin: { write: (data: string) => void }, ...inputs: string[]) {
  for (const input of inputs) {
    stdin.write(input);
    await tick();
  }
}

async function setup(overrides: Partial<React.ComponentProps<typeof ParameterList>> = {}) {
  const onSubmit = vi.fn();
  const onCancel = vi.fn();
  const instance = render(
    // 80 columns: the narrow layout, without the help panel (tested on its own below)
    <ParameterList columns={80} maxVisibleLines={100} onCancel={onCancel} onSubmit={onSubmit} resources={resources} title="Missing values" {...overrides} />
  );
  // Ink attaches its stdin listener in an effect after the first render
  await tick();
  return { ...instance, onSubmit, onCancel };
}

const lineContaining = (frame: string, text: string) => frame.split('\n').find((l) => l.includes(text));

describe('ParameterList', () => {
  afterEach(() => {
    cleanup();
  });

  it('Shows every resource in full with the missing values as fields', async () => {
    const { lastFrame } = await setup();
    const frame = lastFrame()!;

    expect(frame).toContain('Missing values');
    expect(frame).toMatch(/git-repositories\.work\s+1 value needed\s+\* required/);
    // Existing values are shown with readable labels, without JSON syntax
    expect(lineContaining(frame, 'Parent directory')).toMatch(/Parent directory\s+~\/work$/);
    expect(frame).not.toContain('"parentDirectory"');
    expect(lineContaining(frame, 'Repositories')).toMatch(/❯/);

    // Missing nested values are shown under their parent's label
    expect(lineContaining(frame, 'Host ')).toMatch(/Host\s+github\.com/);
    // Required and empty: a * after the label, the value is empty like an optional one
    expect(lineContaining(frame, 'Port')).toMatch(/Port \*\s+·$/);
    expect(frame).not.toContain('___');

    // Existing sensitive values are masked
    expect(lineContaining(frame, 'AWS access key ID')).toContain('********');
    expect(frame).not.toContain('AKIA-existing');
  });

  it('Shows descriptions in place of empty values and what to type for the focused field in the footer', async () => {
    const { stdin, lastFrame } = await setup();

    // Focused and empty: the description follows the cursor
    expect(lineContaining(lastFrame()!, 'Repositories')).toContain('Remote repository URLs to clone.');
    expect(lastFrame()).toContain('Separate items with spaces');
    expect(lastFrame()).not.toContain('Enter a number');

    await type(stdin, KEYS.down);
    // Still empty, so still described
    expect(lineContaining(lastFrame()!, 'Repositories')).toContain('Remote repository URLs to clone.');
    expect(lastFrame()).not.toContain('Separate items with spaces');
    expect(lastFrame()).toContain('Enter a number');

    await type(stdin, KEYS.down);
    expect(lastFrame()).toContain('Enter text · hidden as you type');
  });

  it('Shows the focused field\'s description and what to type in a panel on wide terminals', async () => {
    const { stdin, lastFrame } = await setup({ columns: 100 });
    const panel = (frame: string) => frame.split('\n').map((l) => l.split('│')[1] ?? '').join('\n');
    const form = (frame: string) => frame.split('\n').map((l) => l.split('│')[0]).join('\n');

    expect(panel(lastFrame()!)).toContain('Repositories');
    expect(panel(lastFrame()!)).toContain('Remote repository URLs to clone.');
    expect(panel(lastFrame()!)).toContain('Separate items with spaces');
    // The panel's title marks a required field like the form
    expect(panel(lastFrame()!)).toMatch(/Repositories \*/);
    // The form itself only shows that empty values are empty
    expect(form(lastFrame()!)).not.toContain('Remote repository URLs to clone.');
    expect(lineContaining(form(lastFrame()!), 'Port')).toMatch(/Port \*\s+·\s*$/);

    await type(stdin, KEYS.down);
    expect(panel(lastFrame()!)).not.toContain('Remote repository URLs to clone.');
    expect(panel(lastFrame()!)).toContain('Enter a number');
  });

  it('Wraps the panel at spaces', () => {
    expect(wrapWords('Node.js versions to install. Use "lts" or "latest"', 20)).toEqual([
      'Node.js versions to',
      'install. Use "lts"',
      'or "latest"',
    ]);
    expect(wrapWords('averyveryverylongword x', 10)).toEqual(['averyveryv', 'erylongwor', 'd x']);
  });

  it('Moves with up / down, types into the focused field and submits from the Submit row', async () => {
    const { stdin, lastFrame, onSubmit } = await setup();
    expect(lastFrame()).toMatch(/^\s+Submit$/m);

    await type(stdin, 'a b', KEYS.enter, '22', KEYS.enter, 'secret');
    expect(lineContaining(lastFrame()!, 'Repositories')).toContain('a b');
    // Sensitive values are masked
    expect(lineContaining(lastFrame()!, 'AWS secret access key')).toMatch(/key \*\s+\*{6}/);
    expect(lineContaining(lastFrame()!, 'AWS secret access key')).not.toMatch(/key\s+secret/);

    await type(stdin, KEYS.up, KEYS.up, 'x', KEYS.backspace, KEYS.down, KEYS.down, KEYS.enter);
    // Enter on the last field goes to Submit
    expect(onSubmit).not.toHaveBeenCalled();
    expect(lineContaining(lastFrame()!, 'Submit')).toMatch(/^❯/);
    expect(lastFrame()).toContain('enter submit');

    await type(stdin, KEYS.enter);
    expect(onSubmit).toHaveBeenCalledWith(['a b', '22', 'secret']);
  });

  it('Requires a value before moving on with Enter', async () => {
    const { stdin, lastFrame, onSubmit } = await setup();

    await type(stdin, KEYS.enter);
    expect(lastFrame()).toContain('A value is required');
    // The description stays visible next to the error
    expect(lastFrame()).toContain('Remote repository URLs to clone.');

    // Up / down still move freely
    await type(stdin, KEYS.down, '1', KEYS.down, 's', KEYS.enter, KEYS.enter);
    expect(onSubmit).not.toHaveBeenCalled();
    // Jumped back to the first empty field
    expect(lineContaining(lastFrame()!, 'Repositories')).toMatch(/❯/);
  });

  it('Validates numbers', async () => {
    const { stdin, lastFrame } = await setup();

    await type(stdin, KEYS.down, 'abc', KEYS.enter);
    expect(lastFrame()).toContain('Must be a number');
  });

  it('Checks the pattern, length and range of the schema before the value is accepted', async () => {
    const { stdin, lastFrame, onSubmit } = await setup({
      resources: [{
        id: 'cloudflare-worker',
        config: { type: 'cloudflare-worker' },
        fields: [
          { path: ['workerName'], type: 'string', rules: { pattern: '^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$', hint: 'Lowercase letters, numbers and dashes.' } },
          { path: ['port'], type: 'integer', rules: { minimum: 1, maximum: 65_535 } },
        ],
      }],
    });

    await type(stdin, 'my-site.com', KEYS.enter);
    expect(lastFrame()).toContain('Lowercase letters, numbers and dashes.');
    expect(lineContaining(lastFrame()!, 'Worker name')).toMatch(/❯/);

    await type(stdin, ...Array.from({ length: 4 }, () => KEYS.backspace), KEYS.enter, '70000', KEYS.enter);
    expect(lastFrame()).not.toContain('Lowercase letters, numbers and dashes.');
    expect(lastFrame()).toContain('At most 65535');

    await type(stdin, ...Array.from({ length: 5 }, () => KEYS.backspace), '8080', KEYS.enter, KEYS.enter);
    expect(onSubmit).toHaveBeenCalledWith(['my-site', '8080']);
  });

  it('Cancels with Ctrl+C, not with Esc', async () => {
    const { stdin, lastFrame, onCancel, onSubmit } = await setup();
    expect(lastFrame()).toContain('ctrl+c cancel');
    expect(lastFrame()).not.toContain('esc');

    await type(stdin, 'a', KEYS.escape);
    expect(onCancel).not.toHaveBeenCalled();
    expect(lineContaining(lastFrame()!, 'Repositories')).toContain('a');

    await type(stdin, KEYS.ctrlC);
    expect(onCancel).toHaveBeenCalled();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('Scrolls long lists to keep the focused field visible', async () => {
    const manyResources: ParameterListResource[] = Array.from({ length: 8 }, (_, i) => ({
      id: `alias.alias${i}`,
      config: { type: 'alias', name: `alias${i}`, value: `value${i}` },
      fields: [{ path: ['alias'], type: 'string' }],
    }));
    const { stdin, lastFrame } = await setup({ resources: manyResources, maxVisibleLines: 8 });

    expect(lastFrame()).toMatch(/↓ \d+ more lines/);
    expect(lastFrame()).not.toContain('alias.alias5');

    await type(stdin, KEYS.down, KEYS.down, KEYS.down, KEYS.down, KEYS.down);
    expect(lastFrame()).toContain('alias.alias5');
    expect(lastFrame()).toMatch(/↑ \d+ more lines/);
  });

  it('Fits the terminal: the title, the form and the key hints, also with the help panel', async () => {
    const manyResources: ParameterListResource[] = Array.from({ length: 8 }, (_, i) => ({
      id: `alias.alias${i}`,
      config: { type: 'alias', name: `alias${i}`, value: `value${i}` },
      fields: [{ path: ['alias'], type: 'string', description: 'A long description of the alias that wraps over several lines in the help panel on the right of the form, so it is taller than the form itself.' }],
    }));

    for (const columns of [80, 120]) {
      // eslint-disable-next-line no-await-in-loop
      const { lastFrame, unmount } = await setup({ columns, maxVisibleLines: undefined, resources: manyResources, rows: 14, subtitle: 'Only for this run' });
      const frame = lastFrame()!;
      // The reporter's top margin takes one more row
      expect(frame.split('\n').length, `${columns} columns`).toBeLessThanOrEqual(13);
      expect(frame).toContain('Missing values');
      expect(frame).toMatch(/↓ \d+ more lines/);
      expect(frame).toMatch(/↑↓ move/);
      unmount();
    }
  });

  it('Pre-fills initial values that can be kept or edited', async () => {
    const { stdin, lastFrame, onSubmit } = await setup({
      resources: [{
        id: 'git-repository',
        config: { type: 'git-repository' },
        fields: [
          { path: ['repository'], type: 'string', initialValue: 'git@github.com:org/repo.git' },
          { path: ['directory'], type: 'string', initialValue: '~/work' },
        ],
      }],
    });

    expect(lastFrame()).toContain('git@github.com:org/repo.git');

    // Keep the first value, edit the second
    await type(stdin, KEYS.enter, KEYS.backspace, KEYS.backspace, KEYS.backspace, KEYS.backspace, 'code', KEYS.enter, KEYS.enter);
    expect(onSubmit).toHaveBeenCalledWith(['git@github.com:org/repo.git', '~/code']);
  });
  it('shows why a resource that was added automatically is in the list', async () => {
    const { lastFrame } = await setup({
      resources: [{
        id: 'homebrew',
        config: { type: 'homebrew' },
        requiredBy: ['cursor', 'ollama'],
        fields: [{ path: ['directory'], type: 'string' }],
      }],
    });

    const lines = lastFrame()!.split('\n');
    const header = lines.findIndex((l) => /homebrew\s+1 value needed/.test(l));
    expect(lines[header + 1]).toContain('Added automatically · required by cursor, ollama');
  });

  it('shows no reason for resources declared in the config', async () => {
    const { lastFrame } = await setup();
    expect(lastFrame()).not.toContain('Added automatically');
  });

  it('edits at the cursor', async () => {
    const { stdin, onSubmit } = await setup({
      resources: [{ id: 'alias', config: { type: 'alias' }, fields: [{ path: ['value'], type: 'string', initialValue: 'gt status' }] }],
    });

    await type(stdin, ...Array.from({ length: 8 }, () => KEYS.left), 'i', KEYS.enter, KEYS.enter);
    expect(onSubmit).toHaveBeenCalledWith(['git status']);
  });

  it('lets optional values be left empty', async () => {
    const { stdin, lastFrame, onSubmit } = await setup({
      resources: [{
        id: 'homebrew',
        config: { type: 'homebrew' },
        fields: [
          { path: ['formulae'], type: 'array', itemsType: 'string', optional: true },
          { path: ['casks'], type: 'array', itemsType: 'string', optional: true },
        ],
      }],
    });

    expect(lastFrame()).not.toContain('value needed');
    expect(lastFrame()).toContain('optional · ');
    expect(lastFrame()).toContain('Enter to skip');
    expect(lineContaining(lastFrame()!, 'Casks')).toMatch(/Casks\s+·$/);

    await type(stdin, KEYS.enter, KEYS.enter, KEYS.enter);
    expect(onSubmit).toHaveBeenCalledWith(['', '']);
  });

  it('marks required fields with a * after the label and explains it in the header', async () => {
    const { stdin, lastFrame, onSubmit } = await setup({
      resources: [
        {
          id: 'git-repository',
          config: { type: 'git-repository' },
          fields: [
            { path: ['repository'], type: 'string' },
            { path: ['directory'], type: 'string', optional: true },
          ],
        },
        {
          id: 'homebrew',
          config: { type: 'homebrew' },
          fields: [{ path: ['formulae'], type: 'array', itemsType: 'string', optional: true }],
        },
      ],
    });

    // Only the resource with a required field has the legend
    expect(lineContaining(lastFrame()!, 'git-repository')).toMatch(/git-repository\s+1 value needed\s+\* required$/);
    expect(lineContaining(lastFrame()!, 'homebrew')).not.toContain('*');
    // The * follows the label of required fields only, and the labels stay aligned
    expect(lineContaining(lastFrame()!, 'Repository')).toMatch(/Repository \*/);
    expect(lineContaining(lastFrame()!, 'Directory')).toMatch(/Directory {5}·$/);
    expect(lineContaining(lastFrame()!, 'Formulae')).not.toContain('*');

    // Submitting without it still shows the error
    await type(stdin, KEYS.down, KEYS.down, KEYS.down, KEYS.enter);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(lastFrame()).toContain('A value is required');
  });

    it('says a field is optional next to its name in the panel', async () => {
    const { lastFrame } = await setup({
      columns: 100,
      resources: [{
        id: 'homebrew',
        config: { type: 'homebrew' },
        fields: [{ path: ['formulae'], type: 'array', itemsType: 'string', optional: true }],
      }],
    });

    expect(lineContaining(lastFrame()!, 'optional')).toMatch(/Formulae\s+optional/);
    expect(lastFrame()).not.toContain('optional,');
  });

  describe('suggestions', () => {
    const homebrew: ParameterListResource[] = [{
      id: 'homebrew',
      config: { type: 'homebrew' },
      fields: [
        { path: ['formulae'], type: 'array', itemsType: 'string', optional: true, completions: { resourceType: 'homebrew', parameter: 'formulae' } },
        { path: ['taps'], type: 'array', itemsType: 'string', optional: true },
      ],
    }];
    const values = ['ripgrep', 'ripgrep-all', 'ripsecrets', 'git', 'jq'];
    const suggest = vi.fn(async (_field: unknown, query: string) => values.filter((v) => v.startsWith(query)));
    const wait = () => new Promise((resolve) => setTimeout(resolve, 250));
    // Suggestions are looked up after each keystroke: slower machines (Windows runners) need more than one wait
    const until = async (check: () => boolean, timeoutMs = 5000) => {
      const end = Date.now() + timeoutMs;
      while (!check() && Date.now() < end) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    };

    it('shows suggestions for the item being typed and puts the marked one in the field with Tab', async () => {
      const { stdin, lastFrame, onSubmit } = await setup({ resources: homebrew, suggest });

      await type(stdin, 'git rip');
      await wait();
      const lines = lastFrame()!.split('\n');
      const field = lines.findIndex((l) => l.includes('Formulae'));
      expect(lines[field + 1]).toContain('ripgrep  ripgrep-all  ripsecrets');
      // Items already in the list are not suggested again
      expect(lines[field + 1]).not.toContain('git');
      expect(lines[field + 2]).toContain('Tab complete · ←→ choose');
      expect(lines[field + 2]).not.toContain('Enter pick');
      expect(lastFrame()).toContain('enter next');
      expect(suggest).toHaveBeenLastCalledWith(expect.anything(), 'rip', expect.anything(), expect.anything());

      // Tab takes the first one, which isn't a folder: the row closes
      await type(stdin, KEYS.tab);
      await wait();
      expect(lineContaining(lastFrame()!, 'Formulae')).toContain('git ripgrep');
      expect(lineContaining(lastFrame()!, 'Formulae')).not.toContain('ripgrep-all');
      expect(lastFrame()).not.toContain('Tab complete');
      expect(suggest).toHaveBeenLastCalledWith(expect.anything(), 'rip', expect.anything(), expect.anything());

      await type(stdin, KEYS.enter, KEYS.enter, KEYS.enter);
      expect(onSubmit).toHaveBeenCalledWith(['git ripgrep', '']);
    });

    it('offers the allowed values of a list and checks every item', async () => {
      const modifierKeys: ParameterListResource[] = [{
        id: 'modifier-keys',
        config: { type: 'modifier-keys' },
        fields: [{ path: ['swap'], type: 'array', itemsType: 'string', optional: true, enum: ['command-control', 'option-command', 'option-control'] }],
      }];
      const { stdin, lastFrame, onSubmit } = await setup({ resources: modifierKeys });

      await wait();
      let lines = lastFrame()!.split('\n');
      let field = lines.findIndex((l) => l.includes('Swap'));
      expect(lines[field + 1]).toContain('command-control  option-command  option-control');

      await type(stdin, 'option-command o');
      await wait();
      lines = lastFrame()!.split('\n');
      field = lines.findIndex((l) => l.includes('Swap'));
      // Values already in the list are left out
      expect(lines[field + 1]).toContain('option-control');
      expect(lines[field + 1]).not.toContain('option-command');

      await type(stdin, 'ops', KEYS.enter);
      expect(lastFrame()).toContain('"oops" isn\'t allowed');

      await type(stdin, KEYS.backspace, KEYS.backspace, KEYS.backspace);
      await wait();
      await type(stdin, KEYS.tab, KEYS.enter, KEYS.enter);
      expect(onSubmit).toHaveBeenCalledWith(['option-command option-control']);
    });

    it('shows a spinner while the suggestions are looked up', async () => {
      let resolve!: (items: string[]) => void;
      const slow = vi.fn(() => new Promise<string[]>((r) => { resolve = r; }));
      const { stdin, lastFrame } = await setup({ resources: homebrew, suggest: slow });

      await type(stdin, 'rip');
      expect(lineAfter(lastFrame()!, 'Formulae')).toContain('Looking up suggestions…');
      await wait();
      resolve(['ripgrep']);
      await until(() => (lineAfter(lastFrame()!, 'Formulae') ?? '').includes('ripgrep'));
      expect(lineAfter(lastFrame()!, 'Formulae')).toContain('ripgrep');
      expect(lastFrame()).not.toContain('Looking up suggestions…');

      // Typing looks them up again
      await type(stdin, 'g');
      expect(lineAfter(lastFrame()!, 'Formulae')).toContain('Looking up suggestions…');
    });

    it('shows no suggestions for fields without completions or when the lookup fails', async () => {
      const failing = vi.fn(async () => {
        throw new Error('offline');
      });
      const { stdin, lastFrame } = await setup({ resources: homebrew, suggest: failing });

      await type(stdin, 'rip');
      await wait();
      expect(lastFrame()).not.toContain('Tab complete');
      expect(lastFrame()).not.toContain('Looking up suggestions…');

      await type(stdin, KEYS.down, 'x');
      await wait();
      expect(failing).toHaveBeenCalledTimes(1);
    });

    it('keeps the value typed in the suggestions when it is one', async () => {
      const { stdin, lastFrame } = await setup({ resources: homebrew, suggest });

      await type(stdin, 'jq');
      await wait();
      const lines = lastFrame()!.split('\n');
      expect(lines[lines.findIndex((l) => l.includes('Formulae')) + 1]).toContain('jq');
    });

    it('pages through the suggestions with ←/→ and says how many there are on each side', async () => {
      const many = Array.from({ length: 20 }, (_, i) => `formula-${String(i).padStart(2, '0')}`);
      const { stdin, lastFrame, onSubmit } = await setup({ resources: homebrew, suggest: async () => many });

      await type(stdin, 'formula-');
      await wait();
      const row = () => lineAfter(lastFrame()!, 'Formulae')!;
      const first = row().match(/formula-\d\d/g)!;
      expect(first[0]).toBe('formula-00');
      expect(first.length).toBeLessThan(many.length);
      expect(row()).toContain(`${many.length - first.length} more ›`);
      expect(row()).not.toContain('‹');

      // → past the last one shown moves on to the next page
      for (let i = 0; i < first.length; i++) {
        // eslint-disable-next-line no-await-in-loop
        await type(stdin, KEYS.right);
      }

      const second = row().match(/formula-\d\d/g)!;
      expect(second[0]).toBe(`formula-${String(first.length).padStart(2, '0')}`);
      expect(row()).toContain(`‹ ${first.length}`);
      // Moving the mark doesn't change the value
      expect(lineContaining(lastFrame()!, 'Formulae')).toMatch(/formula-$/);

      // ← goes back to the previous page
      await type(stdin, KEYS.left);
      expect(row().match(/formula-\d\d/g)).toEqual(first);

      await type(stdin, KEYS.tab, KEYS.enter, KEYS.enter, KEYS.enter);
      expect(onSubmit).toHaveBeenCalledWith([first.at(-1), '']);
    });

    describe('the marked suggestion', () => {
      // Folders on a pretend machine, the way the plugin suggests paths: what's under the folder typed, folders end with /
      const tree: Record<string, string[]> = {
        '~/': ['~/code/', '~/docs/', '~/projects/', '~/notes.txt'],
        '~/code/': ['~/code/api/', '~/code/web/'],
        '~/code/api/': ['~/code/api/src/', '~/code/api/test/'],
        '~/projects/': ['~/projects/codify/'],
        '~/projects/codify/': ['~/projects/codify/src/', '~/projects/codify/test/'],
        '/': ['/etc/', '/usr/'],
      };
      const suggestPaths = vi.fn(async (_field: unknown, query: string) => {
        const folder = query.slice(0, query.lastIndexOf('/') + 1);
        return (tree[folder] ?? []).filter((item) => item.startsWith(query));
      });
      const completions = { resourceType: 'git-repository', parameter: 'directory' };
      const directory: ParameterListResource[] = [{
        id: 'git-repository',
        config: { type: 'git-repository' },
        fields: [
          { path: ['directory'], type: 'string', isPath: true, completions },
          { path: ['remote'], type: 'string', optional: true },
        ],
      }];

      afterEach(() => {
        suggestPaths.mockClear();
      });

      it('takes a folder with Tab and shows what is in it, so Tab keeps going down', async () => {
        const { stdin, lastFrame } = await setup({ resources: directory, suggest: suggestPaths });

        await type(stdin, '~/pro');
        await until(() => (lineAfter(lastFrame()!, 'Directory') ?? '').includes('~/projects/'));
        expect(lineAfter(lastFrame()!, 'Directory')).toContain('~/projects/');

        await type(stdin, KEYS.tab);
        expect(lineContaining(lastFrame()!, 'Directory')).toContain('~/projects/');
        await wait();
        expect(suggestPaths).toHaveBeenLastCalledWith(expect.anything(), '~/projects/', expect.anything(), expect.anything());
        expect(lineAfter(lastFrame()!, 'Directory')).toContain('~/projects/codify/');

        await type(stdin, KEYS.tab);
        await wait();
        expect(lineContaining(lastFrame()!, 'Directory')).toContain('~/projects/codify/');
        expect(lineAfter(lastFrame()!, 'Directory')).toContain('~/projects/codify/src/  ~/projects/codify/test/');
      });

      it('closes the row after taking something that is not a folder, until the value is edited', async () => {
        const { stdin, lastFrame } = await setup({ resources: directory, suggest: suggestPaths });

        await type(stdin, '~/n');
        await wait();
        const calls = suggestPaths.mock.calls.length;
        await type(stdin, KEYS.tab);
        await wait();
        expect(lineContaining(lastFrame()!, 'Directory')).toContain('~/notes.txt');
        expect(lastFrame()).not.toContain('Tab complete');
        expect(suggestPaths).toHaveBeenCalledTimes(calls);

        await type(stdin, KEYS.backspace);
        await wait();
        expect(suggestPaths).toHaveBeenLastCalledWith(expect.anything(), '~/notes.tx', expect.anything(), expect.anything());
      });

      it('marks the first suggestion again when typing', async () => {
        const { stdin, lastFrame } = await setup({ resources: homebrew, suggest });

        await type(stdin, 'rip');
        await wait();
        await type(stdin, KEYS.right, KEYS.right);
        expect(lastFrame()).toContain('Enter pick');

        await type(stdin, 'g');
        expect(lastFrame()).not.toContain('Enter pick');
        await wait();
        await type(stdin, KEYS.tab);
        expect(lineContaining(lastFrame()!, 'Formulae')).toMatch(/ripgrep$/);
      });

      it('moves the mark with → and ← at the end of the value and the cursor elsewhere', async () => {
        const { stdin, lastFrame } = await setup({ resources: homebrew, suggest });

        await type(stdin, 'git rip');
        await wait();
        await type(stdin, KEYS.right, KEYS.right);
        // The value stays as typed, the hints say Enter picks
        expect(lineContaining(lastFrame()!, 'Formulae')).toMatch(/git rip$/);
        expect(lastFrame()).toContain('Tab complete · ←→ choose · Enter pick');
        expect(lastFrame()).toContain('enter pick');
        // The last one stays marked
        await type(stdin, KEYS.right);
        await type(stdin, KEYS.left);
        await type(stdin, KEYS.tab);
        expect(lineContaining(lastFrame()!, 'Formulae')).toContain('git ripgrep-all');

        // Mid-text the arrows move the cursor
        await type(stdin, KEYS.backspace, KEYS.backspace, KEYS.backspace, KEYS.backspace);
        await wait();
        await type(stdin, KEYS.left, KEYS.left, KEYS.right, 'x');
        expect(lineContaining(lastFrame()!, 'Formulae')).toMatch(/git ripgrexp$/);
      });

      it('moves the cursor with ← from the first suggestion', async () => {
        const { stdin, lastFrame } = await setup({ resources: homebrew, suggest });

        await type(stdin, 'git rip');
        await wait();
        await type(stdin, KEYS.right, KEYS.left, KEYS.left);
        expect(lastFrame()).not.toContain('Enter pick');
        await type(stdin, 'x');
        expect(lineContaining(lastFrame()!, 'Formulae')).toContain('git rixp');
      });

      it('takes the chosen suggestion with Enter after the arrows and stays, and a folder shows what is in it', async () => {
        const { stdin, lastFrame, onSubmit } = await setup({ resources: directory, suggest: suggestPaths });

        await type(stdin, '~/');
        await wait();
        await type(stdin, KEYS.right);
        expect(lineContaining(lastFrame()!, 'Directory')).toMatch(/~\/$/);

        await type(stdin, KEYS.enter);
        await wait();
        expect(lineContaining(lastFrame()!, 'Directory')).toContain('~/docs/');
        expect(lineContaining(lastFrame()!, 'Remote')).not.toContain('›');
        expect(suggestPaths).toHaveBeenLastCalledWith(expect.anything(), '~/docs/', expect.anything(), expect.anything());

        await type(stdin, KEYS.backspace, KEYS.backspace, KEYS.backspace, KEYS.backspace, KEYS.backspace, 'code/');
        await wait();
        await type(stdin, KEYS.right, KEYS.enter);
        await wait();
        expect(lineContaining(lastFrame()!, 'Directory')).toContain('~/code/web/');
        expect(onSubmit).not.toHaveBeenCalled();
        expect(lastFrame()).not.toContain('Enter pick');

        // Without the arrows Enter keeps the value and goes on; the folder is saved without its /
        await type(stdin, KEYS.enter, KEYS.enter, KEYS.enter);
        expect(onSubmit).toHaveBeenCalledWith(['~/code/web', '']);
      });

      it('keeps what was typed when Enter is pressed without the arrows', async () => {
        const apps: ParameterListResource[] = [{
          id: 'app',
          config: { type: 'app' },
          fields: [
            { path: ['name'], type: 'string', completions: { resourceType: 'app', parameter: 'name' } },
            { path: ['other'], type: 'string', optional: true },
          ],
        }];
        const { stdin, lastFrame, onSubmit } = await setup({ resources: apps, suggest: async () => ['my-application'] });

        await type(stdin, 'my-app');
        await until(() => (lineAfter(lastFrame()!, 'Name') ?? '').includes('my-application'));
        expect(lineAfter(lastFrame()!, 'Name')).toContain('my-application');
        await type(stdin, KEYS.enter, KEYS.enter, KEYS.enter);
        expect(onSubmit).toHaveBeenCalledWith(['my-app', '']);
      });

      it('drops the trailing / of a path field when it is left and on submit, but not of other fields', async () => {
        const resources: ParameterListResource[] = [{
          id: 'paths',
          config: { type: 'paths' },
          fields: [
            { path: ['dir'], type: 'string', isPath: true },
            { path: ['home'], type: 'string', isPath: true },
            { path: ['root'], type: 'string', isPath: true },
            { path: ['dirs'], type: 'array', itemsType: 'string', isPath: true },
            { path: ['url'], type: 'string' },
          ],
        }];
        const { stdin, lastFrame, onSubmit } = await setup({ resources });

        await type(stdin, '~/code/', KEYS.down);
        expect(lineContaining(lastFrame()!, 'Dir')).toMatch(/~\/code$/);
        await type(stdin, '~/', KEYS.down, '/', KEYS.down, '~/a/ "/b c/" /', KEYS.down, 'https://x.dev/', KEYS.down);
        expect(lineContaining(lastFrame()!, 'Home')).toMatch(/Home \*\s+~$/);

        await type(stdin, KEYS.enter);
        expect(onSubmit).toHaveBeenCalledWith(['~/code', '~', '/', '~/a "/b c" /', 'https://x.dev/']);
      });

      it('drops the trailing / of a path on submit even without leaving the field', async () => {
        const { stdin, onSubmit } = await setup({
          resources: [{ id: 'paths', config: { type: 'paths' }, fields: [{ path: ['dir'], type: 'string', isPath: true }] }],
        });

        // Enter goes to Submit (leaving the field), the next one submits
        await type(stdin, '/usr/local/', KEYS.enter, KEYS.enter);
        expect(onSubmit).toHaveBeenCalledWith(['/usr/local']);
      });
    });
  });

  it('splits suggestions into pages that fit on a row', () => {
    const items = (pages: Array<Array<{ item: string }>>) => pages.map((page) => page.map(({ item }) => item));
    // Everything fits: one page, no room kept for the counts
    expect(items(pageSuggestions(['aaaa', 'bbbb'], 10))).toEqual([['aaaa', 'bbbb']]);
    // Room is kept for "‹ 5  " and "5 more ›" (13 columns)
    const pages = pageSuggestions(['aaaa', 'bbbb', 'cccc', 'dddd', 'eeee'], 25);
    expect(items(pages)).toEqual([['aaaa', 'bbbb'], ['cccc', 'dddd'], ['eeee']]);
    expect(pages[1][0].idx).toBe(2);
    // A suggestion longer than a row gets a page of its own
    expect(items(pageSuggestions(['a-very-long-formula-name', 'jq'], 12))).toEqual([['a-very-long-formula-name'], ['jq']]);
  });
});

function lineAfter(frame: string, text: string): string {
  const lines = frame.split('\n');
  return lines[lines.findIndex((l) => l.includes(text)) + 1] ?? '';
}

describe('ParameterList groups', () => {
  afterEach(() => {
    cleanup();
  });

  const aliases: ParameterListResource = {
    id: 'aliases',
    config: { type: 'aliases' },
    fields: [{
      path: ['aliases'],
      type: 'array',
      itemsType: 'object',
      optional: true,
      form: {
        kind: 'list',
        itemLabel: 'Alias',
        fields: [
          { key: 'alias', label: 'Alias', type: 'string', required: true },
          { key: 'value', label: 'Value', type: 'string', required: true },
        ],
      },
    }],
  };

  const dock: ParameterListResource = {
    id: 'macos-settings',
    config: { type: 'macos-settings' },
    fields: [{
      path: ['dock'],
      type: 'object',
      optional: true,
      form: {
        kind: 'object',
        fields: [
          { key: 'position', label: 'Position', type: 'string', enum: ['left', 'bottom', 'right'], required: false },
          { key: 'autohide', label: 'Autohide', type: 'boolean', required: false },
        ],
      },
    }],
  };

  it('Marks the required keys of list items, and explains the * when a resource has one', async () => {
    const { lastFrame, stdin } = await setup({ resources: [aliases, dock] });
    expect(lineContaining(lastFrame()!, 'aliases')).toContain('* required');
    expect(lineContaining(lastFrame()!, 'macos-settings')).not.toContain('*');
    // The list itself is optional
    expect(lineContaining(lastFrame()!, 'Aliases')).not.toContain('*');

    // Keys that aren't required aren't marked
    await type(stdin, KEYS.down, KEYS.enter);
    expect(lineContaining(lastFrame()!, 'Position')).not.toContain('*');
    expect(lineContaining(lastFrame()!, 'Autohide')).not.toContain('*');

    await type(stdin, KEYS.up, KEYS.up, KEYS.enter);
    expect(lastFrame()).toMatch(/Alias \*/);
    expect(lastFrame()).toMatch(/Value \*/);
  });

    it('Adds list items with the add row and finishes the list on an empty item', async () => {
    const { lastFrame, stdin, onSubmit } = await setup({ resources: [aliases] });
    expect(lastFrame()).toContain('+ Add alias');

    await type(stdin, KEYS.enter, 'll', KEYS.enter, 'ls -l', KEYS.enter);
    expect(lastFrame()).toContain('Alias 1');
    // Back on the add row: a second item, left empty, finishes the list and goes to Submit
    await type(stdin, KEYS.enter);
    expect(lastFrame()).toContain('Alias 2');
    await type(stdin, KEYS.enter);
    expect(lastFrame()).not.toContain('Alias 2');
    await type(stdin, KEYS.enter);

    expect(onSubmit).toHaveBeenCalledWith([JSON.stringify([{ alias: 'll', value: 'ls -l' }])]);
  });

  it('Asks for the required keys of an item once it has a value', async () => {
    const { lastFrame, stdin, onSubmit } = await setup({ resources: [aliases] });

    await type(stdin, KEYS.enter, 'll', KEYS.down, KEYS.down);
    // Leaving a half filled item keeps it: submitting from the add row is refused until it is complete
    await type(stdin, KEYS.up, KEYS.up, KEYS.up);
    expect(lastFrame()).toContain('Alias 1');
    await type(stdin, KEYS.down, KEYS.down, KEYS.down, KEYS.enter, KEYS.enter);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('Removes an item when every key is cleared', async () => {
    const { lastFrame, stdin, onSubmit } = await setup({ resources: [aliases, dock] });

    await type(stdin, KEYS.enter, 'x', KEYS.backspace, KEYS.down, KEYS.down);
    expect(lastFrame()).not.toContain('Alias 1');
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('Opens an object group with Enter and offers the allowed values', async () => {
    const { lastFrame, stdin, onSubmit } = await setup({ resources: [dock] });
    expect(lastFrame()).toMatch(/Dock\s+▸ ·/);
    expect(lastFrame()).not.toContain('Position');

    await type(stdin, KEYS.enter);
    expect(lastFrame()).toContain('Position');
    // Allowed values are suggestions
    expect(lastFrame()).toMatch(/left\s+bottom\s+right/);
    // → chooses the next value and Enter takes it, staying on the field; the next Enter goes on
    await type(stdin, KEYS.right, KEYS.enter, KEYS.enter, 'yes', KEYS.enter, KEYS.enter);

    expect(onSubmit).toHaveBeenCalledWith([JSON.stringify({ position: 'bottom', autohide: true })]);
  });

  it('Shows what was set in a closed group', async () => {
    const { lastFrame, stdin } = await setup({ resources: [dock] });

    await type(stdin, KEYS.enter, 'left', KEYS.up, KEYS.enter);
    expect(lastFrame()).toMatch(/Dock\s+▸ Position left/);
  });

  it('Returns an empty value for groups left empty', async () => {
    const { stdin, onSubmit } = await setup({ resources: [dock] });

    await type(stdin, KEYS.enter, KEYS.enter, KEYS.enter, KEYS.enter);
    expect(onSubmit).toHaveBeenCalledWith(['']);
  });

  it('Closes the group the focus is in with Esc', async () => {
    const { stdin, lastFrame, onCancel } = await setup({ resources: [dock] });

    await type(stdin, KEYS.enter, 'left', KEYS.down);
    expect(lastFrame()).toContain('esc back');
    await type(stdin, KEYS.escape);
    expect(lastFrame()).not.toContain('Autohide');
    expect(lineContaining(lastFrame()!, 'Dock')).toMatch(/^❯.*▸ Position left/);
    // Nothing left to close: Esc does nothing
    await type(stdin, KEYS.escape);
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('Keeps the other optional values under a collapsed More options row that → opens and Enter from a field skips', async () => {
    const homebrew: ParameterListResource[] = [{
      id: 'homebrew',
      config: { type: 'homebrew' },
      fields: [
        { path: ['formulae'], type: 'array', itemsType: 'string', optional: true },
        { path: ['directory'], type: 'string', optional: true, more: true },
        { path: ['skipAlreadyInstalledCasks'], type: 'boolean', optional: true, more: true, placeholder: 'yes' },
      ],
    }];

    // Enter from the last field goes to Submit: the collapsed row isn't a field
    const quick = await setup({ resources: homebrew });
    expect(quick.lastFrame()).toContain('▸ More options (2)');
    expect(quick.lastFrame()).not.toContain('Directory');
    await type(quick.stdin, 'git', KEYS.enter, KEYS.enter);
    expect(quick.onSubmit).toHaveBeenCalledWith(['git', '', '']);
    cleanup();

    // ↓ reaches it, → opens it and goes to its first field. Defaults are shown in empty values.
    const { stdin, lastFrame, onSubmit } = await setup({ resources: homebrew });
    await type(stdin, KEYS.down, KEYS.right);
    expect(lastFrame()).toContain('▾ More options (2)');
    expect(lastFrame()).toMatch(/Skip already installed casks\s+yes \(default\)/);
    expect(lineContaining(lastFrame()!, 'Directory')).toMatch(/^[❯>]/);
    await type(stdin, '/opt', KEYS.enter, 'no', KEYS.enter, KEYS.enter);
    expect(onSubmit).toHaveBeenCalledWith(['', '/opt', 'no']);
  });

  it('Opens More options with Enter on the row and closes them with Esc', async () => {
    const { stdin, lastFrame } = await setup({
      resources: [{
        id: 'homebrew',
        config: { type: 'homebrew' },
        fields: [
          { path: ['formulae'], type: 'array', itemsType: 'string', optional: true },
          { path: ['directory'], type: 'string', optional: true, more: true },
        ],
      }],
    });

    await type(stdin, KEYS.down, KEYS.enter);
    expect(lastFrame()).toContain('▾ More options (1)');
    expect(lineContaining(lastFrame()!, 'Directory')).toMatch(/^❯/);

    await type(stdin, '/opt', KEYS.escape);
    expect(lastFrame()).toMatch(/▸ More options \(1\)\s+1 set/);
    expect(lineContaining(lastFrame()!, 'More options')).toMatch(/^❯/);
  });

  it('Says how many more options were set once they are hidden again', async () => {
    const { stdin, lastFrame } = await setup({
      resources: [{
        id: 'homebrew',
        config: { type: 'homebrew' },
        fields: [
          { path: ['formulae'], type: 'array', itemsType: 'string', optional: true },
          { path: ['directory'], type: 'string', optional: true, more: true },
        ],
      }],
    });
    await type(stdin, KEYS.down, ' ', '/opt', KEYS.up, KEYS.left);
    expect(lastFrame()).toMatch(/▸ More options \(1\)\s+1 set/);
  });

  it('Starts on Submit for a resource that only has More options', async () => {
    const { stdin, lastFrame, onSubmit } = await setup({
      resources: [{ id: 'docker', config: { type: 'docker' }, fields: [{ path: ['directory'], type: 'string', optional: true, more: true }] }],
    });
    expect(lineContaining(lastFrame()!, 'Submit')).toMatch(/^[❯>]/);
    await type(stdin, KEYS.enter);
    expect(onSubmit).toHaveBeenCalledWith(['']);
  });

  it('Checks key=value input', async () => {
    const env: ParameterListResource = {
      id: 'env',
      config: { type: 'env' },
      fields: [{ path: ['vars'], type: 'object', form: { kind: 'keyValue', valueType: 'string' } }],
    };
    const { lastFrame, stdin, onSubmit } = await setup({ resources: [env] });

    await type(stdin, 'FOO', KEYS.enter);
    expect(lastFrame()).toContain('Enter KEY=value pairs separated by spaces');
    expect(onSubmit).not.toHaveBeenCalled();

    await type(stdin, '=1 BAR="a b"', KEYS.enter, KEYS.enter);
    expect(onSubmit).toHaveBeenCalledWith(['FOO=1 BAR="a b"']);
  });
});
