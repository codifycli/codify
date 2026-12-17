import { TemplateError } from '../common/errors.js';
import { NoticeConfig } from '../entities/notice-config.js';
import { ResourceConfig } from '../entities/resource-config.js';
import { TemplateConfig } from '../entities/template-config.js';
import { VariableConfig } from '../entities/variable-config.js';
import { conditionReferences } from '../variables/condition.js';
import { findReferences } from '../variables/substitution.js';
import { VariableResolver } from '../variables/variable-resolver.js';

/*
 * `exclude` on a template declaration leaves resources of the template out:
 *   { "type": "template", "source": "@codify/github", "exclude": ["ssh-config", "ssh-add.macos", "notice.github-ready"] }
 *
 * - An entry is a type (every resource of that type), a type.name (one of them) or notice.<name>. It applies to the
 *   templates the template includes too.
 * - It runs on the declarations of the template before its variables are asked, so a variable that only excluded
 *   declarations used is not asked.
 * - Once the whole project is expanded, a resource that depends on an excluded one is an error, unless the project
 *   still has a resource that satisfies the dependency (the user declared their own).
 * - An entry that matches nothing in the template is an error: a typo, or the template changed.
 */

type Declaration = NoticeConfig | ResourceConfig | TemplateConfig | VariableConfig;

export interface ExclusionRule {
  entry: string;
  // The source of the template declaration that has the entry
  template: string;
  matched: boolean;
  // Part of the template wasn't expanded (a template whose when doesn't match, or a cycle): an entry that matched
  // nothing may be in that part, so it isn't an error
  unverifiable?: boolean;
}

export interface ExcludedResource {
  id: string;
  name?: string;
  rule: ExclusionRule;
  type: string;
}

export interface ExclusionResult {
  declarations: Declaration[];
  excluded: ExcludedResource[];
  // Variables of the file that only excluded declarations used
  excludedVariables: Set<string>;
}

export function rulesOf(template: TemplateConfig): ExclusionRule[] {
  return template.exclude.map((entry) => ({ entry, template: template.source, matched: false }));
}

/** An entry matches by id (type.name), or by type when it has no name part */
export function matchesEntry(entry: string, declaration: { id: string; type: string }): boolean {
  return declaration.id === entry || (!entry.includes('.') && declaration.type === entry);
}

/** Leaves out the declarations of one file that match a rule, and the variables only they used. */
export function applyExclusions(declarations: Declaration[], rules: ExclusionRule[]): ExclusionResult {
  if (rules.length === 0) {
    return { declarations, excluded: [], excludedVariables: new Set() };
  }

  const excluded: ExcludedResource[] = [];
  const kept = declarations.filter((declaration) => {
    if (declaration instanceof VariableConfig) {
      return true;
    }

    const rule = rules.find((r) => matchesEntry(r.entry, declaration));
    if (!rule) {
      return true;
    }

    rule.matched = true;
    if (declaration instanceof ResourceConfig) {
      excluded.push({ id: declaration.id, name: declaration.name, rule, type: declaration.type });
    }

    return false;
  });

  const usedBefore = usedVariables(declarations);
  const usedAfter = usedVariables(kept);
  const excludedVariables = new Set([...usedBefore].filter((name) => !usedAfter.has(name)));

  return {
    declarations: kept.filter((d) => !(d instanceof VariableConfig && excludedVariables.has(d.name))),
    excluded,
    excludedVariables,
  };
}

/** Throws for entries that matched nothing in the template they were declared on (and the templates it includes) */
export function checkUnmatched(rules: ExclusionRule[]): void {
  const unmatched = rules.filter((r) => !r.matched && !r.unverifiable);
  if (unmatched.length === 0) {
    return;
  }

  const entries = unmatched.map((r) => `"${r.entry}"`).join(', ');
  throw new TemplateError(unmatched[0].template, `exclude: ${entries} ${unmatched.length === 1 ? 'matches' : 'match'} nothing in the template. Use a resource type, type.name or notice.<name> of the template.`);
}

/**
 * Throws if a resource still in the project depends on an excluded resource and nothing else in the project
 * satisfies that dependency. The error lists every resource that would have to be excluded too (also the ones that
 * only depend on it through others).
 */
export function checkExcludedDependencies(resources: ResourceConfig[], excluded: ExcludedResource[]): void {
  if (excluded.length === 0) {
    return;
  }

  const refersTo = (ref: string, target: { id: string; name?: string; type: string }) => ref.includes('.')
    ? target.id === ref
    : target.type === ref || target.name === ref;
  const satisfied = (ref: string) => resources.some((r) => refersTo(ref, r));

  const problems = new Map<ExcludedResource, ResourceConfig[]>();
  for (const resource of resources) {
    for (const ref of resource.dependsOn) {
      const target = excluded.find((e) => refersTo(ref, e));
      if (!target || satisfied(ref)) {
        continue;
      }

      problems.set(target, [...(problems.get(target) ?? []), resource]);
    }
  }

  if (problems.size === 0) {
    return;
  }

  const messages = [...problems].map(([target, dependents]) => {
    const direct = [...new Set(dependents.map((d) => d.id))];
    const indirect = dependentsOf(dependents, resources).filter((id) => !direct.includes(id));
    const through = indirect.length > 0 ? ` (and ${indirect.join(', ')} through ${direct.length === 1 ? 'it' : 'them'})` : '';
    const all = [...direct, ...indirect];
    return `${target.id} is excluded, but ${direct.join(', ')} ${direct.length === 1 ? 'depends' : 'depend'} on it${through}. `
      + `Exclude ${all.length === 1 ? 'it' : 'those'} too ("exclude": [${[target.rule.entry, ...all].map((e) => `"${e}"`).join(', ')}]), or declare your own ${target.id}.`;
  });

  const template = [...problems.keys()][0].rule.template;
  throw new TemplateError(template, messages.join('\n'));
}

/** The ids of the resources that depend on any of `resources`, directly or through others */
function dependentsOf(resources: ResourceConfig[], all: ResourceConfig[]): string[] {
  const found = new Set<string>(resources.map((r) => r.id));
  const queue = [...resources];
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const other of all) {
      if (found.has(other.id)) {
        continue;
      }

      const dependsOnCurrent = other.dependsOn.some((ref) => ref.includes('.')
        ? ref === current.id
        : ref === current.type || ref === current.name);
      if (dependsOnCurrent) {
        found.add(other.id);
        queue.push(other);
      }
    }
  }

  return [...found].filter((id) => !resources.some((r) => r.id === id));
}

/**
 * Variables the declarations use: ${{ }} references and when conditions, and through those variables, the variables
 * their defaults and conditions use.
 */
function usedVariables(declarations: Declaration[]): Set<string> {
  const variables = new Map(declarations
    .filter((d): d is VariableConfig => d instanceof VariableConfig)
    .map((v) => [v.name, v]));
  const referencesOf = (d: Declaration): string[] => d instanceof VariableConfig
    ? [...findReferences(d.default), ...conditionReferences(d.when)]
    : [...VariableResolver.references(d), ...conditionReferences(d.when)];

  const used = new Set<string>();
  const queue = declarations.filter((d) => !(d instanceof VariableConfig)).flatMap((d) => referencesOf(d));
  while (queue.length > 0) {
    const name = queue.pop()!;
    if (used.has(name)) {
      continue;
    }

    used.add(name);
    const variable = variables.get(name);
    if (variable) {
      queue.push(...referencesOf(variable));
    }
  }

  return used;
}
