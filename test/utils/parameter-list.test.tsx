import { Console } from 'node:console';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ParameterList, ParameterListResource } from '../../src/ui/components/parameter-list/parameter-list.js';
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
  backspace: '\u007F',
  left: '\u001B[D',
  tab: '\t',
  shiftTab: '\u001B[Z',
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
    <ParameterList maxVisibleLines={100} onCancel={onCancel} onSubmit={onSubmit} resources={resources} title="Missing values" {...overrides} />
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
    expect(frame).toContain('git-repositories.work · 1 value needed');
    // Existing values are shown with readable labels, without JSON syntax
    expect(lineContaining(frame, 'Parent directory')).toMatch(/Parent directory\s+~\/work$/);
    expect(frame).not.toContain('"parentDirectory"');
    expect(lineContaining(frame, 'Repositories')).toMatch(/❯/);

    // Missing nested values are shown under their parent's label
    expect(lineContaining(frame, 'Host ')).toMatch(/Host\s+github\.com/);
    expect(lineContaining(frame, 'Port')).toContain('___');

    // Existing sensitive values are masked
    expect(lineContaining(frame, 'AWS access key ID')).toContain('********');
    expect(frame).not.toContain('AKIA-existing');
  });

  it('Shows the description and an example for the focused field only', async () => {
    const { stdin, lastFrame } = await setup();

    expect(lastFrame()).toContain('Remote repository URLs to clone.');
    expect(lastFrame()).toContain('Separate items with spaces');
    expect(lastFrame()).not.toContain('Enter a number');

    await type(stdin, KEYS.down);
    expect(lastFrame()).not.toContain('Remote repository URLs to clone.');
    expect(lastFrame()).toContain('Enter a number');

    await type(stdin, KEYS.down);
    expect(lastFrame()).toContain('Enter text · hidden as you type');
  });

  it('Moves with up / down, types into the focused field and submits from the last field', async () => {
    const { stdin, lastFrame, onSubmit } = await setup();

    await type(stdin, 'a b', KEYS.enter, '22', KEYS.enter, 'secret');
    expect(lineContaining(lastFrame()!, 'Repositories')).toContain('a b');
    // Sensitive values are masked
    expect(lineContaining(lastFrame()!, 'AWS secret access key')).toMatch(/key\s+\*{6}/);
    expect(lineContaining(lastFrame()!, 'AWS secret access key')).not.toMatch(/key\s+secret/);

    await type(stdin, KEYS.up, KEYS.up, 'x', KEYS.backspace, KEYS.down, KEYS.down, KEYS.enter);

    expect(onSubmit).toHaveBeenCalledWith(['a b', '22', 'secret']);
  });

  it('Requires a value before moving on with Enter', async () => {
    const { stdin, lastFrame, onSubmit } = await setup();

    await type(stdin, KEYS.enter);
    expect(lastFrame()).toContain('A value is required');
    // The description stays visible next to the error
    expect(lastFrame()).toContain('Remote repository URLs to clone.');

    // Up / down still move freely
    await type(stdin, KEYS.down, '1', KEYS.down, 's', KEYS.enter);
    expect(onSubmit).not.toHaveBeenCalled();
    // Jumped back to the first empty field
    expect(lineContaining(lastFrame()!, 'Repositories')).toMatch(/❯/);
  });

  it('Validates numbers', async () => {
    const { stdin, lastFrame } = await setup();

    await type(stdin, KEYS.down, 'abc', KEYS.enter);
    expect(lastFrame()).toContain('Must be a number');
  });

  it('Cancels with Esc', async () => {
    const { stdin, onCancel, onSubmit } = await setup();

    await type(stdin, KEYS.escape);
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
    await type(stdin, KEYS.enter, KEYS.backspace, KEYS.backspace, KEYS.backspace, KEYS.backspace, 'code', KEYS.enter);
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
    const header = lines.findIndex((l) => l.includes('homebrew · 1 value needed'));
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

    await type(stdin, ...Array.from({ length: 8 }, () => KEYS.left), 'i', KEYS.enter);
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

    expect(lastFrame()).toContain('homebrew · 2 optional');
    expect(lastFrame()).toContain('optional, Enter to skip');
    expect(lineContaining(lastFrame()!, 'Casks')).toContain('(optional)');

    await type(stdin, KEYS.enter, KEYS.enter);
    expect(onSubmit).toHaveBeenCalledWith(['', '']);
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

    it('shows suggestions for the item being typed and puts them in the field with Tab', async () => {
      const { stdin, lastFrame, onSubmit } = await setup({ resources: homebrew, suggest });

      await type(stdin, 'git rip');
      await wait();
      const lines = lastFrame()!.split('\n');
      const field = lines.findIndex((l) => l.includes('Formulae'));
      expect(lines[field + 1]).toContain('ripgrep  ripgrep-all  ripsecrets');
      // Items already in the list are not suggested again
      expect(lines[field + 1]).not.toContain('git');
      expect(lastFrame()).toContain('Tab for a suggestion');
      expect(suggest).toHaveBeenLastCalledWith(expect.anything(), 'rip', expect.anything());

      await type(stdin, KEYS.tab, KEYS.tab);
      expect(lineContaining(lastFrame()!, 'Formulae')).toContain('git ripgrep-all');
      await type(stdin, KEYS.shiftTab);
      expect(lineContaining(lastFrame()!, 'Formulae')).toContain('git ripgrep');
      expect(lineContaining(lastFrame()!, 'Formulae')).not.toContain('ripgrep-all');

      await type(stdin, KEYS.enter, KEYS.enter);
      expect(onSubmit).toHaveBeenCalledWith(['git ripgrep', '']);
    });

    it('shows no suggestions for fields without completions or when the lookup fails', async () => {
      const failing = vi.fn(async () => {
        throw new Error('offline');
      });
      const { stdin, lastFrame } = await setup({ resources: homebrew, suggest: failing });

      await type(stdin, 'rip');
      await wait();
      expect(lastFrame()).not.toContain('Tab for a suggestion');

      await type(stdin, KEYS.down, 'x');
      await wait();
      expect(failing).toHaveBeenCalledTimes(1);
    });
  });
});
