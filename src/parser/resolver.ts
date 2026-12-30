import * as fs from 'node:fs/promises';
import path from 'node:path';
import { isUuid } from '../utils/uuid.js';

import { DashboardApiClient } from '../api/dashboard/index.js';
import type { RegistryTemplate } from '../api/dashboard/types.js';
import { InvalidTargetsError, NoCodifyFilesError } from '../common/errors.js';
import { LoginHelper } from '../connect/login-helper.js';
import { availableKinds, type BrowseItem, Browser, type BrowseKind } from '../browse/browser.js';
import type { ResourceDefinitionMap } from '../plugins/plugin-manager.js';
import { Reporter } from '../ui/reporters/reporter.js';
import { closestMatch } from '../utils/levenshtein.js';
import { type CodifySource, CodifySourceType, templateSource, type TemplateSourceTarget } from './entities.js';
import { CODIFY_FILE_REGEX } from './index.js';
import { pickedCommand } from '../runs/last-run.js';

export type { CodifySource } from './entities.js';
export { CodifySourceType } from './entities.js';

export interface ResolveArgs {
  // What the user passed in (path or document id). Defaults to the current directory.
  location?: string;
  // Return null instead of throwing when nothing is found.
  allowEmpty?: boolean;
  // No location and no codify file in the current directory: let the user pick one of their setups (codify apply /
  // plan, logged in and interactive only). The default dashboard document isn't applied without asking.
  offerBrowser?: boolean;
}

/** How the arguments of `codify install` are read when --resource or --template is passed */
export type TargetKind = 'resource' | 'template';

export interface ResolveTargetsArgs {
  // The positional arguments of `codify install` (at least one): resource types and templates, never files
  targets: string[];
  // --resource / --template: read every target as this kind. Detected otherwise.
  kind?: TargetKind;
  // The resource types of the plugins. Only called when a target can be a resource type (it starts the plugins).
  getResourceTypes: () => Promise<string[]>;
  // A single target that isn't found: let the user pick a template or a resource instead of failing (codify install)
  offerBrowser?: boolean;
  // The plugins' resources, for the browser. Without it the browser only lists templates.
  getResourceDefinitions?: () => Promise<ResourceDefinitionMap>;
}

/** Where the browser can be offered, and what it lists */
export interface BrowserOffer {
  getResourceDefinitions?: () => Promise<ResourceDefinitionMap>;
  kinds: BrowseKind[];
  reporter: Reporter;
}

type TemplateLookup = { error: unknown } | { template: null | RegistryTemplate };

/**
 * Figures out which Codify config a command should run against.
 *
 * Files (apply, plan, destroy, import, refresh...), resolution order:
 *   1. A UUID                  → the Codify dashboard document with that id
 *   2. An existing file        → that file
 *   3. An existing directory   → the codify file inside it (the user is prompted if there are several)
 *   4. Anything else           → NoCodifyFilesError (with a hint to `codify install` for names)
 *
 * If a directory (or the current directory when no location is given) has no codify files:
 *   5. `offerBrowser` set and no location → the setup the user picks (logged in only)
 *   6. Logged in               → the user's default dashboard document
 *   7. Otherwise               → null if `allowEmpty` is set, else NoCodifyFilesError
 *
 * Resource types and templates (`codify install`, `codify browse`): `resolveTargets` and `browse`.
 */
export const CodifyResolver = {
  async resolve(args: ResolveArgs, reporter: Reporter): Promise<CodifySource | null> {
    const location = args.location ?? process.cwd();

    if (isUuid(location)) {
      return { type: CodifySourceType.REMOTE, documentId: location };
    }

    const stat = await fs.stat(path.resolve(location)).catch(() => null);

    if (stat?.isFile()) {
      return { type: CodifySourceType.LOCAL, path: path.resolve(location) };
    }

    if (stat?.isDirectory()) {
      const file = await CodifyResolver.pickFileInDir(location, reporter);
      if (file) {
        return { type: CodifySourceType.LOCAL, path: file };
      }

      return CodifyResolver.resolveFallback(location, args, reporter);
    }

    throw NoCodifyFilesError.notFound(location, !CodifyResolver.looksLikeFile(location));
  },

  /**
   * Resolves the arguments of `codify install`. Each target is read in this order:
   *   1. A resource type of the plugins (`nvm`)
   *   2. A template (`@profile/name` is always a template, `name` only when it isn't a resource type)
   *
   * Any number of each, applied in the order they were passed (the templates are merged like the templates of a
   * file). Codify files belong to `codify apply`: a target that looks like one (a path, a document id) is an error that
   * says so. --resource and --template (`kind`) skip the detection. A resource type that is also the name of a template
   * is returned in `templateNameClashes` so that a hint can be shown.
   */
  async resolveTargets(args: ResolveTargetsArgs, reporter: Reporter): Promise<CodifySource | null> {
    const targets = [...new Set(args.targets.filter(Boolean))];
    if (targets.length === 0) {
      throw new InvalidTargetsError('At least one resource type or template must be specified. Ex: codify install nvm');
    }

    // The browser is only an alternative to a single name that isn't found. It lists the kind that was asked for.
    const offer = (kinds: BrowseKind[]): BrowserOffer | undefined => (args.offerBrowser && targets.length === 1
      ? { getResourceDefinitions: args.getResourceDefinitions, kinds, reporter }
      : undefined);

    if (args.kind === 'resource') {
      return CodifyResolver.resolveResourceTypes(targets, await args.getResourceTypes(), offer(['resource']));
    }

    if (args.kind === 'template') {
      return CodifyResolver.resolveTemplateName(targets, offer(['template']));
    }

    const file = targets.find((target) => CodifyResolver.looksLikeFile(target));
    if (file) {
      throw new InvalidTargetsError(`"${file}" looks like a codify file. codify install takes resource types and templates (ex: codify install nvm). To apply a file, run: codify apply ${file}`);
    }

    return CodifyResolver.resolveResourcesOrTemplate(targets, args.getResourceTypes, offer(['template', 'resource']));
  },

  /**
   * Every target is a template name (--template). With `browser` (a single target), the user can pick another one if it
   * isn't found.
   */
  async resolveTemplateName(targets: string[], browser?: BrowserOffer): Promise<CodifySource> {
    const templates = await Promise.all(targets.map((name) => DashboardApiClient.getTemplate(name)));
    const missing = targets.filter((_, i) => !templates[i]);
    if (missing.length > 0) {
      const error = new InvalidTargetsError(missing.length === 1
        ? `No template named "${missing[0]}" was found in the Codify registry.`
        : `No templates named ${quoteList(missing)} were found in the Codify registry.`);
      return browser ? CodifyResolver.offerBrowser(browser, error, missing[0]) : Promise.reject(error);
    }

    return {
      type: CodifySourceType.TEMPLATE,
      targets: targets.map((location, i) => ({ location, template: templates[i]! })),
      templateNameClashes: [],
    };
  },

  /**
   * Targets that are not files: resource types and templates (any number of each). With `browser`, the user can pick a
   * template or a resource when the (single) target isn't found.
   */
  async resolveResourcesOrTemplate(
    targets: string[],
    getResourceTypes: () => Promise<string[]>,
    browser?: BrowserOffer,
  ): Promise<CodifySource> {
    // Templates are looked up while the plugins start. For names that turn out to be resource types the result is
    // only used for the hint, so errors (ex: offline) are kept instead of thrown.
    const lookups = new Map<string, Promise<TemplateLookup>>(targets.map((target) => [
      target,
      DashboardApiClient.getTemplate(target)
        .then((template): TemplateLookup => ({ template }))
        .catch((error: unknown): TemplateLookup => ({ error })),
    ]));

    const canBeResourceType = targets.some((t) => !t.startsWith('@'));
    const resourceTypes = canBeResourceType ? await getResourceTypes() : [];
    const resources = targets.filter((t) => resourceTypes.includes(t));
    const templateCandidates = targets.filter((t) => !resourceTypes.includes(t));

    const templates = new Map<string, RegistryTemplate>();
    for (const name of templateCandidates) {
      const lookup = await lookups.get(name)!;
      if ('error' in lookup) {
        throw lookup.error;
      }

      if (!lookup.template) {
        const error = NoCodifyFilesError.targetNotFound(name, name.startsWith('@') ? undefined : closestMatch(name, resourceTypes));
        if (browser) {
          return CodifyResolver.offerBrowser(browser, error, name);
        }

        throw error;
      }

      templates.set(name, lookup.template);
    }

    const templateNameClashes: string[] = [];
    for (const name of resources) {
      const lookup = await lookups.get(name)!;
      if ('template' in lookup && lookup.template) {
        templateNameClashes.push(name);
      }
    }

    if (templates.size === 0) {
      return { type: CodifySourceType.RESOURCES, resourceTypes: resources, templateNameClashes };
    }

    // In the order they were passed: the order decides which template wins a conflict when they are merged
    const ordered: TemplateSourceTarget[] = targets.map((target) => {
      const template = templates.get(target);
      return template ? { location: target, template } : { resourceType: target };
    });
    return { type: CodifySourceType.TEMPLATE, targets: ordered, templateNameClashes };
  },

  /** Every target must be a resource type of the plugins (--resource). With `browser`, the user can pick another one. */
  async resolveResourceTypes(targets: string[], resourceTypes: string[], browser?: BrowserOffer): Promise<CodifySource> {
    for (const target of targets) {
      if (!resourceTypes.includes(target)) {
        const suggestion = closestMatch(target, resourceTypes);
        const error = new InvalidTargetsError(`"${target}" is not a resource type supported by the plugins${suggestion ? `. Did you mean "${suggestion}"?` : '.'}`);
        if (browser) {
          return CodifyResolver.offerBrowser(browser, error, target);
        }

        throw error;
      }
    }

    return { type: CodifySourceType.RESOURCES, resourceTypes: targets, templateNameClashes: [] };
  },

  /**
   * True if the target can only be a codify file: a document id or anything that looks like a path (./x, ~/x, a/b,
   * x.jsonc). A bare name (`docker`) is never a file for `codify install`, even with a `docker/` directory here.
   */
  looksLikeFile(target: string): boolean {
    if (isUuid(target)) {
      return true;
    }

    if (target.startsWith('@')) {
      return false;
    }

    return target.includes('/') || target.includes('\\') || target.startsWith('.') || target.startsWith('~')
      || /\.(?:jsonc?|json5|ya?ml)$/.test(target);
  },

  /** Returns the codify file in a directory, prompting the user to choose if there are several. */
  async pickFileInDir(dir: string, reporter: Reporter): Promise<null | string> {
    const codifyFiles = (await fs.readdir(dir))
      .filter((name) => CODIFY_FILE_REGEX.test(name))
      .sort();

    if (codifyFiles.length === 0) {
      return null;
    }

    if (codifyFiles.length === 1) {
      return path.resolve(dir, codifyFiles[0]);
    }

    const answer = await reporter.promptOptions(
      'Multiple codify files found in dir. Please select one:',
      codifyFiles,
    );

    return path.resolve(dir, codifyFiles[answer]);
  },

  /**
   * No codify files on disk. `codify apply` / `codify plan` in the current directory: the setup, template or resource
   * the user picks (their default document is selected first, but never applied without asking). Other commands: the
   * user's default dashboard document, or give up.
   */
  async resolveFallback(dir: string, args: ResolveArgs, reporter: Reporter): Promise<CodifySource | null> {
    const error = NoCodifyFilesError.emptyDir(path.resolve(dir));
    // Only for the current directory: a directory passed with --path is most likely a mistyped path. The user's
    // setups are their configs too (templates and resources are for `codify install`). Not logged in: no setups, so
    // the browser isn't shown and the error says what to do.
    if (args.offerBrowser && !args.location) {
      const source = await CodifyResolver.browse({ kinds: ['setup'], reporter });
      if (!source) {
        throw error;
      }

      return source;
    }

    if (LoginHelper.get()?.isLoggedIn) {
      const documentId = await DashboardApiClient.getDefaultDocumentId();
      if (documentId) {
        return { type: CodifySourceType.REMOTE, documentId };
      }
    }

    if (args.allowEmpty) {
      return null;
    }

    throw error;
  },

  /**
   * Opens the browser instead of failing with `error`: resolves the setup, template or resource the user picks. Throws `error`
   * if the reporter can't show the browser (not interactive, json output) or the user cancels.
   */
  async offerBrowser(offer: BrowserOffer, error: Error, query?: string): Promise<CodifySource> {
    const kinds = availableKinds(offer.kinds, Boolean(offer.getResourceDefinitions));
    const choices = choiceList(kinds);
    const source = await CodifyResolver.browse(offer, {
      message: `${error.message}${/[.!?]$/.test(error.message) ? '' : '.'} Choose ${choices} instead.`,
      query,
    });
    if (!source) {
      throw error;
    }

    return source;
  },

  /**
   * Lets the user pick a setup, a template or a resource, or several templates and resources in select mode (codify
   * browse, codify install, and the fallbacks above). Several picks are applied together in the order they were
   * made, like `codify install <a> <b>`. Resolves null if the browser can't be shown or the user cancels.
   */
  async browse(offer: BrowserOffer, options: { message?: string; query?: string } = {}): Promise<CodifySource | null> {
    const source = await CodifyResolver.browsePick(offer, options);
    const command = source && commandOfSource(source);
    if (command) pickedCommand(command);
    return source;
  },

  /** The browser's pick as a source (browse records it for codify retry) */
  async browsePick(offer: BrowserOffer, options: { message?: string; query?: string } = {}): Promise<CodifySource | null> {
    const items = await Browser.select(offer.reporter, {
      getResourceDefinitions: offer.getResourceDefinitions
        ? async () => (await offer.getResourceDefinitions!()).values()
        : undefined,
      kinds: offer.kinds,
      ...options,
    });
    if (!items || items.length === 0) {
      return null;
    }

    if (items.length > 1) {
      return CodifyResolver.sourceOfPicks(items);
    }

    const [item] = items;
    if (item.kind === 'resource') {
      return { type: CodifySourceType.RESOURCES, resourceTypes: [item.resource.type], templateNameClashes: [] };
    }

    // Applied like `codify apply <document id>`
    if (item.kind === 'setup') {
      return { type: CodifySourceType.REMOTE, documentId: item.setup.id };
    }

    const template = await DashboardApiClient.getTemplate(item.template.fullName);
    if (!template) {
      throw new InvalidTargetsError(`The template "${item.template.fullName}" is no longer available.`);
    }

    return templateSource(template, item.template.fullName);
  },

  /** Several templates and resources picked in select mode: one project, in the order they were picked */
  async sourceOfPicks(items: BrowseItem[]): Promise<CodifySource> {
    const targets = await Promise.all(items.map(async (item): Promise<TemplateSourceTarget> => {
      if (item.kind === 'resource') {
        return { resourceType: item.resource.type };
      }

      if (item.kind === 'setup') {
        throw new InvalidTargetsError('A setup can\'t be applied together with other setups, templates or resources.');
      }

      const template = await DashboardApiClient.getTemplate(item.template.fullName);
      if (!template) {
        throw new InvalidTargetsError(`The template "${item.template.fullName}" is no longer available.`);
      }

      return { location: item.template.fullName, template };
    }));

    if (targets.every((target) => 'resourceType' in target)) {
      return {
        type: CodifySourceType.RESOURCES,
        resourceTypes: targets.map((target) => (target as { resourceType: string }).resourceType),
        templateNameClashes: [],
      };
    }

    return { type: CodifySourceType.TEMPLATE, targets, templateNameClashes: [] };
  },
};

/** The command that applies a source picked in the browser, for codify retry (pickedCommand) */
export function commandOfSource(source: CodifySource): null | string[] {
  switch (source.type) {
    case CodifySourceType.REMOTE: {
      return ['apply', source.documentId];
    }

    case CodifySourceType.RESOURCES: {
      return ['install', ...source.resourceTypes];
    }

    case CodifySourceType.TEMPLATE: {
      return ['install', ...source.targets.map((t) => ('resourceType' in t ? t.resourceType : t.location))];
    }

    default: {
      return null;
    }
  }
}

/** "a template or a resource", "one of your setups, a template or a resource" */
function choiceList(kinds: BrowseKind[]): string {
  const words: Record<BrowseKind, string> = { resource: 'a resource', setup: 'one of your setups', template: 'a template' };
  const names = kinds.map((kind) => words[kind]);
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} or ${names.at(-1)}` : (names[0] ?? 'something');
}

function quoteList(values: string[]): string {
  return values.map((v) => `"${v}"`).join(', ');
}
