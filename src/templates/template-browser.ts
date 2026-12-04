import type { TemplateSummary } from '../api/dashboard/types.js';
import type { Reporter } from '../ui/reporters/reporter.js';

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

export type TemplateBrowserRequest = {
  // Initial search (ex: the name that wasn't found)
  query?: string;
  // Shown above the browser (ex: why it was opened)
  message?: string;
  // The OS the templates are filtered by, for display (macOS, Linux)
  osLabel?: string;
  search: (query: string, signal: AbortSignal) => Promise<TemplateBrowserResults>;
}

export const TemplateBrowser = {
  /**
   * Asks the user to pick a template from the marketplace. Resolves null if the reporter can't show the browser (not
   * interactive, json output, embedded in the chat) or the user cancelled.
   */
  async select(reporter: Reporter, options: { message?: string; query?: string } = {}): Promise<null | TemplateSummary> {
    if (!reporter.promptTemplateSelection) {
      return null;
    }

    const os = currentOs();
    return reporter.promptTemplateSelection({
      ...options,
      osLabel: os === 'Darwin' ? 'macOS' : os,
      search: async (query, signal) => TemplateBrowser.search(query, { os, signal }),
    });
  },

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

function currentOs(): 'Darwin' | 'Linux' | undefined {
  if (process.platform === 'darwin') return 'Darwin';
  if (process.platform === 'linux') return 'Linux';
  return undefined;
}
