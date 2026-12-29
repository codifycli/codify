import { Config } from '@codifycli/schemas';

export interface RemoteDocument {
  id: string;
  contents: Array<Config>
}

export interface RegistryTemplate {
  id: string;
  name: string;
  displayName: string;
  description: string | null;
  // Raw JSONC contents of the template (as authored in the dashboard editor)
  rawConfigs: string;
  // Added with template versions. Older API responses don't have them.
  profileName?: string;
  // `@profile/name`
  fullName?: string;
  // The version returned (the pinned one, or the latest)
  version?: null | string;
  versionId?: null | string;
  latestVersion?: null | string;
  // Where the template is listed (macOS, linux). Older API responses don't have it; empty means every OS.
  os?: string[];
}

/** A template in a list (GET /v1/templates): no contents, fetch the template itself (getTemplate) for those. */
export interface TemplateSummary {
  id: string;
  name: string;
  profileName: string;
  // `@profile/name`: what `codify apply` takes
  fullName: string;
  displayName: null | string;
  description: null | string;
  category: null | string;
  tags: string[];
  // The marketplace's names: macOS, linux. Empty means every OS.
  os: string[];
  applyCount: number;
  weeklyApplies: number;
  ratingAvg: null | number;
  ratingCount: number;
  // Resources of the latest version that run scripts (actions, ...)
  scriptCount: number;
  resourceTypes: string[];
  version: null | string;
}

export type TemplateSort = 'most_used' | 'newest' | 'relevance' | 'top_rated' | 'trending';

export interface TemplateList {
  templates: TemplateSummary[];
  // Number of matches (can be more than `templates`)
  total: number;
}

/** A resource of the registry, as listed by GET /v1/resources */
export interface RegistryResourceSummary {
  type: string;
  description: null | string;
  // ResourceCategory of @codifycli/schemas (ex: package-managers)
  category: null | string;
  keywords: string[];
  // Darwin, Linux. Empty means every OS.
  os: string[];
  // Listed templates that use the resource (for the OS asked for, if any)
  templateCount: number;
}

/** A dashboard document the user can open, as the browser lists it (`GET /v1/documents`) */
export interface DocumentSummary {
  id: string;
  /** The user's default document */
  isDefault: boolean;
  name: string;
  /** The user's own document; otherwise it is shared with them or one of their organizations */
  owned: boolean;
  /** Who shared it (null for the user's own) */
  ownerName: null | string;
  /** The resource types and template sources it declares, in order */
  resources: string[];
  updatedAt: null | string;
}

/** GET /v1/documents/:id/text */
export interface DocumentText {
  id: string;
  name: string;
  /** The user's own document. Only the owner can delete it. */
  owned: boolean;
  trashed: boolean;
  /** As stored, with its comments */
  text: string;
}
