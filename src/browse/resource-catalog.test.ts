import { describe, expect, it } from 'vitest';

import type { RegistryResourceSummary } from '../api/dashboard/types.js';
import { ResourceCatalog, type ResourceSummary } from './resource-catalog.js';

function registry(type: string, overrides: Partial<RegistryResourceSummary> = {}): RegistryResourceSummary {
  return { category: null, description: null, keywords: [], os: [], templateCount: 0, type, ...overrides };
}

function resource(type: string, overrides: Partial<ResourceSummary> = {}): ResourceSummary {
  return { asksFor: [], category: null, description: null, keywords: [], templateCount: 0, type, ...overrides };
}

describe('ResourceCatalog.build', () => {
  it('lists the resources of the plugins for this OS, with the registry metadata, by category', () => {
    const definitions = [
      { dependencies: [], type: 'xcode-tools', operatingSystems: ['Darwin'] },
      { dependencies: [], type: 'nvm', primaryParameters: ['nodeVersions', 'global'] },
      { dependencies: [], type: 'homebrew' },
      { dependencies: [], type: 'local-only' },
    ] as never;
    const result = ResourceCatalog.build(definitions, [
      registry('nvm', { category: 'languages-runtimes', description: 'Node versions', templateCount: 9 }),
      registry('homebrew', { category: 'package-managers' }),
    ], 'Linux');

    expect(result.map((r) => r.type)).toEqual(['homebrew', 'nvm', 'local-only']);
    expect(result[1]).toEqual({
      asksFor: ['Node versions', 'Global'], category: 'languages-runtimes', description: 'Node versions', keywords: [],
      templateCount: 9, type: 'nvm',
    });
  });
});

describe('ResourceCatalog.search', () => {
  const all = [
    resource('fnm', { keywords: ['node'], templateCount: 2 }),
    resource('nvm', { keywords: ['node'], templateCount: 9 }),
    resource('node-gyp-deps'),
    resource('pyenv', { description: 'Python versions', templateCount: 4 }),
    resource('docker'),
  ];

  it('lists the resources used by the most templates as popular without a query', () => {
    const result = ResourceCatalog.search(all, '');
    expect(result.searched).toBe(false);
    expect(result.popular.map((r) => r.type)).toEqual(['nvm', 'pyenv', 'fnm']);
    expect(result.resources).toBe(all);
  });

  it('ranks the type first, then keywords and descriptions', () => {
    expect(ResourceCatalog.search(all, 'node').resources.map((r) => r.type)).toEqual(['node-gyp-deps', 'nvm', 'fnm']);
    expect(ResourceCatalog.search(all, 'NVM').resources.map((r) => r.type)).toEqual(['nvm']);
    expect(ResourceCatalog.search([resource('nvm', { keywords: ['nodejs'], templateCount: 9 }), resource('npm', { description: 'Node packages' })], 'node')
      .resources.map((r) => r.type)).toEqual(['nvm', 'npm']);
    expect(ResourceCatalog.search(all, 'python versions').resources.map((r) => r.type)).toEqual(['pyenv']);
  });

  it('lists every resource when nothing matches', () => {
    const result = ResourceCatalog.search(all, 'kubernetes');
    expect(result.searched).toBe(false);
    expect(result.resources).toHaveLength(5);
  });
});
