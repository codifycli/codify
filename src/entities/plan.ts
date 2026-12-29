import { ParameterOperation, PlanResponseData, ResourceConfig, ResourceOperation, type ResourceTarget } from '@codifycli/schemas';

import { type Notice } from '../notices/notice-evaluator.js';
import { compareTargets, resourceKey } from '../targets/target.js';
import { Project } from './project.js';

/** The resources of one target (Windows hosts), for showing the plan by environment */
export type TargetGroup = {
  target?: ResourceTarget;
  resources: ResourcePlan[];
};

export class Plan {
  raw: PlanResponseData[];
  resources: ResourcePlan[];
  project: Project;
  // Shown with the plan. Ex: values that could not be merged when merging duplicate resources from templates
  warnings: string[] = [];
  // Notices with stage plan. Shown with the plan, before asking to continue.
  notices: Notice[] = [];
  
  constructor(resourcePlans: ResourcePlan[], project: Project) {
    this.raw = resourcePlans.map((r) => r.raw);
    this.resources = resourcePlans
    this.project = project
  }

  // This sorting is necessary with parallel plans because the order may be jumbled in the process
  sortByEvalOrder(evalOrder: null | string[]) {
    if (!evalOrder) {
      return;
    }

    this.resources.sort((a, b) => {
      const indexA = evalOrder.indexOf(a.key);
      const indexB = evalOrder.indexOf(b.key);

      return indexA > indexB ? 1 : -1;
    })
    this.raw = this.resources.map((r) => r.raw);
  }

  /** True when the resources go to more than one target (a Windows host with Windows and WSL resources) */
  get hasMultipleTargets(): boolean {
    return new Set(this.resources.map((r) => r.target)).size > 1;
  }

  /**
   * The resources grouped by target: Windows first, then each WSL distro. Keeps the order of the resources inside each
   * group. One group (with no target off Windows) when every resource goes to the same place.
   */
  groupByTarget(): TargetGroup[] {
    const groups = new Map<ResourceTarget | undefined, ResourcePlan[]>();
    for (const resource of this.resources) {
      groups.set(resource.target, [...(groups.get(resource.target) ?? []), resource]);
    }

    return Array.from(groups, ([target, resources]) => ({ target, resources }))
      .sort((a, b) => compareTargets(a.target, b.target));
  }

  /** By key (ResourceConfig.key: windows:git on Windows hosts), else by id */
  getResourcePlan(id: string): ResourcePlan | null {
    return this.resources.find((r) => r.key === id) ?? this.resources.find((r) => r.id === id) ?? null;
  }

  /**
   * Replaces the plans of some resources (same key) with new ones: the resources of a WSL distro planned for real once
   * the apply created it (they were planned as creates before, see the optimistic plan).
   */
  replaceResourcePlans(plans: ResourcePlan[]): void {
    for (const plan of plans) {
      const index = this.resources.findIndex((r) => r.key === plan.key);
      if (index === -1) continue;
      this.resources[index] = plan;
      this.raw[index] = plan.raw;
    }
  }

  filterNoopResources(): Plan {
    const plan = new Plan(this.resources.filter((r) => r.operation !== ResourceOperation.NOOP), this.project);
    plan.warnings = this.warnings;
    plan.notices = this.notices;
    return plan;
  }

  // If every operation is no-op then a plan is considered empty
  isEmpty() {
    return this.raw.every((r) => r.operation === ResourceOperation.NOOP);
  }

  /**
   * The resources to skip when a resource fails. When applying: the resources that depend on it. When destroying: the
   * resources it depends on, they are still needed (ex: uv failed to uninstall, so homebrew must stay).
   */
  computeTransitiveDependents(failedId: string): Set<string> {
    const reverseDeps = new Map<string, Set<string>>();
    for (const r of this.project.dependencyConfigs) {
      for (const depId of r.dependencyIds) {
        const [from, to] = this.project.isDestroyProject ? [r.key, depId] : [depId, r.key];
        if (!reverseDeps.has(from)) reverseDeps.set(from, new Set());
        reverseDeps.get(from)!.add(to);
      }
    }

    const toSkip = new Set<string>();
    const queue = [failedId];
    while (queue.length > 0) {
      const current = queue.shift()!;
      const dependents = reverseDeps.get(current) ?? new Set();
      for (const dep of dependents) {
        if (!toSkip.has(dep)) {
          toSkip.add(dep);
          queue.push(dep);
        }
      }
    }
    return toSkip;
  }

  *[Symbol.iterator](): Iterator<ResourcePlan> {
    for (const resource of this.resources) {
      yield resource;
    }
  }
}

export class ResourcePlan {
  raw: PlanResponseData;
  planId: string;
  operation: ResourceOperation;
  resourceName?: string;
  resourceType: string;
  // Where the resource is applied (Windows hosts only). Set by the PluginManager from the resource's config.
  target?: ResourceTarget;
  isStateful: boolean;
  parameters: Array<{
    name: string;
    newValue: null | unknown;
    operation: ParameterOperation;
    previousValue: null | unknown;
    isSensitive?: boolean;
  }>
  
  constructor(json: PlanResponseData) {
    this.raw = json;
    this.planId = json.planId;
    this.isStateful = json.isStateful
    this.operation = json.operation;
    this.resourceName = json.resourceName;
    this.resourceType = json.resourceType;
    this.parameters = json.parameters;
  }
  
  get id(): string {
    return (this.resourceName) ? `${this.resourceType}.${this.resourceName}` : this.resourceType;
  }

  /** The id, prefixed with the target when there is one. Matches ResourceConfig.key and Project.evaluationOrder. */
  get key(): string {
    return resourceKey(this.id, this.target);
  }
  
  get desiredConfig(): ResourceConfig {
    return this.raw.parameters.reduce((obj, parameter) => {
      obj[parameter.name] = parameter.newValue;
      return obj;
    }, {} as ResourceConfig);
  }

  get currentConfig(): ResourceConfig {
    return this.raw.parameters.reduce((obj, parameter) => {
      obj[parameter.name] = parameter.previousValue;
      return obj;
    }, {} as ResourceConfig);
  }
}
