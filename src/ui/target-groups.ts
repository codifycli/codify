import { ResourceOperation } from '@codifycli/schemas';

import type { Plan, ResourcePlan, TargetGroup } from '../entities/plan.js';

import { targetLabel } from '../targets/target.js';

export type OperationCounts = {
  create: number;
  modify: number;
  destroy: number;
}

export function operationCounts(resources: ResourcePlan[]): OperationCounts {
  const count = (...operations: ResourceOperation[]) => resources.filter((p) => operations.includes(p.operation)).length;
  return {
    create: count(ResourceOperation.CREATE),
    modify: count(ResourceOperation.MODIFY, ResourceOperation.RECREATE),
    destroy: count(ResourceOperation.DESTROY),
  };
}

/** Ex: "2 to create, 1 to modify". Counts of 0 are left out. */
export function formatOperationCounts(counts: OperationCounts): string {
  return (['create', 'modify', 'destroy'] as const)
    .filter((op) => counts[op] > 0)
    .map((op) => `${counts[op]} to ${op}`)
    .join(', ');
}

/**
 * The plan's resources by environment (Windows first, then each WSL distro), or undefined when they all go to the same
 * place: then the plan is shown as one list, like on macOS and Linux.
 */
export function planGroups(plan: Plan): Array<TargetGroup & { label: string }> | undefined {
  if (!plan.hasMultipleTargets) {
    return undefined;
  }

  return plan.groupByTarget().map((group) => ({ ...group, label: targetLabel(group.target) }));
}
