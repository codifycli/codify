import type { ResourceDefinition } from '@codifycli/schemas';

import type { TemplateSummary } from '../api/dashboard/types.js';
import type { Reporter } from '../ui/reporters/reporter.js';

import { DashboardApiClient } from '../api/dashboard/index.js';
import { displayName, TemplateBrowser, type TemplateBrowserResults } from '../templates/template-browser.js';
import { categoryLabel, type ResourceBrowserResults, ResourceCatalog, type ResourceSummary } from './resource-catalog.js';

/** What the browser lists: the marketplace's templates and the resources of the plugins */
export type BrowseKind = 'resource' | 'template';

export type BrowseItem =
  | { kind: 'resource'; resource: ResourceSummary }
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

export const Browser = {
  /**
   * Asks the user to pick a template or a resource. Resolves null if the reporter can't show the browser (not
   * interactive, json output, embedded in the chat) or the user cancelled. `getResourceDefinitions` starts the plugins:
   * it is called before the browser opens, so the plugins' progress doesn't draw over it.
   */
  async select(reporter: Reporter, options: {
    getResourceDefinitions?: () => Promise<Iterable<ResourceDefinition>>;
    kinds: BrowseKind[];
    message?: string;
    query?: string;
  }): Promise<BrowseItem | null> {
    const kinds = options.kinds.filter((kind) => kind !== 'resource' || options.getResourceDefinitions);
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
        .then((registry) => ResourceCatalog.build(definitions, registry, os));
      return catalog;
    };

    return reporter.promptBrowse({
      kinds,
      message: options.message,
      osLabel: os === 'Darwin' ? 'macOS' : os,
      query: options.query,
      searchResources: kinds.includes('resource')
        ? async (query) => ResourceCatalog.search(await loadCatalog(), query)
        : undefined,
      searchTemplates: kinds.includes('template')
        ? async (query, signal) => TemplateBrowser.search(query, { os, signal })
        : undefined,
    });
  },

  /**
   * The sections of a tab. Templates tab: Popular, then every template (or the results). Resources tab: by category
   * (or the results). All tab: the popular templates and resources, or the matches of both kinds, the kind with an exact
   * match first.
   */
  view(tab: BrowseTab, query: string, templates: null | TemplateBrowserResults, resources: null | ResourceBrowserResults): BrowseView {
    const trimmed = query.trim();
    if (tab === 'template') {
      return templatesView(trimmed, templates);
    }

    if (tab === 'resource') {
      return resourcesView(trimmed, resources);
    }

    const templateMatches = trimmed && templates?.searched ? templates.templates : [];
    const resourceMatches = trimmed && resources?.searched ? resources.resources : [];
    if (templateMatches.length > 0 || resourceMatches.length > 0) {
      const templateSection = section('Templates', exactFirst(templateMatches.map(templateItem), trimmed));
      const resourceSection = section('Resources', resourceMatches.map(resourceItem));
      const isResourceFirst = resourceMatches.some((r) => isExact(resourceItem(r), trimmed))
        && templateMatches.every((t) => !isExact(templateItem(t), trimmed));
      return { sections: nonEmpty(isResourceFirst ? [resourceSection, templateSection] : [templateSection, resourceSection]) };
    }

    const popularTemplates = templates
      ? (templates.popular.length > 0 ? templates.popular : templates.templates).slice(0, POPULAR_IN_ALL)
      : [];
    const popularResources = resources
      ? (resources.popular.length > 0 ? resources.popular : resources.resources).slice(0, POPULAR_IN_ALL)
      : [];
    return {
      footer: 'tab to see every template and resource',
      notice: trimmed && (templates || resources) ? `Nothing matches "${trimmed}". Showing the popular ones.` : undefined,
      sections: nonEmpty([
        section('Popular templates', popularTemplates.map(templateItem)),
        section('Popular resources', popularResources.map(resourceItem)),
      ]),
    };
  },
};

export function itemName(item: BrowseItem): string {
  return item.kind === 'template' ? displayName(item.template) : item.resource.type;
}

/** The second column of a row: the category of a resource (its description when listed by category) */
export function resourceColumn(resource: ResourceSummary, byCategory: boolean): string {
  return byCategory ? (resource.description ?? '') : categoryLabel(resource.category);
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

  const { template } = item;
  return [template.name, template.fullName, displayName(template)].some((name) => name.toLowerCase() === q);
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
