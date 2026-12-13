import { describe, expect, it, vi } from 'vitest';

import { ParameterSuggestions, withoutCurrentKeyword } from './parameter-suggestions.js';

describe('ParameterSuggestions', () => {
  it('asks once per query (case insensitive) and returns no suggestions when the lookup fails', async () => {
    const search = vi.fn(async ({ query }: { query: string }) => {
      if (query === 'offline') throw new Error('fetch failed');
      return [`${query}-1`];
    });
    const suggestions = new ParameterSuggestions(search as never);

    expect(await suggestions.get('homebrew', 'formulae', 'rip')).toEqual(['rip-1']);
    expect(await suggestions.get('homebrew', 'formulae', 'RIP')).toEqual(['rip-1']);
    expect(await suggestions.get('homebrew', 'casks', 'rip')).toEqual(['rip-1']);
    expect(search).toHaveBeenCalledTimes(2);

    expect(await suggestions.get('homebrew', 'formulae', 'offline')).toEqual([]);
  });

  it('rejects when the caller aborts, but still caches the result', async () => {
    const search = vi.fn(async () => ['git']);
    const suggestions = new ParameterSuggestions(search as never);
    const controller = new AbortController();

    const pending = suggestions.get('homebrew', 'formulae', 'g', controller.signal);
    controller.abort();
    await expect(pending).rejects.toThrow('Aborted');

    expect(await suggestions.get('homebrew', 'formulae', 'g')).toEqual(['git']);
    expect(search).toHaveBeenCalledTimes(1);
  });

  it('leaves out the current keyword of version lists', async () => {
    const suggestions = new ParameterSuggestions((async () => ['lts', 'latest', 'current', '24.3.0']) as never);
    expect(await suggestions.get('nvm', 'nodeVersions', '')).toEqual(['lts', 'latest', '24.3.0']);

    // A package called "current" in a list without version keywords stays
    expect(withoutCurrentKeyword(['current', 'curl'])).toEqual(['current', 'curl']);
  });

  it('puts the plugin\'s suggestions first, merges them with the stored ones and never caches them', async () => {
    const search = vi.fn(async () => ['20.11.1', '22.12.0']);
    const suggestions = new ParameterSuggestions(search as never);
    let installed = ['20.11.1', '18.20.0'];

    expect(await suggestions.get('nvm', 'global', '', undefined, async () => installed)).toEqual(['20.11.1', '18.20.0', '22.12.0']);
    installed = ['16.0.0'];
    expect(await suggestions.get('nvm', 'global', '', undefined, async () => installed)).toEqual(['16.0.0', '20.11.1', '22.12.0']);
    expect(search).toHaveBeenCalledTimes(1);

    // A plugin that fails only loses its own suggestions
    expect(await suggestions.get('nvm', 'global', '', undefined, async () => { throw new Error('old plugin'); }))
      .toEqual(['20.11.1', '22.12.0']);
  });
});
