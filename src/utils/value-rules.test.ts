import { describe, expect, it } from 'vitest';

import { checkValue, ruleHint, valueRules } from './value-rules.js';

const workerName = {
  type: 'string',
  pattern: '^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$',
  description: 'Name of the Worker. The site is served at https://<workerName>.<your-subdomain>.workers.dev. Lowercase letters, numbers and dashes, up to 63 characters, and it can\'t start or end with a dash.',
};

describe('value rules', () => {
  it('reads the pattern, lengths and ranges of a schema, with the sentence that explains them', () => {
    expect(valueRules(workerName)).toEqual({
      pattern: workerName.pattern,
      hint: 'Lowercase letters, numbers and dashes, up to 63 characters, and it can\'t start or end with a dash.',
    });
    expect(valueRules({ type: 'integer', minimum: 1, maximum: 65_535 })).toEqual({ minimum: 1, maximum: 65_535 });
    expect(valueRules({ type: 'array', items: { type: 'string', minLength: 2 } })).toEqual({ items: { minLength: 2 } });
    expect(valueRules({ type: 'string', description: 'Lowercase letters.' })).toBeUndefined();
    expect(valueRules(undefined)).toBeUndefined();
  });

  it('explains a broken pattern with the hint, or the pattern when there is none', () => {
    const rules = valueRules(workerName);
    expect(checkValue('my-site', rules)).toBeUndefined();
    expect(checkValue('my-site.com', rules)).toBe(rules!.hint);
    expect(checkValue('-site', rules)).toBe(rules!.hint);
    expect(checkValue('My-Site', rules)).toBe(rules!.hint);
    expect(checkValue('abc!', { pattern: '^[a-z]+$' })).toBe('Must match ^[a-z]+$');
  });

  it('checks lengths, ranges and every item of a list', () => {
    expect(checkValue('ab', { minLength: 3 })).toBe('At least 3 characters');
    expect(checkValue('abcd', { maxLength: 3 })).toBe('At most 3 characters');
    expect(checkValue(0, { minimum: 1 })).toBe('At least 1');
    expect(checkValue(70_000, { maximum: 65_535 })).toBe('At most 65535');
    expect(checkValue(['ok', 'x'], { items: { minLength: 2 } })).toBe('"x": At least 2 characters');
    // Other types are left to the schema
    expect(checkValue(true, { pattern: '^a$' })).toBeUndefined();
  });

  it('never enforces a pattern that does not compile', () => {
    expect(checkValue('anything', { pattern: '([' })).toBeUndefined();
  });

  it('finds the sentence that says what is allowed', () => {
    expect(ruleHint('The project name. Lowercase letters, numbers, dots, underscores and dashes.')).toBe('Lowercase letters, numbers, dots, underscores and dashes.');
    expect(ruleHint('The folder to deploy from.')).toBeUndefined();
  });
});
