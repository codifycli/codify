import { afterEach, describe, expect, it, vi } from 'vitest';

import { DashboardApiClient } from '../api/dashboard/index.js';
import type { TemplateSummary } from '../api/dashboard/types.js';
import { TemplateBrowser } from './template-browser.js';

vi.mock('../api/dashboard/index.js', () => ({
  DashboardApiClient: { listTemplates: vi.fn() },
}));

function summary(name: string, applyCount = 0, displayName: null | string = null): TemplateSummary {
  return {
    id: name, name, profileName: 'codify', fullName: `@codify/${name}`, displayName, description: null, category: null,
    tags: [], os: [], applyCount, weeklyApplies: 0, ratingAvg: null, ratingCount: 0, scriptCount: 0, resourceTypes: [],
    version: null,
  };
}

describe('TemplateBrowser.search', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('lists the 5 most applied templates as popular, then every other template alphabetically', async () => {
    const byUse = [
      summary('a', 9), summary('b', 8), summary('c', 7), summary('d', 6), summary('e', 5), summary('f', 4),
      summary('zebra', 0, 'Zebra'), summary('apple', 0, 'Apple'),
    ];
    vi.mocked(DashboardApiClient.listTemplates).mockResolvedValue({ templates: byUse, total: 8 });

    const result = await TemplateBrowser.search('', { os: 'Darwin' });

    expect(DashboardApiClient.listTemplates).toHaveBeenCalledWith(expect.objectContaining({ os: 'Darwin', sort: 'most_used' }));
    expect(result.popular.map((t) => t.name)).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(result.templates.map((t) => t.name)).toEqual(['apple', 'f', 'zebra']);
    expect(result).toMatchObject({ searched: false, total: 8 });
  });

  it('does not call templates that nobody applied popular', async () => {
    vi.mocked(DashboardApiClient.listTemplates).mockResolvedValue({ templates: [summary('a', 1), summary('b')], total: 2 });

    const result = await TemplateBrowser.search('');

    expect(result.popular.map((t) => t.name)).toEqual(['a']);
    expect(result.templates.map((t) => t.name)).toEqual(['b']);
  });

  it('returns the matches of a search by relevance', async () => {
    vi.mocked(DashboardApiClient.listTemplates).mockResolvedValue({ templates: [summary('python'), summary('jupyter')], total: 2 });

    const result = await TemplateBrowser.search('  python ');

    expect(DashboardApiClient.listTemplates).toHaveBeenCalledWith(expect.objectContaining({ query: 'python', sort: 'relevance' }));
    expect(result).toEqual({ popular: [], searched: true, templates: [summary('python'), summary('jupyter')], total: 2 });
  });

  it('shows every template when nothing matches the search (ex: a misspelled name)', async () => {
    vi.mocked(DashboardApiClient.listTemplates)
      .mockResolvedValueOnce({ templates: [], total: 0 })
      .mockResolvedValueOnce({ templates: [summary('python', 2)], total: 1 });

    const result = await TemplateBrowser.search('pythn');

    expect(DashboardApiClient.listTemplates).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ popular: [summary('python', 2)], searched: false });
  });
});
