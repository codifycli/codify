import { Config } from '@codifycli/schemas';

import type { RegistryTemplate } from '../api/dashboard/types.js';
import { SourceMapCache } from './source-maps.js';

export interface InMemoryFile {
  contents: string;
  filePath: string;
  fileType: FileType;
}

export interface ParsedConfig {
  contents: Config;
  sourceMapKey: string;
}

export interface LanguageSpecificParser {
  parse(file: InMemoryFile, sourceMaps: SourceMapCache): ParsedConfig[];
}

export enum FileType {
  JSON = 'json',
  YAML = 'yaml',
  JSON5 = 'json5',
  JSONC = 'jsonc',
  REMOTE = 'remote',
}

/** Where a project was loaded from. Decided once by the CodifyResolver. */
export enum CodifySourceType {
  // A codify file on disk (absolute path)
  LOCAL = 'local',
  // A remote file stored in the Codify dashboard (document id)
  REMOTE = 'remote',
  // A public template from the Codify registry
  TEMPLATE = 'template',
  // Resource types passed on the command line (`codify install nvm pyenv`)
  RESOURCES = 'resources',
}

export type CodifySource =
  | { type: CodifySourceType.REMOTE; documentId: string }
  | { type: CodifySourceType.LOCAL; path: string }
  // One or more templates, with resource types if some were passed as well (`codify install @codify/web docker`). The
  // targets are in the order they were passed. templateNameClashes: see RESOURCES.
  | { type: CodifySourceType.TEMPLATE; targets: TemplateSourceTarget[]; templateNameClashes: string[] }
  // resourceTypes are unique and in the order they were passed. templateNameClashes are the resource types that are also
  // the name of a template (the resource was used).
  | { type: CodifySourceType.RESOURCES; resourceTypes: string[]; templateNameClashes: string[] };

/** A target of a template source: a template (location is what the user passed in: `name` or `@profile/name`) or a resource type */
export type TemplateSourceTarget = { location: string; template: RegistryTemplate } | { resourceType: string };

/** The templates of a source (none for files, documents and resource types) */
export function sourceTemplates(source: CodifySource | null | undefined): Array<{ location: string; template: RegistryTemplate }> {
  if (source?.type !== CodifySourceType.TEMPLATE) return [];
  return source.targets.filter((t): t is { location: string; template: RegistryTemplate } => 'template' in t);
}

/** A source with a single template */
export function templateSource(template: RegistryTemplate, location: string): CodifySource {
  return { type: CodifySourceType.TEMPLATE, targets: [{ location, template }], templateNameClashes: [] };
}
