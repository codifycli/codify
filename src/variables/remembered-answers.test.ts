import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { VariableConfig } from '../entities/variable-config.js';
import { REMEMBER_FOR_MS, RememberedAnswers } from './remembered-answers.js';
import { VariablePromptRequest, VariableResolver, VariableScope } from './variable-resolver.js';

const variable = (config: Record<string, unknown>) => new VariableConfig({ type: 'variable', ...config } as never);

describe('RememberedAnswers', () => {
  let dir: string;
  let file: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codify-answers-'));
    file = path.join(dir, 'nested', 'variable-answers.json');
  });

  afterEach(async () => {
    await fs.rm(dir, { force: true, recursive: true });
  });

  it('saves answers and reads them back (only readable by the user)', async () => {
    const store = await RememberedAnswers.load(file);
    store.set('template:@codify/astro', 'projectName', 'blog');
    store.set('template:@codify/astro', 'tools', ['a', 'b']);
    await store.save();

    const again = await RememberedAnswers.load(file);
    expect(again.get('template:@codify/astro', 'projectName')).toBe('blog');
    expect(again.get('template:@codify/astro', 'tools')).toEqual(['a', 'b']);
    expect(again.get('template:@codify/other', 'projectName')).toBeUndefined();
    expect((await fs.stat(file)).mode & 0o777).toBe(0o600);
  });

  it('forgets answers after 3 days', async () => {
    let now = 1_000_000;
    const store = await RememberedAnswers.load(file, () => now);
    store.set('a', 'x', 1);
    await store.save();

    now += REMEMBER_FOR_MS - 1;
    expect((await RememberedAnswers.load(file, () => now)).get('a', 'x')).toBe(1);

    now += 2;
    const expired = await RememberedAnswers.load(file, () => now);
    expect(expired.get('a', 'x')).toBeUndefined();
    // The expired entry is removed from the file
    await expired.save();
    expect(JSON.parse(await fs.readFile(file, 'utf8')).entries).toEqual({});
  });

  it('ignores a corrupted store', async () => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, '{ not json');
    const store = await RememberedAnswers.load(file);
    expect(store.get('a', 'x')).toBeUndefined();
  });
});

describe('VariableResolver with remembered answers', () => {
  let dir: string;
  let store: RememberedAnswers;
  const scope: VariableScope = { labels: ['astro'], location: 'template @codify/astro', rememberKey: 'template:@codify/astro' };

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codify-answers-'));
    store = await RememberedAnswers.load(path.join(dir, 'answers.json'));
  });

  afterEach(async () => {
    await fs.rm(dir, { force: true, recursive: true });
  });

  function prompter(answers: Record<string, unknown>) {
    const requests: VariablePromptRequest[] = [];
    return {
      requests,
      prompt: async (request: VariablePromptRequest) => {
        requests.push(request);
        return answers[request.name];
      },
    };
  }

  it('remembers answers and offers them as the default next time', async () => {
    const declarations = () => [
      variable({ name: 'projectName', default: 'site' }),
      variable({ name: 'kind', valueType: 'enum', options: ['blog', 'docs'] }),
    ];

    const first = prompter({ kind: 'docs', projectName: 'my-blog' });
    await new VariableResolver(first.prompt, [], undefined, undefined, store).resolveScope(declarations(), scope);
    expect(first.requests.map((r) => r.remembered)).toEqual([undefined, undefined]);

    // Accepting the defaults uses the previous answers
    const second = prompter({});
    const resolver = new VariableResolver(second.prompt, [], undefined, undefined, store);
    await resolver.resolveScope(declarations(), scope);
    expect(second.requests.map((r) => [r.name, r.default, r.remembered])).toEqual([
      ['projectName', 'my-blog', true],
      ['kind', 'docs', true],
    ]);
    expect(resolver.resolved.map((r) => r.value)).toEqual(['my-blog', 'docs']);
  });

  it('does not remember the default of the variable, sensitive values or values passed with --var', async () => {
    await new VariableResolver(prompter({ projectName: 'site', token: 'secret' }).prompt, [
      { name: 'port', scope: ['astro'], value: '8080' },
    ], undefined, undefined, store).resolveScope([
      variable({ name: 'projectName', default: 'site' }),
      variable({ name: 'token', sensitive: true }),
      variable({ name: 'port', valueType: 'number' }),
    ], scope);

    expect(store.get('template:@codify/astro', 'projectName')).toBeUndefined();
    expect(store.get('template:@codify/astro', 'token')).toBeUndefined();
    expect(store.get('template:@codify/astro', 'port')).toBeUndefined();
  });

  it('drops a remembered answer that is no longer valid (ex: the option was removed)', async () => {
    store.set('template:@codify/astro', 'kind', 'wiki');
    const next = prompter({ kind: 'blog' });
    await new VariableResolver(next.prompt, [], undefined, undefined, store)
      .resolveScope([variable({ name: 'kind', valueType: 'enum', options: ['blog', 'docs'] })], scope);

    expect(next.requests[0].default).toBeUndefined();
    expect(store.get('template:@codify/astro', 'kind')).toBe('blog');
  });

  it('does nothing without a remember key or a memory', async () => {
    const next = prompter({ projectName: 'mine' });
    await new VariableResolver(next.prompt, [], undefined, undefined, store)
      .resolveScope([variable({ name: 'projectName' })], { labels: [], location: 'config' });
    expect(store.get('config', 'projectName')).toBeUndefined();
  });

  it('shows remembered answers as the defaults of the form, and remembers what is answered on it', async () => {
    store.set('template:@codify/astro', 'projectName', 'my-blog');
    let fields: Array<{ default?: unknown; name: string; remembered?: boolean }> = [];
    await new VariableResolver(prompter({}).prompt, [], async (form) => {
      fields = form.fields({});
      return { kind: 'docs' };
    }, undefined, store).resolveScope([
      variable({ name: 'projectName', default: 'site' }),
      variable({ name: 'kind', valueType: 'enum', options: ['blog', 'docs'] }),
    ], scope);

    expect(fields.map((f) => [f.name, f.default, f.remembered])).toEqual([
      ['projectName', 'my-blog', true],
      ['kind', undefined, undefined],
    ]);
    expect(store.get('template:@codify/astro', 'kind')).toBe('docs');
    expect(store.get('template:@codify/astro', 'projectName')).toBe('my-blog');
  });
  it('uses the remembered answer for a blank answer and forgets blank remembered answers', async () => {
    // A blank line remembered by an older version is dropped
    store.set('template:@codify/astro', 'gitName', '\n');
    const first = prompter({});
    await new VariableResolver(first.prompt, [], undefined, undefined, store)
      .resolveScope([variable({ name: 'gitName', default: 'Ada' })], scope);
    expect(first.requests[0].default).toBe('Ada');
    expect(store.get('template:@codify/astro', 'gitName')).toBeUndefined();

    // A blank answer on the form keeps the remembered answer
    store.set('template:@codify/astro', 'gitName', 'Grace');
    const resolver = new VariableResolver(prompter({}).prompt, [], async () => ({ gitName: '\n' }), undefined, store);
    await resolver.resolveScope([variable({ name: 'gitName' })], scope);
    expect(resolver.resolved.map((r) => r.value)).toEqual(['Grace']);
    expect(store.get('template:@codify/astro', 'gitName')).toBe('Grace');
  });
});
