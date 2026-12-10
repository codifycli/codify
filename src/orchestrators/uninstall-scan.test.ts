import { describe, expect, it } from 'vitest';

import { describeFound, parseNumberSelection } from './uninstall-scan.js';

describe('describeFound', () => {
  it('counts the items of package and version managers', () => {
    const found = [{ core: { type: 'homebrew' }, parameters: { formulae: ['jq', 'gh'], casks: ['iterm2'] } }];
    expect(describeFound(found, ['formulae', 'casks'])).toBe('Formulae: 2, Casks: 1');
  });

  it('leaves out item parameters without items', () => {
    const found = [{ core: { type: 'nvm' }, parameters: { nodeVersions: ['22.11.0'], global: '22.11.0' } }];
    expect(describeFound(found, ['nodeVersions', 'other'])).toBe('Node versions: 1');
  });

  it('counts instances when there are several', () => {
    const found = [{ core: { type: 'git-repository' }, parameters: {} }, { core: { type: 'git-repository' }, parameters: {} }];
    expect(describeFound(found)).toBe('2 found');
    expect(describeFound(found.slice(0, 1))).toBeUndefined();
  });
});

describe('parseNumberSelection', () => {
  it('reads numbers separated by commas or spaces', () => {
    expect(parseNumberSelection('1, 3 2', 3)).toEqual([0, 2, 1]);
    expect(parseNumberSelection('2 2', 3)).toEqual([1]);
  });

  it('selects nothing when empty', () => {
    expect(parseNumberSelection('  ', 3)).toEqual([]);
    expect(parseNumberSelection('none', 3)).toEqual([]);
  });

  it('rejects numbers out of range', () => {
    expect(parseNumberSelection('4', 3)).toBe('Enter numbers between 1 and 3, separated by commas');
    expect(parseNumberSelection('a', 3)).toBeTypeOf('string');
  });
});
