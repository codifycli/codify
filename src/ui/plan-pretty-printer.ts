import { ParameterOperation, PlanResponseData, ResourceOperation } from '@codifycli/schemas';
import { chalk } from './palette.js';

import { Plan, ResourcePlan } from '../entities/plan.js';
import { formatNotices } from './notice-formatter.js';
import { parameterLabel } from './parameter-label.js';
import { readableValue } from './readable-value.js';
import {
  AUTO_ADDED_BADGE,
  AUTO_ADDED_COLOR,
  AUTO_ADDED_HINT,
  alreadyInstalledOf,
  formatRequiredBy,
  formatResolvedFor,
  requiredByOf,
  resolvedForOf,
} from './required-by.js';
import { formatOperationCounts, operationCounts, planGroups } from './target-groups.js';

export function prettyFormatPlan(plan: Plan) {
  const builder = [
    '',
    '',
    chalk.bold('Codify Plan'),
    plan.project.templateName ? `Template: ${plan.project.templateName}` : `Path: ${plan.project.codifyFiles}`,
    'The following actions will be performed',
    '',
  ];

  let hasAutoAdded = false;
  const formatResources = (resources: ResourcePlan[]) => {
    for (const resourcePlan of resources) {
      const formattedPlan = prettyFormatResourcePlan(resourcePlan);

      const header = `${operationPrefix(resourcePlan.operation)}${resourcePlan.id} will ${resourceOperationText(resourcePlan.operation)}`;
      const resolvedFor = resolvedForOf(plan, resourcePlan);
      const resolvedForLine = resolvedFor.length > 0
        ? [`${chalk.hex(AUTO_ADDED_COLOR)('  ↳')} ${chalk.dim(formatResolvedFor(resolvedFor))}`]
        : [];
      const requiredBy = requiredByOf(plan, resourcePlan);
      if (requiredBy.length > 0) {
        hasAutoAdded = true;
        builder.push(
          `${chalk.bold(header)} ${chalk.bgHex(AUTO_ADDED_COLOR).hex('#FFFFFF').bold(` ${AUTO_ADDED_BADGE} `)}`,
          `${chalk.hex(AUTO_ADDED_COLOR)('  ↳')} ${chalk.dim(formatRequiredBy(requiredBy))}`,
          ...resolvedForLine,
          ...(formattedPlan ? [formattedPlan] : []),
          '',
        );
        continue;
      }

      builder.push(
        chalk.bold(header),
        ...resolvedForLine,
        ...(formattedPlan ? [formattedPlan] : []),
        '',
      );
    }
  };

  // Grouped by environment when the resources go to more than one (Windows first, then each WSL distro)
  const groups = planGroups(plan);
  if (groups) {
    for (const group of groups) {
      const counts = formatOperationCounts(operationCounts(group.resources));
      builder.push(`${chalk.magenta.bold(group.label)}${counts ? chalk.dim(`  ${counts}`) : ''}`, '');
      formatResources(group.resources);
    }
  } else {
    formatResources(plan.resources);
  }

  const alreadyInstalled = alreadyInstalledOf(plan);
  if (alreadyInstalled.length > 0) {
    builder.push(chalk.bold('Already installed'), ...alreadyInstalled.map((s) => `  ${s.item}  ${chalk.dim(s.by)}`), '');
  }

  if (hasAutoAdded) {
    builder.push(`${chalk.hex(AUTO_ADDED_COLOR)('*')} ${chalk.dim(AUTO_ADDED_HINT)}`);
  }

  if (plan.warnings.length > 0) {
    builder.push('', chalk.yellow.bold('Warnings'), ...plan.warnings.map((w) => chalk.yellow(`- ${w}`)));
  }

  if (plan.notices.length > 0) {
    builder.push('', formatNotices(plan.notices));
  }

  return builder.join('\n')
}

type Parameter = PlanResponseData['parameters'][0];
type Color = (text: string) => string;

const INDENT = '    ';
const MAX_LABEL_WIDTH = 40;
const MAX_OBJECT_LINES = 12;
const HIDDEN = 'hidden';

/**
 * The parameters of a resource plan as `Label  value` lines, without JSON syntax. New resources are green, removed ones
 * red. Changes show `+` (added), `-` (removed) and `~` (changed, `old → new`); a changed list marks the items that are
 * added and removed. Lists wrap under their label. Returns '' when there is nothing to show.
 */
export function prettyFormatResourcePlan(plan: ResourcePlan, columns = process.stdout.columns ?? 100): string {
  switch (plan.operation) {
    case ResourceOperation.CREATE: {
      return formatSide(plan.parameters.filter((p) => isSet(p.newValue)), 'newValue', chalk.green, columns);
    }

    case ResourceOperation.DESTROY: {
      return formatSide(plan.parameters.filter((p) => isSet(p.previousValue)), 'previousValue', chalk.red, columns);
    }

    case ResourceOperation.MODIFY:
    case ResourceOperation.RECREATE: {
      return formatChanges(plan.parameters, columns);
    }

    default: {
      return '';
    }
  }
}

/** A resource that is created or destroyed: every value it has, in one color */
function formatSide(parameters: Parameter[], side: 'newValue' | 'previousValue', color: Color, columns: number): string {
  const width = labelWidth(parameters.map((p) => parameterLabel(p.name)));
  return parameters
    .flatMap((p) => formatEntry(parameterLabel(p.name), p.isSensitive ? HIDDEN : p[side], width, INDENT, columns)
      .map((line) => color(line)))
    .join('\n');
}

function formatChanges(parameters: Parameter[], columns: number): string {
  // Unchanged objects (ex: a settings object) are left out: they add nothing to a change
  const shown = parameters.filter((p) => !(isPlainObject(p.previousValue) && p.operation === ParameterOperation.NOOP));
  const width = labelWidth(shown.map((p) => parameterLabel(p.name)));

  return shown.flatMap((p) => formatChange(p, width, columns)).join('\n');
}

function formatChange(parameter: Parameter, width: number, columns: number): string[] {
  const label = parameterLabel(parameter.name);
  const { operation, previousValue, newValue, isSensitive } = parameter;

  switch (operation) {
    case ParameterOperation.NOOP: {
      return formatEntry(label, isSensitive ? HIDDEN : newValue, width, INDENT, columns).map((line) => chalk.dim(line));
    }

    case ParameterOperation.ADD: {
      if (isArrayOrNull(previousValue) && Array.isArray(newValue) && !isSensitive) {
        return formatListChange(label, previousValue ?? [], newValue, width, columns);
      }

      return withSymbol(formatEntry(label, isSensitive ? HIDDEN : newValue, width, INDENT, columns), '+', chalk.green);
    }

    case ParameterOperation.REMOVE: {
      if (Array.isArray(previousValue) && isArrayOrNull(newValue) && !isSensitive) {
        return formatListChange(label, previousValue, newValue ?? [], width, columns);
      }

      return withSymbol(formatEntry(label, isSensitive ? HIDDEN : previousValue, width, INDENT, columns), '-', chalk.red);
    }

    case ParameterOperation.MODIFY: {
      if (isSensitive) {
        return withSymbol(labeled(INDENT, label, width, `${HIDDEN} → ${HIDDEN}`), '~', chalk.yellow);
      }

      if (isArrayOrNull(previousValue) && isArrayOrNull(newValue)) {
        return formatListChange(label, previousValue ?? [], newValue ?? [], width, columns);
      }

      if (isPlainObject(previousValue) && isPlainObject(newValue)) {
        return formatObjectChange(label, previousValue, newValue, columns);
      }

      return withSymbol(
        labeled(INDENT, label, width, `${readableValue(previousValue, 40)} → ${readableValue(newValue, 40)}`),
        '~',
        chalk.yellow,
      );
    }

    default: {
      return [];
    }
  }
}

/** A list where items were added or removed: unchanged items, then `+ added` and `- removed` ones */
function formatListChange(label: string, previous: unknown[], next: unknown[], width: number, columns: number): string[] {
  const key = (item: unknown) => JSON.stringify(item);
  const previousKeys = new Set(previous.map((item) => key(item)));
  const nextKeys = new Set(next.map((item) => key(item)));

  const items = [
    ...next.filter((item) => previousKeys.has(key(item))).map((item) => ({ text: readableValue(item), color: chalk.dim })),
    ...next.filter((item) => !previousKeys.has(key(item))).map((item) => ({ text: `+ ${readableValue(item)}`, color: chalk.green })),
    ...previous.filter((item) => !nextKeys.has(key(item))).map((item) => ({ text: `- ${readableValue(item)}`, color: chalk.red })),
  ];

  const changed = items.some((item) => item.color !== chalk.dim);
  const symbol = changed ? chalk.yellow('~') : ' ';
  const lines = wrapItems(items.map((i) => i.text), columns - INDENT.length - width - 2);
  const overflows = label.length > width;
  const column = ' '.repeat(INDENT.length + width + 2);

  // Color each item once the lines are laid out
  let idx = 0;
  const formatted = lines.map((line, lineIdx) => {
    const colored = line.map((text) => items[idx++].color(text)).join(', ');
    const prefix = lineIdx === 0 && !overflows ? `${INDENT.slice(0, -2)}${symbol} ${label.padEnd(width)}  ` : column;
    return `${prefix}${colored}${lineIdx < lines.length - 1 ? ',' : ''}`;
  });
  return overflows ? [`${INDENT.slice(0, -2)}${symbol} ${label}`, ...formatted] : formatted;
}

/** A changed object (ex: settings): only the keys that changed, under the label */
function formatObjectChange(label: string, previous: Record<string, unknown>, next: Record<string, unknown>, columns: number): string[] {
  const keys = [...new Set([...Object.keys(previous), ...Object.keys(next)])];
  const changed = keys.filter((key) => JSON.stringify(previous[key]) !== JSON.stringify(next[key]));
  const width = labelWidth(changed);
  const nested = `${INDENT}  `;

  const lines = changed.slice(0, MAX_OBJECT_LINES).flatMap((key) => {
    // Keys inside a value are the user's (settings, env vars): shown as written
    const keyLabel = key;
    if (!Object.hasOwn(previous, key)) {
      return withSymbol(formatEntry(keyLabel, next[key], width, nested, columns), '+', chalk.green, nested);
    }

    if (!Object.hasOwn(next, key)) {
      return withSymbol(formatEntry(keyLabel, previous[key], width, nested, columns), '-', chalk.red, nested);
    }

    return withSymbol(labeled(nested, keyLabel, width, `${readableValue(previous[key], 40)} → ${readableValue(next[key], 40)}`), '~', chalk.yellow, nested);
  });

  const unchanged = keys.length - changed.length;
  return [
    `${INDENT.slice(0, -2)}${chalk.yellow('~')} ${label}${unchanged > 0 ? chalk.dim(`  (${unchanged} unchanged)`) : ''}`,
    ...lines,
    ...(changed.length > MAX_OBJECT_LINES ? [chalk.dim(`${nested}… ${changed.length - MAX_OBJECT_LINES} more`)] : []),
  ];
}

/** `Label  value` lines. Lists wrap under the label; objects list their keys under it. */
export function formatEntry(label: string, value: unknown, width: number, indent: string, columns: number): string[] {
  const overflows = label.length > width;
  const prefix = overflows ? ' '.repeat(indent.length + width + 2) : `${indent}${label.padEnd(width)}  `;
  // A label longer than the column goes on its own line, so the value still starts in the column
  const head = overflows ? [`${indent}${label}`] : [];
  const available = Math.max(20, columns - prefix.length);

  if (Array.isArray(value) && value.length > 0 && value.every((item) => !isPlainObject(item))) {
    const lines = wrapItems(value.map((item) => readableValue(item)), available);
    return [...head, ...lines.map((line, idx) => `${idx === 0 ? prefix : ' '.repeat(prefix.length)}${line.join(', ')}${idx < lines.length - 1 ? ',' : ''}`)];
  }

  if (isPlainObject(value) && Object.keys(value).length > 0) {
    const entries = Object.entries(value);
    // Keys inside a value are the user's (settings, env vars, SSH options): shown as written
    const nestedWidth = labelWidth(entries.map(([key]) => key));
    return [
      `${indent}${label}`,
      ...entries.slice(0, MAX_OBJECT_LINES).flatMap(([key, child]) => formatEntry(key, child, nestedWidth, `${indent}  `, columns)),
      ...(entries.length > MAX_OBJECT_LINES ? [`${indent}  … ${entries.length - MAX_OBJECT_LINES} more`] : []),
    ];
  }

  return [...head, `${prefix}${readableValue(value, available)}`];
}

/** One `Label  value` line, or the label and then the value in the column when the label is longer than it */
function labeled(indent: string, label: string, width: number, value: string): string[] {
  return label.length > width
    ? [`${indent}${label}`, `${' '.repeat(indent.length + width + 2)}${value}`]
    : [`${indent}${label.padEnd(width)}  ${value}`];
}

/** Puts the items on lines no wider than `width`, at least one item per line */
function wrapItems(items: string[], width: number): string[][] {
  const lines: string[][] = [];
  let line: string[] = [];
  let lineWidth = 0;

  for (const item of items) {
    const itemWidth = item.length + 2;
    if (line.length > 0 && lineWidth + itemWidth > width) {
      lines.push(line);
      line = [];
      lineWidth = 0;
    }

    line.push(item);
    lineWidth += itemWidth;
  }

  if (line.length > 0) {
    lines.push(line);
  }

  return lines;
}

/** Colors the lines and puts the symbol in the indent of the first one */
function withSymbol(lines: string[], symbol: string, color: Color, indent = INDENT): string[] {
  return lines.map((line, idx) => {
    const text = color(line.slice(indent.length));
    return idx === 0 ? `${indent.slice(0, -2)}${color(symbol)} ${text}` : `${indent}${text}`;
  });
}

/**
 * The width of the label column: the longest label, so values line up. Labels longer than the maximum go on their own
 * line (the value below them, in the column) instead of making the column too wide.
 */
function labelWidth(labels: string[]): number {
  return Math.max(0, ...labels.map((l) => l.length).filter((length) => length <= MAX_LABEL_WIDTH));
}

function isSet(value: unknown): boolean {
  return value !== null && value !== undefined;
}

function isArrayOrNull(value: unknown): value is null | unknown[] {
  return value === null || value === undefined || Array.isArray(value);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function operationPrefix(operation: ResourceOperation): string {
  switch (operation) {
    case ResourceOperation.CREATE: {
      return `${chalk.green('+')} `;
    }

    case ResourceOperation.DESTROY: {
      return `${chalk.red('-')} `;
    }

    case ResourceOperation.MODIFY: {
      return `${chalk.yellow('~')} `;
    }

    case ResourceOperation.RECREATE: {
      return `${chalk.red('-')}${chalk.green('+')} `;
    }

    default: {
      return '';
    }
  }
}

function resourceOperationText(operation: ResourceOperation): string {
  switch (operation) {
    case ResourceOperation.CREATE: {
      return 'be created';
    }

    case ResourceOperation.MODIFY: {
      return 'be modified';
    }

    case ResourceOperation.RECREATE: {
      return 'be recreated';
    }

    case ResourceOperation.DESTROY: {
      return 'be destroyed';
    }

    default: {
      return 'not be changed';
    }
  }
}
