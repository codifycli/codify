import { describe, expect, it } from 'vitest';

import { migrateRenamedParameters } from './renamed-parameters.js';

describe('migrateRenamedParameters', () => {
  it('moves a symlink target that is a path to source', () => {
    const config: Record<string, unknown> = { type: 'symlink', path: '~/.vimrc', target: '~/dotfiles/vimrc' };
    expect(migrateRenamedParameters(config)).toEqual([{ from: 'target', to: 'source' }]);
    expect(config).toEqual({ type: 'symlink', path: '~/.vimrc', source: '~/dotfiles/vimrc' });
  });

  it('keeps a symlink target that says where it goes', () => {
    for (const target of ['windows', 'wsl', 'wsl:Ubuntu-24.04']) {
      const config: Record<string, unknown> = { type: 'symlink', path: 'a', source: 'b', target };
      expect(migrateRenamedParameters(config)).toEqual([]);
      expect(config.target).toBe(target);
    }

    const noSource: Record<string, unknown> = { type: 'symlink', path: 'a', target: 'wsl' };
    expect(migrateRenamedParameters(noSource)).toEqual([]);
    expect(noSource).toEqual({ type: 'symlink', path: 'a', target: 'wsl' });
  });

  it('leaves the config alone when source is already set or the type is another', () => {
    const both: Record<string, unknown> = { type: 'symlink', path: 'a', source: 'b', target: '/c' };
    expect(migrateRenamedParameters(both)).toEqual([]);
    expect(both.target).toBe('/c');

    const other: Record<string, unknown> = { type: 'file', path: 'a', target: '/c' };
    expect(migrateRenamedParameters(other)).toEqual([]);
    expect(other.target).toBe('/c');
  });
});
