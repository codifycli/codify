import { describe, expect, it } from 'vitest';

import { checkAnswer } from './run-values.js';

const fields = [
  { key: 'alias', label: 'Alias', required: true, type: 'string' },
  { key: 'value', label: 'Value', required: false, type: 'string' },
];

describe('checkAnswer', () => {
  it('converts text and keeps JSON values', () => {
    expect(checkAnswer({ required: true, type: 'number' }, '42')).toEqual({ value: 42 });
    expect(checkAnswer({ required: true, type: 'boolean' }, true)).toEqual({ value: true });
    expect(checkAnswer({ itemsType: 'string', required: true, type: 'array' }, ['git', 'jq'])).toEqual({ value: ['git', 'jq'] });
    expect(checkAnswer({ itemsType: 'string', required: true, type: 'array' }, 'git "a b"')).toEqual({ value: ['git', 'a b'] });
  });

  it('leaves optional values out and asks for required ones', () => {
    for (const empty of ['', '  ', [], {}, null, undefined]) {
      expect(checkAnswer({ required: false, type: 'string' }, empty)).toEqual({ value: undefined });
      expect(checkAnswer({ required: true, type: 'string' }, empty)).toEqual({ error: 'A value is required' });
    }

    expect(checkAnswer({ required: true, type: 'boolean' }, false)).toEqual({ value: false });
  });

  it('checks types, allowed values and rules', () => {
    expect(checkAnswer({ required: true, type: 'number' }, 'abc')).toEqual({ error: 'Must be a number' });
    expect(checkAnswer({ required: true, type: 'integer' }, 1.5)).toEqual({ error: 'Must be a whole number' });
    expect(checkAnswer({ required: true, type: 'string' }, { a: 1 })).toHaveProperty('error');
    expect(checkAnswer({ enum: ['a', 'b'], required: true, type: 'string' }, 'c')).toEqual({ error: '"c" isn\'t allowed. Pick from: a, b' });
    expect(checkAnswer({ required: true, rules: { minLength: 3 }, type: 'string' }, 'ab')).toHaveProperty('error');
  });

  it('checks lists of objects, dropping empty ones and unknown keys', () => {
    const field = { form: { fields, kind: 'list' as const }, required: true, type: 'array' };
    expect(checkAnswer(field, [{ alias: 'gs', other: 1, value: 'git status' }, { alias: '', value: '' }]))
      .toEqual({ value: [{ alias: 'gs', value: 'git status' }] });
    expect(checkAnswer(field, [{ alias: 'gs' }, { value: 'x' }])).toEqual({ error: '#2 Alias: A value is required' });
    expect(checkAnswer(field, [{ alias: '' }])).toEqual({ error: 'Add at least one' });
  });

  it('only needs the required keys of an object that has a value', () => {
    const field = { form: { fields, kind: 'object' as const }, required: false, type: 'object' };
    expect(checkAnswer(field, { alias: '' })).toEqual({ value: undefined });
    expect(checkAnswer(field, { value: 'x' })).toEqual({ error: 'Alias: A value is required' });
  });
});
