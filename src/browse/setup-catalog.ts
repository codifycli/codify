import type { DocumentSummary } from '../api/dashboard/types.js';

/** The user's setups for the browser: every one, or the ones matching the search */
export type SetupBrowserResults = {
  // False when nothing matched the search (every setup is listed instead)
  searched: boolean;
  setups: DocumentSummary[];
};

export const SetupCatalog = {
  /**
   * Searches the setups locally (the list is loaded once): names starting with the search, then names containing it,
   * then setups that install a matching resource or template. Without a search (or a match): every setup, the default
   * one first, then the most recently edited.
   */
  search(setups: DocumentSummary[], query: string): SetupBrowserResults {
    const q = query.trim().toLowerCase();
    if (q) {
      const ranked = setups
        .map((setup) => ({ rank: rank(setup, q), setup }))
        .filter(({ rank }) => rank < 3)
        .sort((a, b) => a.rank - b.rank)
        .map(({ setup }) => setup);
      if (ranked.length > 0) {
        return { searched: true, setups: ranked };
      }
    }

    return { searched: false, setups: defaultFirst(setups) };
  },
};

function rank(setup: DocumentSummary, q: string): number {
  const name = setup.name.toLowerCase();
  if (name.startsWith(q)) return 0;
  if (name.includes(q)) return 1;
  if (setup.resources.some((resource) => resource.toLowerCase().includes(q))) return 2;
  return 3;
}

/** The API sorts by last edit: the default setup goes first */
export function defaultFirst(setups: DocumentSummary[]): DocumentSummary[] {
  return [...setups.filter((s) => s.isDefault), ...setups.filter((s) => !s.isDefault)];
}
