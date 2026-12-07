import type { TemplateSummary } from '../api/dashboard/types.js';

import { DashboardApiClient } from '../api/dashboard/index.js';

/** Number of templates in the Popular section */
export const POPULAR_COUNT = 5;
// Templates loaded when nothing is searched. More than that: the user searches.
const LIST_LIMIT = 100;
const SEARCH_LIMIT = 50;

export type TemplateBrowserResults = {
  // Most applied templates. Empty while searching.
  popular: TemplateSummary[];
  // Every other template (alphabetical), or the search results (by relevance)
  templates: TemplateSummary[];
  // Number of matches on the server (can be more than were loaded)
  total: number;
  // The templates are the matches of a search. False when nothing was searched, or nothing matched the search (every
  // template is shown instead).
  searched: boolean;
}

export const TemplateBrowser = {
  /**
   * Without a query: the most applied templates, then all the others. With a query: the matches, by relevance, or
   * every template if nothing matches (ex: a misspelled name), so there is always something to pick.
   */
  async search(query: string, options: { os?: 'Darwin' | 'Linux'; signal?: AbortSignal } = {}): Promise<TemplateBrowserResults> {
    const trimmed = query.trim();
    if (trimmed) {
      const { templates, total } = await DashboardApiClient.listTemplates({
        limit: SEARCH_LIMIT, os: options.os, query: trimmed, signal: options.signal, sort: 'relevance',
      });
      if (templates.length > 0) {
        return { popular: [], searched: true, templates, total };
      }
    }

    const { templates, total } = await DashboardApiClient.listTemplates({
      limit: LIST_LIMIT, os: options.os, signal: options.signal, sort: 'most_used',
    });

    // Templates nobody applied yet aren't popular
    const popular = templates.filter((t) => t.applyCount > 0).slice(0, POPULAR_COUNT);
    const others = templates
      .filter((t) => !popular.includes(t))
      .sort((a, b) => displayName(a).localeCompare(displayName(b)));

    return { popular, searched: false, templates: others, total };
  },
};

export function displayName(template: TemplateSummary): string {
  // An empty display name falls back to the name as well
  return template.displayName ? template.displayName : template.name;
}

