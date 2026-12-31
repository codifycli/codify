import type { DeferredTemplate } from '../templates/local-template.js';
import { LinuxDistro, OS, PlanRequestData, type ResourceDefinition, ResourceOperation, ResourceOs, type ResourceTarget, ValidateResponseData } from '@codifycli/schemas';
import * as os from 'node:os'

import {
  LinuxDistroNotSupportedError,
  OperatingSystemNotSupportedError,
  PluginValidationError,
  PluginValidationErrorParams,
  TypeNotFoundError
} from '../common/errors.js';
import { ctx } from '../events/context.js';
import { type CodifySource, CodifySourceType, sourceTemplates } from '../parser/entities.js';
import { SourceMapCache } from '../parser/source-maps.js';
import { ResourceDefinitionMap } from '../plugins/plugin-manager.js';
import { Host } from '../targets/host.js';
import { resolveTarget, templateTarget } from '../targets/target-resolver.js';
import {
  DEFAULT_WSL_TARGET,
  isTargetMatchingQualifier,
  isWslTarget,
  parseQualifiedReference,
  resourceKey,
  targetNodeOs,
  targetOs,
  WINDOWS_TARGET,
  WSL_RESOURCE_TYPE,
  wslDistroOf,
} from '../targets/target.js';
import { DependencyGraphResolver } from '../utils/dependency-graph-resolver.js';
import { groupBy } from '../utils/index.js';
import { type OsRelease, OsUtils } from '../utils/os-utils.js';
import { ConfigBlock, ConfigType } from './config.js';
import { NoticeConfig } from './notice-config.js';
import { type Plan } from './plan.js';
import { ProjectConfig } from './project-config.js';
import { ResourceConfig, ResourceOrigin } from './resource-config.js';
import { TemplateConfig } from './template-config.js';
import { VariableConfig } from './variable-config.js';

/** A virtual resource (ex: node) after it was resolved. See VirtualResourceResolver. */
export interface VirtualResolution {
  id: string;
  type: string;
  // The virtual resource's target (Windows hosts only)
  target?: ResourceTarget;
  // Keys of the resources it resolved to (added or merged into a declared one). Empty when it was satisfied.
  resourceIds: string[];
  // The ones that were added for it (not declared). A destroy only removes items from them.
  addedIds: string[];
  // What is already installed (ex: { item: 'node', by: '24.1.0 (~/.local/share/mise/...)' })
  satisfied: Array<{ item: string; by: string }>;
}

const OS_NAMES: Partial<Record<string, string>> = {[OS.Darwin]: 'macOS', [OS.Linux]: 'Linux', [OS.Windows]: 'Windows'};

export class Project {
  projectConfig: ProjectConfig | null;
  resourceConfigs: ResourceConfig[];
  // Template declarations in the project file. They are expanded into resourceConfigs by the TemplateExpander.
  templateConfigs: TemplateConfig[] = [];
  // Variable declarations in the project file. Variables of templates are not added here (they are scoped to the template)
  variableConfigs: VariableConfig[] = [];
  // Notices of the project file and, once the templates are expanded, of every template (in declaration order)
  noticeConfigs: NoticeConfig[] = [];
  // Resource, template, variable and notice declarations in the order they were declared. Needed to resolve variables
  // and to expand templates in place.
  declarations: Array<NoticeConfig | ResourceConfig | TemplateConfig | VariableConfig> = [];
  // Ids of the resources that were removed because they don't apply (os, distro or when). Notices can reference them.
  removedResourceIds = new Set<string>();
  // Qualified names of the variables that are referenced (${{ name }}) but not declared. Shown as a warning.
  implicitVariables: string[] = [];
  // Local includes (./api/codify.jsonc) whose file doesn't exist yet, ex: in a repository this apply clones. The apply
  // plans them in another round once the file is there. Set by the TemplateExpander.
  deferredTemplates: DeferredTemplate[] = [];
  templatesExpanded = false;
  // Ids of every template declaration (including nested ones). Set by the TemplateExpander.
  templateIds = new Set<string>();
  stateConfigs: ResourceConfig[] | null = null;
  evaluationOrder: null | string[] = null;
  // Virtual resources (ex: node) that were resolved to other resources and removed from resourceConfigs. References to
  // them (dependsOn, requires) point to the resources they resolved to.
  virtualResolutions: VirtualResolution[] = [];
  /**
   * Windows hosts: the WSL distro resources without a distro go to (`wsl` becomes `wsl:<distro>`), whether it exists,
   * and why it was picked (src/wsl/wsl-session.ts). Undefined until it is picked, and off Windows.
   */
  wslDistro?: { distro: string; exists: boolean; reason?: string };

  codifyFiles: string[];
  // Where this project was loaded from. Null for projects built in memory (empty projects, json configs, etc.)
  source: CodifySource | null = null;

  sourceMaps?: SourceMapCache;
  planRequestsCache?: Map<string, PlanRequestData>

  isDestroyProject = false;

  static empty(): Project {
    return Project.create([], []);
  }

  static create(configs: ConfigBlock[], codifyFiles: string[], sourceMaps?: SourceMapCache): Project {
    const projectConfigs = configs.filter((u) => u.configClass === ConfigType.PROJECT);
    if (projectConfigs.length > 1) {
      throw new Error(`Only one project config can be specified. Found ${projectConfigs.length}. \n\n
${JSON.stringify(projectConfigs, null, 2)}`);
    }

    const project = new Project(
      (projectConfigs[0] as ProjectConfig) ?? null,
      configs.filter((u) => u.configClass === ConfigType.RESOURCE) as ResourceConfig[],
      codifyFiles,
      sourceMaps,
    );

    project.templateConfigs = configs.filter((u) => u.configClass === ConfigType.TEMPLATE) as TemplateConfig[];
    project.variableConfigs = configs.filter((u) => u.configClass === ConfigType.VARIABLE) as VariableConfig[];
    project.noticeConfigs = configs.filter((u) => u.configClass === ConfigType.NOTICE) as NoticeConfig[];
    project.declarations = configs.filter((u) =>
      u.configClass === ConfigType.RESOURCE
      || u.configClass === ConfigType.TEMPLATE
      || u.configClass === ConfigType.VARIABLE
      || u.configClass === ConfigType.NOTICE
    ) as Array<NoticeConfig | ResourceConfig | TemplateConfig | VariableConfig>;

    return project;
  }

  constructor(projectConfig: ProjectConfig | null, resourceConfigs: ResourceConfig[], codifyFiles: string[], sourceMaps?: SourceMapCache) {
    this.projectConfig = projectConfig;
    this.resourceConfigs = resourceConfigs;
    this.sourceMaps = sourceMaps;
    this.codifyFiles = codifyFiles;

    this.addUniqueNamesForDuplicateResources()
  }

  hasTemplates(): boolean {
    return this.templateConfigs.length > 0;
  }

  /** Replaces the declared resources with the expanded list (project resources + the resources of every template). */
  setExpandedResources(resourceConfigs: ResourceConfig[]): void {
    this.resourceConfigs = resourceConfigs;
    this.planRequestsCache = undefined;
    this.templatesExpanded = true;
  }

  /**
   * Removes the resources whose `when` condition doesn't match (resolved by the VariableResolver). dependsOn references
   * to them are removed like for the os filter, so that resources can depend on resources of another branch.
   * @param removedResourceIds resources that were removed because of their condition
   * @param removedTemplateIds template declarations that were not expanded because of their condition
   */
  removeConditionalDeclarations(removedResourceIds: string[], removedTemplateIds: string[]): void {
    // Templates that were not expanded still exist: references to them resolve to nothing
    for (const id of removedTemplateIds) {
      this.templateIds.add(id);
    }

    if (removedResourceIds.length === 0) {
      return;
    }

    for (const id of removedResourceIds) {
      this.removedResourceIds.add(id);
    }

    this.pruneDependsOnForRemovedResources(new Set([...this.resourceConfigs.map((r) => r.id), ...removedResourceIds]));
  }

  isEmpty(): boolean {
    return this.resourceConfigs.length === 0;
  }

  exists(): boolean {
    return this.codifyFiles.length > 0;
  }

  isStateful(): boolean {
    return this.stateConfigs !== null && this.stateConfigs !== undefined && this.stateConfigs.length > 0;
  }

  isRemote(): boolean {
    return this.source?.type === CodifySourceType.REMOTE;
  }

  isTemplate(): boolean {
    return this.source?.type === CodifySourceType.TEMPLATE;
  }

  /** The templates passed on the command line (`codify install a b`), comma separated. Undefined for files. */
  get templateName(): string | undefined {
    const templates = sourceTemplates(this.source);
    return templates.length > 0 ? templates.map((t) => t.template.name).join(', ') : undefined;
  }

  filterInPlace(ids: string[]): Project {
    this.resourceConfigs = this.resourceConfigs.filter((r) => ids.find((id) => r.id.includes(id)));
    this.stateConfigs = this.stateConfigs?.filter((s) => ids.includes(s.id)) ?? null;

    return this;
  }

  add(...configs: ResourceConfig[]): Project {
    this.resourceConfigs.push(...configs);

    return this;
  }

  /** @param id the key of the resource (ResourceConfig.key: the id off Windows) */
  getPlanRequest(id: string): PlanRequestData | undefined {
    // One time build a cache for plan requests to make it more efficient
    if (!this.planRequestsCache) {
      const { resourceConfigs, stateConfigs } = this
      const stateOnlyConfigs = stateConfigs?.filter((s) =>
        !resourceConfigs.some((r) => r.key === s.key)
      )

      const inputRequests = [
        ...resourceConfigs.map((r) => [
            r.key,
            <PlanRequestData>{
              isStateful: this.isStateful(),
              core: r.toJson().core,
              desired: r.toJson().parameters,
              state: stateConfigs?.find((s) => s.key === r.key)?.toJson().parameters,
            }
          ] as const),
        ...(stateOnlyConfigs?.map((s) => [
            s.key,
            <PlanRequestData>{
              isStateful: this.isStateful(),
              core: s.toJson().core,
              desired: undefined,
              state: s.toJson().parameters,
            }
          ] as const) ?? [])
      ]

      this.planRequestsCache = new Map(inputRequests)
    }

    return this.planRequestsCache.get(id);
  }

  /** The resource (or, for a destroy, the state) with this key */
  findByKey(key: string): ResourceConfig | undefined {
    return this.resourceConfigs.find((r) => r.key === key) ?? this.stateConfigs?.find((s) => s.key === key);
  }

  toDestroyProject(): Project {
    const uninstallProject = new Project(
      this.projectConfig,
      this.resourceConfigs,
      this.codifyFiles,
      this.sourceMaps,
    )

    uninstallProject.source = this.source;
    uninstallProject.virtualResolutions = this.virtualResolutions;
    uninstallProject.stateConfigs = uninstallProject.resourceConfigs;
    uninstallProject.resourceConfigs = [];
    uninstallProject.isDestroyProject = true;

    return uninstallProject;
  }

  /**
   * Destroy projects only: remove some items of a resource (ex: a few homebrew formulae) instead of destroying it. The
   * resource is planned in stateful mode with `state` (the items to remove are in it) and `desired` (they aren't), so
   * the plugin plans a modify that removes only those items. Parameters that aren't in `state` aren't managed.
   */
  setItemRemoval(id: string, state: Record<string, unknown>, desired: Record<string, unknown>): void {
    const stateConfig = this.stateConfigs?.find((s) => s.key === id);
    if (!this.isDestroyProject || !stateConfig) {
      throw new Error(`Internal error: ${id} is not a resource being destroyed`);
    }

    const core = stateConfig.core();
    stateConfig.parameters = { ...state };
    stateConfig.raw = { ...core, ...state };

    const desiredConfig = new ResourceConfig({ ...core, ...desired });
    desiredConfig.declaredTarget = stateConfig.declaredTarget;
    desiredConfig.target = stateConfig.target;
    this.resourceConfigs = [
      ...this.resourceConfigs.filter((r) => r.key !== id),
      desiredConfig,
    ];
    this.planRequestsCache = undefined;
  }

  /** Replaces a virtual resource by the resources it resolved to, at its position (VirtualResourceResolver). */
  replaceVirtualResource(virtual: ResourceConfig, resources: ResourceConfig[], resolution: VirtualResolution): void {
    const index = this.resourceConfigs.indexOf(virtual);
    if (index === -1) {
      throw new Error(`Internal error: ${virtual.id} is not a resource of the project`);
    }

    this.resourceConfigs.splice(index, 1, ...resources);
    this.virtualResolutions.push(resolution);
    this.planRequestsCache = undefined;
  }

  /** Destroy projects only: leave a resource out of the destroy (the user chose to remove nothing). */
  removeFromDestroy(id: string): void {
    this.stateConfigs = this.stateConfigs?.filter((s) => s.key !== id) ?? null;
    this.resourceConfigs = this.resourceConfigs.filter((r) => r.key !== id);
    this.evaluationOrder = this.evaluationOrder?.filter((e) => e !== id) ?? null;
    this.planRequestsCache = undefined;
  }

  /**
   * The resources whose dependencies decide the evaluation order. A destroy project keeps every resource in the state
   * (resources that only remove some items also have a desired config).
   */
  get dependencyConfigs(): ResourceConfig[] {
    return this.isDestroyProject ? (this.stateConfigs ?? []) : this.resourceConfigs;
  }

  findAll(type: string, name?: string): ResourceConfig[] {
    return this.resourceConfigs.filter((r) =>
      name
        ? r.isSame(type, name)
        : r.type === type
    );
  }

  findSpecific(type: string, name?: string): ResourceConfig | null {
    return this.resourceConfigs.find((r) => r.isSame(type, name)) ?? null;
  }

  /**
   * Adds a default config (ex: { type: 'homebrew' }) for every type that a resource requires but the project doesn't
   * declare, transitively (cursor requires homebrew, which requires xcode-tools). Must run before
   * {@link resolveDependenciesAndCalculateEvalOrder}: required resources become dependencies of the resources that need
   * them. Returns the added resources.
   *
   * Targets (Windows hosts): a required resource goes to the target of the resource that requires it, and is only
   * present when that target has it. Resources going to WSL use what their definition requires on Linux. When a
   * resource goes to WSL and the project has no `wsl` resource, one is added (required by those resources).
   */
  addRequiredResources(resourceDefinitions: ResourceDefinitionMap): ResourceConfig[] {
    const typeIn = (type: string, target?: ResourceTarget) => `${target ?? ''}|${type}`;
    // A virtual resource that was resolved (ex: node) is present: the resources it resolved to stand for it
    const presentTypes = new Set([
      ...this.resourceConfigs.map((r) => typeIn(r.type, r.target)),
      ...this.virtualResolutions.map((v) => typeIn(v.type, v.target)),
    ]);
    const added = new Map<string, ResourceConfig>();
    const queue = [...this.resourceConfigs];

    const requireType = (type: string, target: ResourceTarget | undefined, requiredBy: string) => {
      const key = typeIn(type, target);
      if (presentTypes.has(key) && !added.has(key)) {
        return; // Declared in the config
      }

      let required = added.get(key);
      if (!required) {
        required = new ResourceConfig({ type });
        required.target = target;
        presentTypes.add(key);
        added.set(key, required);
        queue.push(required);
      }

      required.requiredBy.push(requiredBy);
      ctx.debug(`Adding "${resourceKey(type, target)}" because it is required by "${requiredBy}"`);
    };

    // WSL itself, for the resources that go to WSL (Windows hosts). Skipped while no plugin defines it, and when the
    // picked distro exists already (WSL is installed and has it). It installs the picked distro.
    const picked = this.wslDistro;
    if (Host.isWindows() && resourceDefinitions.has(WSL_RESOURCE_TYPE) && !picked?.exists) {
      for (const resource of this.resourceConfigs) {
        if (isWslTarget(resource.target) && (!picked || wslDistroOf(resource.target) === picked.distro)) {
          requireType(WSL_RESOURCE_TYPE, WINDOWS_TARGET, resource.id);
        }
      }

      const wsl = added.get(typeIn(WSL_RESOURCE_TYPE, WINDOWS_TARGET));
      if (wsl && picked && wsl.parameters.distribution === undefined) {
        wsl.setParameter('distribution', picked.distro);
      }
    }

    while (queue.length > 0) {
      const resource = queue.shift()!;

      for (const type of requiredTypes(resource.type, resourceDefinitions, resource.target)) {
        requireType(type, resource.target, resource.id);
      }
    }

    // Prerequisites of prerequisites go first (xcode-tools before homebrew) so the stable sort keeps them in that order.
    this.resourceConfigs.unshift(...[...added.values()].reverse());
    return [...added.values()];
  }

  /**
   * Decides where each resource goes (src/targets/target-resolver.ts) once the definitions are known, before the os and
   * distro filters. On macOS and Linux `target: windows` resources (and `wsl` ones on macOS) are left out like a
   * resource whose `os` doesn't match, and nothing gets a target. On Windows every resource gets one.
   */
  resolveTargets(resourceDefinitions: ResourceDefinitionMap): void {
    const hostOs = Host.os();
    const before = new Set(this.resourceConfigs.map((r) => r.id));

    if (Host.isWindows()) {
      for (const r of this.resourceConfigs) {
        r.target = resolveTarget({
          declared: r.declaredTarget,
          inherited: templateTarget(r.origins[0]?.templates ?? []),
          operatingSystems: resourceDefinitions.get(r.type)?.operatingSystems,
          hostOs,
        }).target;
      }

      // The same type declared once per target is two resources. Same target: numeric names, like today. With
      // templates, the TemplateResourceMerger names them once duplicates are merged.
      if (this.resourceConfigs.every((r) => !r.isFromTemplate)) {
        this.addUniqueNamesForDuplicateResources();
      }
      this.planRequestsCache = undefined;
      return;
    }

    const isIncluded = (declared: ResourceTarget | undefined, inherited?: ResourceTarget) =>
      resolveTarget({ declared, inherited, hostOs }).include;

    this.resourceConfigs = this.resourceConfigs.filter((r) => {
      if (r.declaredTarget) {
        return isIncluded(r.declaredTarget);
      }

      // A template's target applies to every resource inside it: keep the ways it was included that still apply
      return this.filterOrigins(r, (template) => isIncluded(template.target));
    });
    this.noticeConfigs = this.noticeConfigs.filter((n) => this.filterOrigins(n, (template) => isIncluded(template.target)));

    // Qualified references point to this machine (wsl: on Linux) or to nothing (windows:)
    const unqualify = (refs: string[]) => refs.flatMap((reference) => {
      const { ref, target } = parseQualifiedReference(reference);
      if (!target) return [reference];
      return isIncluded(target) ? [ref] : [];
    });
    for (const r of this.resourceConfigs) {
      r.dependsOn = unqualify(r.dependsOn);
      r.inheritedDependsOn = unqualify(r.inheritedDependsOn);
    }

    for (const n of this.noticeConfigs) {
      n.dependsOn = unqualify(n.dependsOn);
    }

    this.pruneDependsOnForRemovedResources(before);
    this.planRequestsCache = undefined;
  }

  /**
   * Windows hosts: the distro WSL resources without one go to, once it is picked (src/wsl/distro-selection.ts).
   * `wsl` targets become `wsl:<distro>`; `wsl:` references in dependsOn still match every WSL target.
   */
  useWslDistro(selection: { distro: string; exists: boolean; reason?: string }): void {
    this.wslDistro = selection;
    const target = `${DEFAULT_WSL_TARGET}:${selection.distro}` as ResourceTarget;
    for (const r of [...this.resourceConfigs, ...(this.stateConfigs ?? [])]) {
      if (r.target === DEFAULT_WSL_TARGET) {
        r.target = target;
      }
    }

    this.planRequestsCache = undefined;
  }

  validateTypeIds(resourceDefinitions: ResourceDefinitionMap) {
    const invalidConfigs = this.resourceConfigs.filter((c) => !resourceDefinitions.has(c.type));

    if (invalidConfigs.length > 0) {
      throw new TypeNotFoundError(invalidConfigs, this.sourceMaps);
    }
  }

  async validateOsAndDistro(resourceDefinitions: ResourceDefinitionMap) {
    const {os: osInvalid, distro: distroInvalid} = await this.unsupportedResources(resourceDefinitions);
    if (osInvalid.length > 0) {
      throw new OperatingSystemNotSupportedError(osInvalid, this.sourceMaps);
    }

    if (distroInvalid.length > 0) {
      throw new LinuxDistroNotSupportedError(distroInvalid, this.sourceMaps);
    }
  }

  /**
   * Leaves out the resources whose type doesn't run on this OS or Linux distribution (a setup made on a Mac, tested on
   * Linux), so the rest is still planned. Returns a warning for each. Resources named on the command line
   * (`codify install X`) are kept: validation then says that X doesn't run here.
   */
  async removeUnsupportedResources(resourceDefinitions: ResourceDefinitionMap): Promise<string[]> {
    const {os: osInvalid, distro: distroInvalid} = await this.unsupportedResources(resourceDefinitions);
    const skipped = [...osInvalid, ...distroInvalid].filter((c) => !c.namedOnCommandLine);
    if (skipped.length === 0) {
      return [];
    }

    const before = new Set(this.resourceConfigs.map((r) => r.id));
    const removed = new Set(skipped);
    this.resourceConfigs = this.resourceConfigs.filter((r) => !removed.has(r));
    this.pruneDependsOnForRemovedResources(before);

    const where = (c: ResourceConfig) => {
      const target = c.target ? targetNodeOs(c.target) : os.type() as OS;
      return distroInvalid.includes(c) ? 'this Linux distribution' : OS_NAMES[target] ?? target;
    };

    return skipped.map((c) => `${c.id} was skipped: ${c.type} doesn't run on ${where(c)}.`);
  }

  private async unsupportedResources(resourceDefinitions: ResourceDefinitionMap): Promise<{os: ResourceConfig[]; distro: ResourceConfig[]}> {
    // Resources with a target (Windows hosts) are checked against the OS of their target: a WSL resource runs on Linux
    const osInvalid = this.resourceConfigs.filter((c) => {
      const operatingSystems = resourceDefinitions.get(c.type)?.operatingSystems;
      if (!operatingSystems) {
        return false;
      }

      return !operatingSystems.includes(c.target ? targetNodeOs(c.target) : os.type() as OS);
    });

    if (Host.isWindows()) {
      const distro = (await this.unsupportedInTargetDistro(resourceDefinitions)).filter((c) => !osInvalid.includes(c));
      return {os: osInvalid, distro};
    }

    if (os.type() === OS.Linux) {
      // A distribution Codify can't read isn't checked: the plan finds what doesn't work
      const currentDistro = await OsUtils.getOsRelease();
      const distro = this.resourceConfigs.filter((c) => {
        const distros = resourceDefinitions.get(c.type)?.linuxDistros;
        // Families (debian-based, rpm-based, arch-based) and ID_LIKE included
        return !osInvalid.includes(c) && !OsUtils.supportsDistro(distros, currentDistro);
      });
      return {os: osInvalid, distro};
    }

    return {os: osInvalid, distro: []};
  }

  removeResourcesUsingOsFilter() {
    const before = new Set(this.resourceConfigs.map((r) => r.id));
    const hostOs = Host.os();
    // A resource with a target sees the OS of its target (a WSL resource sees linux)
    const isOsMatching = (osFilter: ResourceOs[] | undefined, oses: ResourceOs[]) => !osFilter || osFilter.some((o) => oses.includes(o));

    this.resourceConfigs = this.resourceConfigs.filter((r) => {
      const currentOs = [r.target ? targetOs(r.target) : hostOs];
      if (!isOsMatching(r.os, currentOs)) {
        return false;
      }

      // os declared on a template applies to every resource inside it. Keep the resource if any of the ways it was
      // included still applies.
      return this.filterOrigins(r, (template) => isOsMatching(template.os, currentOs));
    });
    this.noticeConfigs = this.noticeConfigs.filter((n) => {
      const oses = this.noticeOses(n);
      return isOsMatching(n.os, oses) && this.filterOrigins(n, (template) => isOsMatching(template.os, oses));
    });
    this.pruneDependsOnForRemovedResources(before);
  }

  async removeResourcesUsingDistroFilter() {
    if (Host.isWindows()) {
      await this.removeResourcesUsingTargetDistroFilter();
      return;
    }

    if (!OsUtils.isLinux()) {
      return;
    }

    const currentDistro = await OsUtils.getOsRelease();
    if (!currentDistro?.id) {
      return;
    }

    const before = new Set(this.resourceConfigs.map((r) => r.id));
    const matchesDistro = (distro?: string[]) => !distro
      || distro.length === 0
      || distro.some((d) => OsUtils.distroMatches(d as LinuxDistro, currentDistro));

    this.resourceConfigs = this.resourceConfigs.filter((r) =>
      matchesDistro(r.distro) && this.filterOrigins(r, (template) => matchesDistro(template.distro))
    );
    this.noticeConfigs = this.noticeConfigs.filter((n) =>
      matchesDistro(n.distro) && this.filterOrigins(n, (template) => matchesDistro(template.distro))
    );
    this.pruneDependsOnForRemovedResources(before);
  }

  /**
   * Resolves which resources were included through a template declaration. Matches the template id
   * (template.<name>), the template type (template) or the template name. Returns their keys.
   */
  getTemplateResourceIds(idOrTypeOrName: string): string[] {
    const matches = (o: ResourceOrigin) => o.templates.some((t) =>
      t.id === idOrTypeOrName || (idOrTypeOrName === ConfigType.TEMPLATE) || (t.name !== undefined && t.name === idOrTypeOrName)
    );

    return this.resourceConfigs
      .filter((r) => r.origins.some((o) => matches(o)))
      .map((r) => r.key);
  }

  /**
   * The ids of the resources a dependsOn reference of a notice points to (same references as the dependsOn of a
   * resource). Empty if the reference was declared but doesn't apply here (os, distro or when). Null if nothing with
   * that id, type or name was declared.
   */
  resolveNoticeReference(ref: string): null | string[] {
    const resourceMap = new Map(this.resourceConfigs.map((r) => [r.key, r] as const));
    try {
      const ids = this.getMatchingResourceIds(resourceMap, ref);
      if (ids !== null) {
        return ids;
      }
    } catch {
      // Not found among the remaining resources
    }

    const unqualified = parseQualifiedReference(ref).ref;
    const removed = [...this.removedResourceIds].some((id) => id === unqualified || id.startsWith(`${unqualified}.`) || id.endsWith(`.${unqualified}`));
    return removed ? [] : null;
  }

  /**
   * Gives resources that share an id (same type and no name) unique numeric names, in declaration order. Resources
   * that share an explicit name can't be told apart and throw.
   */
  assignUniqueNamesForDuplicateResources() {
    this.addUniqueNamesForDuplicateResources();
    this.planRequestsCache = undefined;
  }

  resolveDependenciesAndCalculateEvalOrder(resourceDefinitions?: ResourceDefinitionMap) {
    this.resolveResourceDependencies(resourceDefinitions);
    this.calculateEvaluationOrder();
  }

  handlePluginResourceValidationResults(results: ValidateResponseData[]) {
    const resultsFlattened = results.flatMap((r) => r.resourceValidations);

    const invalidResults = resultsFlattened.filter((r) => !r.isValid);
    if (invalidResults.length > 0) {
      const resourceErrors: PluginValidationErrorParams = invalidResults.map((r,) => ({
        customErrorMessage: r.customValidationErrorMessage,
        resource: this.findSpecific(r.resourceType, r.resourceName)!,
        schemaErrors: r.schemaValidationErrors,
      }))

      throw new PluginValidationError(resourceErrors, this.sourceMaps);
    }
  }

  removeNoopFromEvaluationOrder(plan: Plan) {
    this.evaluationOrder = this.evaluationOrder?.filter((id) =>
      plan.getResourcePlan(id)?.operation !== ResourceOperation.NOOP,
    ) ?? null;
  }

  private resolveResourceDependencies(resourceDefinitions?: ResourceDefinitionMap) {
    const configs = this.dependencyConfigs;
    const resourceMap = new Map(configs.map((r) => [r.key, r] as const));
    // Every resource going to WSL waits for the wsl resource that creates its distro (Windows hosts)
    const wslResources = configs.filter((r) => r.type === WSL_RESOURCE_TYPE && r.target === WINDOWS_TARGET);

    for (const r of configs) {
      // User specified dependencies are hard dependencies. They must be present.
      r.addDependenciesFromDependsOn((idOrType) => this.getMatchingResourceIds(resourceMap, idOrType, r));
      r.addDependenciesBasedOnParameters((id) => this.findReferencedKey(resourceMap, id, r));

      // Plugin dependencies are soft dependencies. They only activate if the dependent resource is present.
      // Required types are added by addRequiredResources(), so they are present here unless their plugin isn't loaded.
      // Both only order resources of the same target.
      const dependencyTypes = new Set([
        ...resourceDefinitions?.get(r.type)?.dependencies ?? [],
        ...(resourceDefinitions ? requiredTypes(r.type, resourceDefinitions, r.target) : []),
      ]);
      r.addDependencies([
        ...[...resourceMap.values()]
          .filter((other) => other.key !== r.key && other.target === r.target && dependencyTypes.has(other.type))
          .map((other) => other.key),
        // A required virtual resource (ex: node for pnpm) is the resources it resolved to
        ...this.virtualResolutions
          .filter((v) => dependencyTypes.has(v.type) && v.target === r.target)
          .flatMap((v) => v.resourceIds)
          .filter((id) => id !== r.key && resourceMap.has(id)),
        ...(isWslTarget(r.target) ? wslResources.map((w) => w.key) : []),
      ]);
    }
  }

  private calculateEvaluationOrder() {
    // Destroy in the opposite order: a resource is removed before the resources it depends on (ex: uv before homebrew)
    if (this.isDestroyProject) {
      this.evaluationOrder = DependencyGraphResolver.calculateDependencyList(
        this.dependencyConfigs,
        (r) => r.key,
        (r) => r.dependencyIds
      ).reverse();

      ctx.debug(`Resource Evaluation Order (destroy):\n${this.evaluationOrder.join(',\n')}`);
      return;
    }

    const resourceOrder = DependencyGraphResolver.calculateDependencyList(
      this.resourceConfigs,
      (r) => r.key,
      (r) => r.dependencyIds
    );

    this.evaluationOrder = resourceOrder;

    if (!this.isStateful()) {
      ctx.debug(`Resource Evaluation Order:\n${this.evaluationOrder.join(',\n')}`);
      return;
    }

    const stateOrder = DependencyGraphResolver.calculateDependencyList(
      this.stateConfigs!,
      (r) => r.key,
      (r) => r.dependencyIds
    );

    const stateOnly = stateOrder.filter((s) => !resourceOrder.includes(s))
    this.evaluationOrder.push(...stateOnly);

    ctx.debug(`Resource Evaluation Order:\n${this.evaluationOrder.join(',\n')}`);
  }

  // Keeps only the origins whose template declarations all pass the predicate. Returns false if none are left.
  private filterOrigins(r: NoticeConfig | ResourceConfig, predicate: (template: ResourceOrigin['templates'][number]) => boolean): boolean {
    r.origins = r.origins.filter((o) => o.templates.every((t) => predicate(t)));
    return r.origins.length > 0;
  }

  // Resources are told apart by id, and on Windows by target too (git on Windows and git in WSL are two resources)
  private addUniqueNamesForDuplicateResources() {
    const isWindowsHost = Host.isWindows();
    const groups = groupBy(this.resourceConfigs, (i) => isWindowsHost ? resourceKey(i.id, i.target ?? i.declaredTarget) : i.id)
    const duplicates = Object.entries(groups).filter(([, arr]) => arr.length > 1);

    for (const [id, resourceConfigs] of duplicates) {
      if (resourceConfigs.some((r) => r.name)) {
        if (resourceConfigs.some((r) => r.isFromTemplate)) {
          const templates = [...new Set(resourceConfigs.flatMap((r) => r.origins.flatMap((o) => o.templates.map((t) => t.source))))];
          throw new Error(`Duplicate name found for resource: ${id}. The resource is declared more than once with the same name (including in template${templates.length > 1 ? 's' : ''} ${templates.join(', ')}) but the declarations are not the same resource. Rename one of them.`);
        }

        throw new Error(`Duplicate name found for resource: ${id}`);
      }

      for (const [idx, r] of resourceConfigs.entries()) {
        r.setName(String(idx))
      }
    }
  }

  /**
   * The keys of the resources a dependsOn reference points to. Returns null if the reference doesn't exist, an empty
   * array if it exists but there is nothing to depend on.
   *
   * A reference can name a target (`windows:git`, `wsl:git`, `wsl:Ubuntu:git`). Without one, the resources in the same
   * target as `from` are preferred, then any target.
   */
  private getMatchingResourceIds(
    resourceMap: Map<string, ResourceConfig>,
    reference: string,
    from?: ResourceConfig,
  ): null | string[] {
    const { ref: idOrType, target: qualifier } = parseQualifiedReference(reference);
    const isInQualifiedTarget = (key: string) => qualifier === undefined || isTargetMatchingQualifier(resourceMap.get(key)?.target, qualifier);
    const preferSameTarget = (keys: string[]) => {
      if (qualifier !== undefined || !from) return keys;
      const same = keys.filter((k) => resourceMap.get(k)?.target === from.target);
      return same.length > 0 ? same : keys;
    };

    // References to a template declaration resolve to all of the resources included through it
    if (idOrType === ConfigType.TEMPLATE || idOrType.startsWith(`${ConfigType.TEMPLATE}.`)) {
      const templateResourceIds = this.getTemplateResourceIds(idOrType).filter((k) => isInQualifiedTarget(k));
      if (templateResourceIds.length === 0 && !this.isTemplateDeclared(idOrType)) {
        throw new Error(`dependsOn reference "${reference}" was not found`);
      }

      return templateResourceIds;
    }

    const resources = [...resourceMap.values()].filter((r) => isInQualifiedTarget(r.key));

    // A virtual resource that was resolved (ex: node): the resources it resolved to, nothing when it was satisfied
    const virtual = this.virtualResolutions.filter((v) => v.id === idOrType || v.type === idOrType);
    if (virtual.length > 0 && resources.every((r) => r.id !== idOrType)) {
      return preferSameTarget([...new Set(virtual.flatMap((v) => v.resourceIds).filter((id) => resourceMap.has(id) && isInQualifiedTarget(id)))]);
    }

    // Fully qualified ID (type.name): must match exactly or throw
    if (idOrType.includes('.')) {
      const byId = resources.filter((r) => r.id === idOrType).map((r) => r.key);
      if (byId.length === 0) {
        throw new Error(`dependsOn reference "${reference}" was not found`);
      }

      return preferSameTarget(byId);
    }

    // Type match: all resources of that type
    const byType = resources.filter((r) => r.type === idOrType).map((r) => r.key);
    if (byType.length > 0) {
      return preferSameTarget(byType);
    }

    // Name match: all resources with that name, plus the resources of templates with that name
    const byName = resources.filter((r) => r.name === idOrType).map((r) => r.key);
    const byTemplateName = this.getTemplateResourceIds(idOrType).filter((k) => !byName.includes(k) && isInQualifiedTarget(k));
    if (byName.length === 0 && byTemplateName.length === 0) {
      // A template with that name exists but none of its resources apply (e.g. filtered out by os)
      return this.isTemplateDeclared(`${ConfigType.TEMPLATE}.${idOrType}`) ? [] : null;
    }

    return preferSameTarget([...byName, ...byTemplateName]);
  }

  /** The key of the resource a `${type.name}` parameter reference points to: the same target first, then any */
  private findReferencedKey(resourceMap: Map<string, ResourceConfig>, id: string, from: ResourceConfig): null | string {
    const matches = [...resourceMap.values()].filter((r) => r.id === id);
    return (matches.find((r) => r.target === from.target) ?? matches[0])?.key ?? null;
  }

  /** The OSes a notice is about: its template's target, else every target of a Windows host, else the host's OS */
  private noticeOses(notice: NoticeConfig): ResourceOs[] {
    if (!Host.isWindows()) {
      return [Host.os()];
    }

    const target = notice.origins.map((o) => templateTarget(o.templates)).find(Boolean);
    return target ? [targetOs(target)] : [ResourceOs.WINDOWS, ResourceOs.LINUX];
  }

  /**
   * Windows hosts: distro filters for the resources going to WSL, against the os-release of their distro. Until the
   * distro can be read (the WSL relay), Host.osReleaseOf gives nothing and the filters are not applied. `distro` means
   * nothing for Windows resources.
   */
  private async removeResourcesUsingTargetDistroFilter(): Promise<void> {
    const releases = await this.targetOsReleases();
    const before = new Set(this.resourceConfigs.map((r) => r.id));
    const isDistroMatching = (release: OsRelease | undefined, distro?: string[]) => !release?.id
      || !distro
      || distro.length === 0
      || distro.some((d) => OsUtils.distroMatches(d as LinuxDistro, release));

    this.resourceConfigs = this.resourceConfigs.filter((r) => {
      if (!isWslTarget(r.target)) {
        return true;
      }

      const release = releases.get(r.target!);
      return isDistroMatching(release, r.distro) && this.filterOrigins(r, (template) => isDistroMatching(release, template.distro));
    });
    this.pruneDependsOnForRemovedResources(before);
  }

  /** Windows hosts: resources whose definition doesn't support the distro of their WSL target (when it is known) */
  private async unsupportedInTargetDistro(resourceDefinitions: ResourceDefinitionMap): Promise<ResourceConfig[]> {
    const releases = await this.targetOsReleases();
    return this.resourceConfigs.filter((c) => {
      const release = isWslTarget(c.target) ? releases.get(c.target!) : undefined;
      return release !== undefined && !OsUtils.supportsDistro(resourceDefinitions.get(c.type)?.linuxDistros, release);
    });
  }

  private async targetOsReleases(): Promise<Map<ResourceTarget, OsRelease | undefined>> {
    const targets = [...new Set(this.resourceConfigs.map((r) => r.target).filter((t) => isWslTarget(t)))] as ResourceTarget[];
    return new Map(await Promise.all(targets.map(async (t) => [t, await Host.osReleaseOf(t)] as const)));
  }

  private isTemplateDeclared(id: string): boolean {
    if (id === ConfigType.TEMPLATE) {
      return this.templateIds.size > 0 || this.templateConfigs.length > 0;
    }

    return this.templateIds.has(id) || this.templateConfigs.some((t) => t.id === id);
  }

  // After OS/distro filtering, remove dependsOn entries that pointed exclusively to
  // resources that were filtered out. This allows cross-OS dependsOn references
  // (e.g. depending on an apt resource from a docker resource) without errors.
  private pruneDependsOnForRemovedResources(idsBefore: Set<string>) {
    const remainingIds = new Set(this.resourceConfigs.map((r) => r.id));
    const removedIds = [...idsBefore].filter((id) => !remainingIds.has(id));
    if (removedIds.length === 0) {
      return;
    }

    for (const id of removedIds) {
      this.removedResourceIds.add(id);
    }

    const removedSet = new Set(removedIds);
    const remaining = this.resourceConfigs;

    const keepReference = (reference: string) => {
      // A qualified reference (windows:git) is pruned like the reference without its qualifier
      const { ref } = parseQualifiedReference(reference);
      // Template references resolve to whatever is left of the template, nothing to prune
      if (ref === ConfigType.TEMPLATE || ref.startsWith(`${ConfigType.TEMPLATE}.`)) {
        return true;
      }

      // Fully qualified (type.name): drop if that exact id was removed
      if (ref.includes('.')) {
        return !removedSet.has(ref);
      }
      // Type reference: drop only if no remaining resource has that type
      const anyRemainingOfType = remaining.some((rm) => rm.type === ref);
      if (removedIds.some((id) => id === ref || id.startsWith(`${ref}.`))) {
        return anyRemainingOfType;
      }
      // Name reference: drop only if no remaining resource has that name
      const anyRemainingWithName = remaining.some((rm) => rm.name === ref);
      if (removedIds.some((id) => id.endsWith(`.${ref}`))) {
        return anyRemainingWithName;
      }
      return true;
    };

    for (const r of remaining) {
      r.dependsOn = r.dependsOn.filter((ref) => keepReference(ref));
      r.inheritedDependsOn = r.inheritedDependsOn.filter((ref) => keepReference(ref));
    }
  }
}

/**
 * Types that must exist for a resource of this type to work (ResourceSettings.requires in plugin-core). Plugins built
 * before plugin-core 2.1 don't send requires: on macOS their resources keep the previous behaviour of always requiring
 * xcode-tools.
 *
 * On a Windows host a resource going to WSL needs what its definition requires on Linux (requiresByOs, `@codifycli/schemas`
 * 2.7), and a Windows resource what it requires on Windows. Definitions without requiresByOs fall back to requires.
 */
function requiredTypes(type: string, resourceDefinitions: ResourceDefinitionMap, target?: ResourceTarget): string[] {
  const definition = resourceDefinitions.get(type);
  if (!definition) {
    return [];
  }

  const requires = (target ? requiredTypesIn(definition, target) : undefined)
    ?? definition.requires
    ?? (OsUtils.isMacOS() ? ['xcode-tools'] : []);

  return [...new Set(requires)].filter((t) => t !== type && resourceDefinitions.has(t));
}

function requiredTypesIn(definition: ResourceDefinition, target: ResourceTarget): string[] | undefined {
  return definition.requiresByOs?.[targetOs(target)];
}
