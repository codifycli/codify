import type { ResourceDefinition } from '@codifycli/schemas';

import type { DocumentSummary, TemplateSummary } from '../api/dashboard/types.js';
import type { Reporter } from '../ui/reporters/reporter.js';

import { DashboardApiClient } from '../api/dashboard/index.js';
import { LoginHelper } from '../connect/login-helper.js';
import { displayName, TemplateBrowser, type TemplateBrowserResults } from '../templates/template-browser.js';
import { categoryLabel, type ResourceBrowserResults, ResourceCatalog, type ResourceSummary } from './resource-catalog.js';
import { defaultFirst, type SetupBrowserResults, SetupCatalog } from './setup-catalog.js';
import { OsUtils } from '../utils/os-utils.js';

/** What the browser lists: the user's dashboard documents (setups), the marketplace's templates and the plugins' resources */
export type BrowseKind = 'resource' | 'setup' | 'template';

export type BrowseItem =
  | { kind: 'resource'; resource: ResourceSummary }
  | { kind: 'setup'; setup: DocumentSummary }
  | { kind: 'template'; template: TemplateSummary };

/** The tab being shown: every kind (only when there are several), or one */
export type BrowseTab = 'all' | BrowseKind;

export type BrowseRequest = {
  // What can be picked, in tab order. With one kind there are no tabs.
  kinds: BrowseKind[];
  // Initial search (ex: the name that wasn't found)
  query?: string;
  // Shown above the browser (ex: why it was opened)
  message?: string;
  // The OS the lists are filtered by, for display (macOS, Linux)
  osLabel?: string;
  searchTemplates?: (query: string, signal: AbortSignal) => Promise<TemplateBrowserResults>;
  searchResources?: (query: string, signal: AbortSignal) => Promise<ResourceBrowserResults>;
  searchSetups?: (query: string, signal: AbortSignal) => Promise<SetupBrowserResults>;
  // Setups were asked for but the user isn't logged in: the All tab says how to see them
  loginHint?: boolean;
}

export type BrowseSection = { items: BrowseItem[]; label: string };

export type BrowseView = {
  sections: BrowseSection[];
  // Shown above the list (ex: nothing matched the search)
  notice?: string;
  // Shown under the list (ex: how to see more)
  footer?: string;
}

/** Items of the All tab's Popular sections, per kind */
const POPULAR_IN_ALL = 5;
/** The most recent setups in the All tab (the Your setups tab has every one) */
// In the All tab, matches of the first kind kept above the other kind's matches by name
const LEADING_MATCHES = 3;
const SETUPS_IN_ALL = 3;

export const LOGIN_HINT = 'Your saved setups show here once you log in: codify login';

export const Browser = {
  /**
   * Asks the user to pick a setup, a template or a resource. Setups are only listed when the user is logged in. Resolves null if the reporter can't show the browser (not
   * interactive, json output, embedded in the chat) or the user cancelled. `getResourceDefinitions` starts the plugins:
   * it is called before the browser opens, so the plugins' progress doesn't draw over it.
   */
  async select(reporter: Reporter, options: {
    getResourceDefinitions?: () => Promise<Iterable<ResourceDefinition>>;
    kinds: BrowseKind[];
    message?: string;
    query?: string;
  }): Promise<BrowseItem[] | null> {
    const kinds = availableKinds(options.kinds, Boolean(options.getResourceDefinitions));
    if (!reporter.promptBrowse || kinds.length === 0) {
      return null;
    }

    const os = currentOs();
    const definitions = kinds.includes('resource') ? [...await options.getResourceDefinitions!()] : [];

    // The registry's metadata is loaded once: searching resources is local
    let catalog: Promise<ResourceSummary[]> | undefined;
    const loadCatalog = async () => {
      catalog ??= DashboardApiClient.listResources({ os })
        // Offline: the resources of the plugins, without descriptions or categories
        .catch(() => [])
        .then(async (registry) => ResourceCatalog.build(
          definitions, registry, os, os === 'Linux' ? await OsUtils.getLinuxDistro() : undefined,
        ));
      return catalog;
    };

    // Loaded once (the list is short): searching setups is local
    let setups: Promise<DocumentSummary[]> | undefined;
    const loadSetups = async (signal: AbortSignal) => {
      setups ??= DashboardApiClient.listDocuments({ signal }).catch((error) => {
        setups = undefined;
        throw error;
      });
      return setups;
    };

    return reporter.promptBrowse({
      kinds,
      loginHint: options.kinds.includes('setup') && !kinds.includes('setup'),
      message: options.message,
      osLabel: os === 'Darwin' ? 'macOS' : os,
      query: options.query,
      searchResources: kinds.includes('resource')
        ? async (query) => ResourceCatalog.search(await loadCatalog(), query)
        : undefined,
      searchSetups: kinds.includes('setup')
        ? async (query, signal) => SetupCatalog.search(await loadSetups(signal), query)
        : undefined,
      searchTemplates: kinds.includes('template')
        ? async (query, signal) => TemplateBrowser.search(query, { os, signal })
        : undefined,
    });
  },

  /**
   * The sections of a tab. Your setups tab: the user's own, then the ones shared with them (or the results). Templates
   * tab: Popular, then every template (or the results). Resources tab: by category (or the results). All tab: the most
   * recent setups (the default first), then the popular templates and resources; when searching, the matching setups
   * first, then the matches of the other kinds, the kind with an exact match first (only its best 3 when the other kind
   * also has a match by name; the rest after it).
   */
  view(
    tab: BrowseTab,
    query: string,
    templates: null | TemplateBrowserResults,
    resources: null | ResourceBrowserResults,
    setups: null | SetupBrowserResults = null,
    options: { loginHint?: boolean } = {},
  ): BrowseView {
    const trimmed = query.trim();
    if (tab === 'setup') {
      return setupsView(trimmed, setups);
    }

    if (tab === 'template') {
      return templatesView(trimmed, templates);
    }

    if (tab === 'resource') {
      return resourcesView(trimmed, resources);
    }

    const templateMatches = trimmed && templates?.searched ? templates.templates : [];
    const resourceMatches = trimmed && resources?.searched ? resources.resources : [];
    const setupMatches = trimmed && setups?.searched ? setups.setups : [];
    const setupSection = section('Your setups', setupMatches.map(setupItem));
    if (setupMatches.length > 0 || templateMatches.length > 0 || resourceMatches.length > 0) {
      const templateItems = exactFirst(templateMatches.map(templateItem), trimmed);
      const resourceItems = resourceMatches.map(resourceItem);
      const isResourceFirst = resourceItems.some((item) => isExact(item, trimmed))
        && templateItems.every((item) => !isExact(item, trimmed));
      const [first, second] = isResourceFirst
        ? [{ items: resourceItems, title: 'Resources' }, { items: templateItems, title: 'Templates' }]
        : [{ items: templateItems, title: 'Templates' }, { items: resourceItems, title: 'Resources' }];

      // When the other kind has an item named like the search too (git: the github template), the first kind only
      // keeps its best matches on top, so the other kind isn't pushed off the screen. Its other matches come last.
      const keep = second.items.some((item) => isNameMatch(item, trimmed)) ? LEADING_MATCHES : first.items.length;
      return {
        sections: nonEmpty([
          setupSection,
          section(first.title, first.items.slice(0, keep)),
          section(second.title, second.items),
          section(`More ${first.title.toLowerCase()}`, first.items.slice(keep)),
        ]),
      };
    }

    const recentSetups = setups ? defaultFirst(setups.setups).slice(0, SETUPS_IN_ALL) : [];

    const popularTemplates = templates
      ? (templates.popular.length > 0 ? templates.popular : templates.templates).slice(0, POPULAR_IN_ALL)
      : [];
    const popularResources = resources
      ? (resources.popular.length > 0 ? resources.popular : resources.resources).slice(0, POPULAR_IN_ALL)
      : [];
    return {
      footer: options.loginHint
        ? LOGIN_HINT
        : (setups ? 'tab to see every setup, template and resource' : 'tab to see every template and resource'),
      notice: trimmed && (templates || resources || setups) ? `Nothing matches "${trimmed}". Showing the popular ones.` : undefined,
      sections: nonEmpty([
        section('Your setups', recentSetups.map(setupItem)),
        section('Popular templates', popularTemplates.map(templateItem)),
        section('Popular resources', popularResources.map(resourceItem)),
      ]),
    };
  },
};

/** Identifies an item across searches and tabs (select mode keeps the picks while the lists change) */
export function itemKey(item: BrowseItem): string {
  if (item.kind === 'setup') return `setup:${item.setup.id}`;
  return item.kind === 'template' ? `template:${item.template.fullName}` : `resource:${item.resource.type}`;
}

/** How a pick is named on the selected line: what `codify apply` would take */
export function targetName(item: BrowseItem): string {
  if (item.kind === 'setup') return item.setup.name;
  return item.kind === 'template' ? item.template.fullName : item.resource.type;
}

export function itemName(item: BrowseItem): string {
  if (item.kind === 'setup') return item.setup.name;
  return item.kind === 'template' ? displayName(item.template) : item.resource.type;
}

/** The kinds that can be listed: setups need a login, resources the plugins */
export function availableKinds(kinds: BrowseKind[], hasResources: boolean): BrowseKind[] {
  return kinds.filter((kind) => (kind !== 'resource' || hasResources) && (kind !== 'setup' || Boolean(LoginHelper.get()?.isLoggedIn)));
}

/** The second column of a row: the category of a resource (its description when listed by category) */
export function resourceColumn(resource: ResourceSummary, byCategory: boolean): string {
  return byCategory ? (resource.description ?? '') : categoryLabel(resource.category);
}

function setupsView(query: string, results: null | SetupBrowserResults): BrowseView {
  if (!results) return { sections: [] };

  if (results.searched) {
    return { sections: [section(`Results (${results.setups.length})`, results.setups.map(setupItem))] };
  }

  return {
    notice: query && results.setups.length > 0 ? `No setups match "${query}". Showing every setup.` : undefined,
    sections: nonEmpty([
      section('Yours', results.setups.filter((s) => s.owned).map(setupItem)),
      section('Shared with you', results.setups.filter((s) => !s.owned).map(setupItem)),
    ]),
  };
}

function templatesView(query: string, results: null | TemplateBrowserResults): BrowseView {
  if (!results) return { sections: [] };

  const label = results.searched
    ? `Results (${results.total})`
    : (results.popular.length > 0 ? 'All templates' : 'Templates');
  return {
    notice: query && !results.searched && results.templates.length + results.popular.length > 0
      ? `No templates match "${query}". Showing every template.`
      : undefined,
    sections: nonEmpty([
      section('Popular', results.popular.map(templateItem)),
      section(label, exactFirst(results.templates.map(templateItem), results.searched ? query : '')),
    ]),
  };
}

function resourcesView(query: string, results: null | ResourceBrowserResults): BrowseView {
  if (!results) return { sections: [] };

  if (results.searched) {
    return { sections: [section(`Results (${results.resources.length})`, results.resources.map(resourceItem))] };
  }

  // Without categories (the registry couldn't be reached, or doesn't have them yet) there is a single list
  const hasCategories = results.resources.some((r) => r.category);
  const byCategory = new Map<string, BrowseItem[]>();
  for (const resource of results.resources) {
    const label = hasCategories ? categoryLabel(resource.category) : 'Resources';
    byCategory.set(label, [...(byCategory.get(label) ?? []), resourceItem(resource)]);
  }

  return {
    notice: query && results.resources.length > 0 ? `No resources match "${query}". Showing every resource.` : undefined,
    sections: [...byCategory].map(([label, items]) => section(label, items)),
  };
}

function setupItem(setup: DocumentSummary): BrowseItem {
  return { kind: 'setup', setup };
}

function templateItem(template: TemplateSummary): BrowseItem {
  return { kind: 'template', template };
}

function resourceItem(resource: ResourceSummary): BrowseItem {
  return { kind: 'resource', resource };
}

function section(label: string, items: BrowseItem[]): BrowseSection {
  return { items, label };
}

function nonEmpty(sections: BrowseSection[]): BrowseSection[] {
  return sections.filter((s) => s.items.length > 0);
}

function isExact(item: BrowseItem, query: string): boolean {
  const q = query.toLowerCase();
  if (!q) return false;
  if (item.kind === 'resource') return item.resource.type.toLowerCase() === q;
  if (item.kind === 'setup') return item.setup.name.toLowerCase() === q;

  const { template } = item;
  return [template.name, template.fullName, displayName(template)].some((name) => name.toLowerCase() === q);
}

/** Whether the item's name contains the search (a stronger match than a keyword or the description) */
function isNameMatch(item: BrowseItem, query: string): boolean {
  const q = query.toLowerCase();
  if (!q) return false;
  if (item.kind === 'resource') return item.resource.type.toLowerCase().includes(q);
  if (item.kind === 'setup') return item.setup.name.toLowerCase().includes(q);

  const { template } = item;
  return [template.name, displayName(template)].some((name) => name.toLowerCase().includes(q));
}

// The server orders by relevance; a template named exactly like the search still goes first
function exactFirst(items: BrowseItem[], query: string): BrowseItem[] {
  const exact = items.filter((item) => isExact(item, query));
  return exact.length > 0 ? [...exact, ...items.filter((item) => !exact.includes(item))] : items;
}

export function currentOs(): 'Darwin' | 'Linux' | undefined {
  if (process.platform === 'darwin') return 'Darwin';
  if (process.platform === 'linux') return 'Linux';
  return undefined;
}
