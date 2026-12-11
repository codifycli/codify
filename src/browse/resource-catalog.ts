import { ResourceCategory } from '@codifycli/schemas';
import type { OS, ResourceDefinition } from '@codifycli/schemas';

import type { RegistryResourceSummary } from '../api/dashboard/types.js';

import { parameterLabel } from '../ui/parameter-label.js';
import { type OsRelease, OsUtils } from '../utils/os-utils.js';

/** Resources in the Popular section of the browser */
export const POPULAR_RESOURCE_COUNT = 5;

// The registry's categories, in the order they are shown. Typed against the enum, so a category added to the schemas
// fails to compile until it has a label here.
export const CATEGORY_LABELS: Record<ResourceCategory, string> = {
  [ResourceCategory.PACKAGE_MANAGERS]: 'Package managers',
  [ResourceCategory.LANGUAGES_RUNTIMES]: 'Languages & runtimes',
  [ResourceCategory.BUILD_TOOLS]: 'Compilers & build tools',
  [ResourceCategory.EDITORS_IDES]: 'Editors & IDEs',
  [ResourceCategory.AI_TOOLS]: 'AI tools',
  [ResourceCategory.GIT_GITHUB]: 'Git & GitHub',
  [ResourceCategory.SHELL_FILES]: 'Shell & files',
  [ResourceCategory.SSH]: 'SSH',
  [ResourceCategory.CLOUD_INFRASTRUCTURE]: 'Cloud & infrastructure',
  [ResourceCategory.CONTAINERS_VMS]: 'Containers & VMs',
  [ResourceCategory.DATABASES]: 'Databases',
  [ResourceCategory.MOBILE_DEVELOPMENT]: 'Mobile development',
  [ResourceCategory.SYSTEM_DESKTOP]: 'System & desktop',
  [ResourceCategory.PROJECTS_SCRIPTS]: 'Projects & scripts',
  [ResourceCategory.UTILITIES]: 'Utilities',
};
const CATEGORY_ORDER = Object.keys(CATEGORY_LABELS);
const OTHER_CATEGORY = 'Other';

export type ResourceSummary = {
  type: string;
  description: null | string;
  // A ResourceCategory, null when the registry doesn't know the resource (ex: a local plugin) or couldn't be reached
  category: null | string;
  keywords: string[];
  // Labels of the primary parameters: what `codify install <type>` asks for
  asksFor: string[];
  // Listed templates that use the resource (popularity)
  templateCount: number;
}

export type ResourceBrowserResults = {
  // Most used resources (by the templates). Empty while searching.
  popular: ResourceSummary[];
  // Every resource in category order, or the matches of a search (best first)
  resources: ResourceSummary[];
  // The resources are the matches of a search. False when nothing was searched, or nothing matched (every resource is
  // listed instead).
  searched: boolean;
}

export function categoryLabel(category: null | string): string {
  // The registry may send a category this CLI doesn't know yet (a newer plugin): listed under Other
  return (category && (CATEGORY_LABELS as Record<string, string>)[category]) ?? OTHER_CATEGORY;
}

export const ResourceCatalog = {
  /**
   * The resources the plugins support on this OS, with the registry's metadata when it has them. The plugins decide
   * what can be applied; the registry only adds descriptions, categories and popularity.
   */
  build(
    definitions: Iterable<ResourceDefinition>,
    registry: RegistryResourceSummary[],
    os?: 'Darwin' | 'Linux',
    // This Linux distribution: resources that declare others (apt on Fedora) are left out
    distro?: OsRelease,
  ): ResourceSummary[] {
    const byType = new Map(registry.map((r) => [r.type, r]));
    const resources: ResourceSummary[] = [];
    for (const definition of definitions) {
      if (os && definition.operatingSystems && definition.operatingSystems.length > 0
        && !definition.operatingSystems.includes(os as OS)) {
        continue;
      }

      if (os === 'Linux' && !OsUtils.supportsDistro(definition.linuxDistros, distro)) {
        continue;
      }

      const info = byType.get(definition.type);
      resources.push({
        type: definition.type,
        description: info?.description ?? null,
        category: info?.category ?? null,
        keywords: info?.keywords ?? [],
        asksFor: (definition.primaryParameters ?? []).map((name) => parameterLabel(name)),
        templateCount: info?.templateCount ?? 0,
      });
    }

    return ResourceCatalog.sortByCategory(resources);
  },

  /** Category order, then by name. Resources without a category go last. */
  sortByCategory(resources: ResourceSummary[]): ResourceSummary[] {
    const rank = (r: ResourceSummary) => {
      const index = r.category ? CATEGORY_ORDER.indexOf(r.category) : -1;
      return index === -1 ? CATEGORY_ORDER.length : index;
    };

    return [...resources].sort((a, b) => rank(a) - rank(b) || a.type.localeCompare(b.type));
  },

  /**
   * Without a query: the resources used by the most templates, then every resource by category. With a query: the
   * matches, best first (the type itself, then the start of the type, then anywhere in the type, then keywords,
   * description and category), or every resource when nothing matches.
   */
  search(resources: ResourceSummary[], query: string): ResourceBrowserResults {
    const trimmed = query.trim().toLowerCase();
    if (trimmed) {
      const matches = resources
        .map((resource) => ({ rank: matchRank(resource, trimmed), resource }))
        .filter((m): m is { rank: number; resource: ResourceSummary } => m.rank !== null)
        .sort((a, b) => a.rank - b.rank || b.resource.templateCount - a.resource.templateCount
          || a.resource.type.localeCompare(b.resource.type))
        .map((m) => m.resource);
      if (matches.length > 0) {
        return { popular: [], resources: matches, searched: true };
      }
    }

    const popular = resources
      .filter((r) => r.templateCount > 0)
      .sort((a, b) => b.templateCount - a.templateCount || a.type.localeCompare(b.type))
      .slice(0, POPULAR_RESOURCE_COUNT);
    return { popular, resources, searched: false };
  },
};

// Lower is better, null for no match. Every word of the query must be found.
function matchRank(resource: ResourceSummary, query: string): null | number {
  const type = resource.type.toLowerCase();
  if (type === query) return 0;
  if (type.startsWith(query)) return 1;
  if (type.includes(query)) return 2;

  const keywords = resource.keywords.map((k) => k.toLowerCase());
  const text = [type, ...keywords, resource.description ?? '', categoryLabel(resource.category)].join(' ').toLowerCase();
  const words = query.split(/\s+/);
  if (words.some((word) => !text.includes(word))) {
    return null;
  }

  return words.some((word) => keywords.some((keyword) => keyword.startsWith(word))) ? 3 : 4;
}
