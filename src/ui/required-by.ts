import type { Plan, ResourcePlan } from '../entities/plan.js';

export const AUTO_ADDED_BADGE = 'AUTO-ADDED';
// Violet: distinct from the operation colors (green, yellow, red) and readable with white text on dark and light themes
export const AUTO_ADDED_COLOR = '#7C3AED';
// Shown under the plan after a `*` in the badge color
export const AUTO_ADDED_HINT = 'Prerequisites added automatically. Declare them in your config to customize them.';

const MAX_LISTED = 3;

/** Ids of the resources that made the CLI add this resource. Empty if it was declared in a file or a template. */
export function requiredByOf(plan: Plan, resourcePlan: ResourcePlan): string[] {
  return plan.project.resourceConfigs.find((r) => r.id === resourcePlan.id)?.requiredBy ?? [];
}

/** Ex: "required by cursor, git-lfs and 2 more" */
export function formatRequiredBy(ids: string[]): string {
  const listed = ids.slice(0, MAX_LISTED).join(', ');
  const rest = ids.length - MAX_LISTED;
  return `required by ${listed}${rest > 0 ? ` and ${rest} more` : ''}`;
}

/** The virtual resources (ex: node) this resource was resolved for, with why it was chosen. Empty for most resources. */
export function resolvedForOf(plan: Plan, resourcePlan: ResourcePlan): Array<{ id: string; reason?: string }> {
  const resource = plan.project.resourceConfigs.find((r) => r.id === resourcePlan.id)
    ?? plan.project.stateConfigs?.find((r) => r.id === resourcePlan.id);
  return resource?.resolvedFor ?? [];
}

/** Ex: "for node: fnm is installed" */
export function formatResolvedFor(entries: Array<{ id: string; reason?: string }>): string {
  return entries.map((e) => `for ${e.id}${e.reason ? `: ${e.reason}` : ''}`).join(' · ');
}

/** Virtual resources that need nothing: what is already installed (ex: node 24.1.0 (~/.local/share/mise/...)) */
export function alreadyInstalledOf(plan: Plan): Array<{ id: string; item: string; by: string }> {
  return plan.project.virtualResolutions.flatMap((v) => v.satisfied.map((s) => ({ id: v.id, ...s })));
}
