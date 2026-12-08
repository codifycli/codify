import { describe, expect, it } from 'vitest';

import type { DocumentSummary } from '../api/dashboard/types.js';

import { SetupCatalog } from './setup-catalog.js';

const setup = (name: string, resources: string[] = [], extra: Partial<DocumentSummary> = {}): DocumentSummary => ({
  id: name, isDefault: false, name, owned: true, ownerName: null, resources, updatedAt: null, ...extra,
});

const setups = [
  setup('Linux box', ['apt']),
  setup('Work laptop', ['homebrew', 'macos-settings'], { isDefault: true }),
  setup('Home Mac', ['homebrew']),
];

const names = (results: { setups: DocumentSummary[] }) => results.setups.map((s) => s.name);

describe('SetupCatalog.search', () => {
  it('lists every setup with the default one first', () => {
    expect(SetupCatalog.search(setups, '')).toEqual({ searched: false, setups: [setups[1], setups[0], setups[2]] });
  });

  it('ranks name prefixes, then names, then what the setups install', () => {
    expect(names(SetupCatalog.search(setups, 'mac'))).toEqual(['Home Mac', 'Work laptop']);
    expect(names(SetupCatalog.search(setups, 'home'))).toEqual(['Home Mac', 'Work laptop']);
    expect(SetupCatalog.search(setups, 'apt').searched).toBe(true);
  });

  it('lists every setup when nothing matches', () => {
    expect(SetupCatalog.search(setups, 'zzz')).toEqual({ searched: false, setups: [setups[1], setups[0], setups[2]] });
  });
});
