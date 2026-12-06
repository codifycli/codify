import { Box, Text, useInput } from 'ink';
import React, { useEffect, useMemo, useState } from 'react';

import { formatListItem, lastListItem, setValueAtPath, splitListInput } from '../../../utils/missing-parameters.js';
import { parameterLabel } from '../../parameter-label.js';
import { readableValue } from '../../readable-value.js';
import { formatRequiredBy } from '../../required-by.js';

export type ParameterListField = {
  /** Location of the value inside the resource. Strings are object keys, numbers are array indices. */
  path: Array<number | string>;
  /** Readable label. Defaults to a label made from the last part of the path (nodeVersions => Node versions). */
  label?: string;
  /** JSON schema type. Used for the input hint and basic validation. */
  type?: string;
  /** JSON schema type of the array items (if type is 'array'). */
  itemsType?: string;
  /** Only shown for the focused field */
  description?: string;
  /** Mask the typed value */
  sensitive?: boolean;
  /** The value can be left empty */
  optional?: boolean;
  /** Pre-filled value the user can keep or edit (ex: a value taken from the existing config) */
  initialValue?: string;
  /** Suggestions are looked up for this field (see {@link ParameterListProps.suggest}) */
  completions?: { parameter: string; resourceType: string };
}

export type ParameterListResource = {
  /** Fully qualified resource id (ex: git-repository.work). Rendered in bold above the resource. */
  id: string;
  /** The resource as it is written in the config (type, name, parameters). Its values are shown around the fields. */
  config: Record<string, unknown>;
  /** Top level keys whose existing values are masked. '*' masks every value. */
  sensitiveKeys?: string[];
  /** Set when the CLI added the resource because these resources require it. Shown under the header. */
  requiredBy?: string[];
  fields: ParameterListField[];
}

export type ParameterListProps = {
  title?: string;
  subtitle?: string;
  resources: ParameterListResource[];
  /** Values are returned as typed (strings), one per field, in the order of the resources and their fields */
  onSubmit: (values: string[]) => void;
  onCancel: () => void;
  /** Lines shown at once. The list scrolls to keep the focused field visible. Defaults to fit the terminal. */
  maxVisibleLines?: number;
  /** Values to suggest for a field with completions, best first. Failures show no suggestions. */
  suggest?: (field: ParameterListField, query: string, signal: AbortSignal) => Promise<string[]>;
  /** Width available for the suggestions. Defaults to the terminal's width. */
  columns?: number;
}

type Line =
  | { bold?: boolean; color?: string; dim?: boolean; indent: number; isHeader?: boolean; key: string; kind: 'text'; text: string }
  | { fieldIdx: number; indent: number; key: string; kind: 'field'; labelWidth: number }
  | { indent: number; key: string; kind: 'entry'; label: string; labelWidth: number; value: string };

type Suggestions = {
  fieldIdx: number;
  /** Text before the item being completed (the other items of a list) */
  before: string;
  items: string[];
  /** Highlighted suggestion, -1 when none was picked yet */
  index: number;
}

const INDENT = '  ';
const MAX_LABEL_WIDTH = 24;
const SUGGEST_DEBOUNCE_MS = 120;
const MAX_SUGGESTIONS = 8;
// Keys that only identify the resource (shown in the header)
const HIDDEN_KEYS = new Set(['name', 'type']);

/**
 * A form for the values a run still needs. Each resource is shown with its existing values (as `Label  value` lines)
 * and the missing ones as fields. ↑/↓ move between fields, ←/→ move in the text, Enter goes to the next field and
 * submits from the last one, Esc cancels. Lists are typed with spaces between the items (`git jq`).
 *
 * Fields with completions show suggestions on one row under the field: Tab puts the next one in the field (in place
 * of the item being typed), Shift+Tab the previous one.
 */
export function ParameterList(props: ParameterListProps) {
  const { title, subtitle, resources, onSubmit, onCancel, suggest } = props;
  const maxVisibleLines = props.maxVisibleLines ?? Math.max(8, (process.stdout.rows ?? 24) - 8);
  const columns = props.columns ?? process.stdout.columns ?? 80;

  const fields = useMemo(() => resources.flatMap((r) => r.fields), [resources]);
  const layout = useMemo(() => layoutResources(resources), [resources]);

  const [focused, setFocused] = useState(0);
  const [values, setValues] = useState<string[]>(() => fields.map((f) => f.initialValue ?? ''));
  const [cursors, setCursors] = useState<number[]>(() => fields.map((f) => [...(f.initialValue ?? '')].length));
  const [errors, setErrors] = useState<Array<string | undefined>>(() => fields.map(() => undefined));
  // What suggestions are looked up for. Changed by typing and moving, not by Tab (Tab cycles through the results).
  const [query, setQuery] = useState(() => suggestionQuery(fields[0], fields[0] ? values[0] : ''));
  const [suggestions, setSuggestions] = useState<Suggestions | undefined>();

  const field = fields[focused];
  const canSuggest = Boolean(suggest && field && canHaveSuggestions(field));

  useEffect(() => {
    setSuggestions(undefined);
    if (!canSuggest || !field) {
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => {
      suggest!(field, query.current, controller.signal)
        .then((items) => {
          if (controller.signal.aborted) return;
          const taken = field.type === 'array' ? new Set(splitListInput(query.before)) : new Set<string>();
          const shown = items.filter((item) => !taken.has(item) && item !== query.current).slice(0, MAX_SUGGESTIONS);
          setSuggestions(shown.length > 0 ? { fieldIdx: focused, before: query.before, items: shown, index: -1 } : undefined);
        })
        .catch(() => {
          // Offline or the service is down: no suggestions
        });
    }, SUGGEST_DEBOUNCE_MS);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [focused, query.before, query.current, canSuggest]);

  const focusField = (idx: number) => {
    setFocused(idx);
    setQuery(suggestionQuery(fields[idx], values[idx]));
  };

  const edit = (idx: number, value: string, cursor: number) => {
    setValues((prev) => prev.map((v, i) => (i === idx ? value : v)));
    setCursors((prev) => prev.map((c, i) => (i === idx ? cursor : c)));
    setErrors((prev) => prev.map((e, i) => (i === idx ? undefined : e)));
    setQuery(suggestionQuery(fields[idx], value));
  };

  const moveCursor = (cursor: number) => {
    setCursors((prev) => prev.map((c, i) => (i === focused ? Math.max(0, Math.min([...values[focused]].length, cursor)) : c)));
  };

  useInput((input, key) => {
    if (key.escape) {
      onCancel();
      return;
    }

    if (key.tab) {
      const current = suggestions?.fieldIdx === focused ? suggestions : undefined;
      if (!current || current.items.length === 0) {
        return;
      }

      const count = current.items.length;
      const index = key.shift
        ? (current.index <= 0 ? count - 1 : current.index - 1)
        : (current.index + 1) % count;
      const item = current.items[index];
      const value = field.type === 'array' ? current.before + formatListItem(item) : item;

      setSuggestions({ ...current, index });
      setValues((prev) => prev.map((v, i) => (i === focused ? value : v)));
      setCursors((prev) => prev.map((c, i) => (i === focused ? [...value].length : c)));
      setErrors((prev) => prev.map((e, i) => (i === focused ? undefined : e)));
      return;
    }

    if (key.upArrow) {
      focusField(Math.max(0, focused - 1));
      return;
    }

    if (key.downArrow) {
      focusField(Math.min(fields.length - 1, focused + 1));
      return;
    }

    if (key.leftArrow) {
      moveCursor(cursors[focused] - 1);
      return;
    }

    if (key.rightArrow) {
      moveCursor(cursors[focused] + 1);
      return;
    }

    if (key.home || (key.ctrl && input === 'a')) {
      moveCursor(0);
      return;
    }

    if (key.end || (key.ctrl && input === 'e')) {
      moveCursor(Infinity);
      return;
    }

    if (key.return) {
      const error = validateField(field, values[focused]);
      if (error) {
        setErrors((prev) => prev.map((e, i) => (i === focused ? error : e)));
        return;
      }

      if (focused < fields.length - 1) {
        focusField(focused + 1);
        return;
      }

      // Last field: validate everything and jump to the first problem
      const allErrors = fields.map((f, idx) => validateField(f, values[idx]));
      const firstError = allErrors.findIndex(Boolean);
      if (firstError !== -1) {
        setErrors(allErrors);
        focusField(firstError);
        return;
      }

      onSubmit(values);
      return;
    }

    const chars = [...values[focused]];
    const cursor = cursors[focused];

    if (key.backspace || key.delete) {
      if (cursor === 0) {
        return;
      }

      edit(focused, [...chars.slice(0, cursor - 1), ...chars.slice(cursor)].join(''), cursor - 1);
      return;
    }

    // Ignore other control keys. Pasted lines become items of a list; elsewhere line breaks are dropped.
    if (input && !key.ctrl && !key.meta) {
      const text = field.type === 'array'
        ? input.replaceAll(/\r?\n|\r/g, ' ')
        : input.replaceAll(/[\n\r]/g, '');
      if (text) {
        const inserted = [...text];
        edit(focused, [...chars.slice(0, cursor), ...inserted, ...chars.slice(cursor)].join(''), cursor + inserted.length);
      }
    }
  });

  // The focused field shows its suggestions, description and what to enter (or its error) right below it
  const lines = layout.flatMap((line): Line[] => {
    if (line.kind !== 'field' || line.fieldIdx !== focused) {
      return [line];
    }

    const error = errors[focused];
    const indent = line.indent + 1;
    const shown = suggestions?.fieldIdx === focused ? suggestions : undefined;
    return [
      line,
      ...(shown ? [{ kind: 'text', key: `${line.key}-suggestions`, indent, text: '' } as Line] : []),
      ...(field.description ? [{ kind: 'text', key: `${line.key}-description`, indent, text: field.description, dim: true } as Line] : []),
      error
        ? { kind: 'text', key: `${line.key}-error`, indent, text: error, color: 'red' }
        : { kind: 'text', key: `${line.key}-hint`, indent, text: inputHint(field, shown), dim: true },
    ];
  });

  const focusedLine = lines.findIndex((l) => l.kind === 'field' && l.fieldIdx === focused);
  const { start, end } = visibleWindow(lines, focusedLine, maxVisibleLines);

  return (
    <Box flexDirection="column">
      {title && <Text bold>{title}</Text>}
      {subtitle && <Text dimColor>{subtitle}</Text>}

      <Box flexDirection="column" marginTop={title || subtitle ? 1 : 0}>
        {start > 0 && <Text dimColor>  ↑ {start} more lines</Text>}
        {lines.slice(start, end).map((line) => line.key.endsWith('-suggestions') && suggestions
          ? <SuggestionRow columns={columns} indent={line.indent} key={line.key} suggestions={suggestions} />
          : (
            <LineView
              cursor={line.kind === 'field' ? cursors[line.fieldIdx] : 0}
              error={line.kind === 'field' ? errors[line.fieldIdx] : undefined}
              field={line.kind === 'field' ? fields[line.fieldIdx] : undefined}
              isFocused={line.kind === 'field' && line.fieldIdx === focused}
              key={line.key}
              line={line}
              value={line.kind === 'field' ? values[line.fieldIdx] : undefined}
            />
          ))}
        {end < lines.length && <Text dimColor>  ↓ {lines.length - end} more lines</Text>}
      </Box>

      <Box marginTop={1}>
        <Text dimColor>↑/↓ to move between values · Enter for the next value (submits on the last one) · Esc to cancel</Text>
      </Box>
    </Box>
  );
}

function LineView(props: { cursor: number; error?: string; field?: ParameterListField; isFocused: boolean; line: Line; value?: string; }) {
  const { line, isFocused, field, value = '', error, cursor } = props;
  const indent = INDENT.repeat(line.indent);

  if (line.kind === 'text') {
    return (
      <Text bold={line.bold} color={line.color} dimColor={line.dim}>{'  '}{indent}{line.text}</Text>
    );
  }

  if (line.kind === 'entry') {
    return (
      <Text>{'  '}{indent}<Text dimColor>{line.label.padEnd(line.labelWidth)}  </Text>{line.value}</Text>
    );
  }

  const label = fieldLabel(field!);
  const chars = [...(field?.sensitive ? '*'.repeat([...value].length) : value)];
  return (
    <Box>
      <Text color="cyan">{isFocused ? '❯ ' : '  '}</Text>
      <Text>{indent}</Text>
      <Text bold={isFocused} color={error ? 'red' : undefined}>{label.padEnd(line.labelWidth)}  </Text>
      {isFocused
        ? (
          <Text color="cyan">
            {chars.slice(0, cursor).join('')}
            <Text inverse>{chars[cursor] ?? ' '}</Text>
            {chars.slice(cursor + 1).join('')}
          </Text>
        )
        : (chars.length > 0
          ? <Text>{chars.join('')}</Text>
          : (field?.optional ? <Text dimColor>(optional)</Text> : <Text color={error ? 'red' : 'yellow'}>___</Text>))}
    </Box>
  );
}

/** The suggestions on one row, as many as fit. The highlighted one (picked with Tab) is shown inverted. */
function SuggestionRow(props: { columns: number; indent: number; suggestions: Suggestions }) {
  const { columns, indent, suggestions } = props;
  const prefix = 2 + (indent * INDENT.length);
  const available = Math.max(20, columns - prefix - 2);

  const shown: Array<{ idx: number; item: string }> = [];
  let width = 0;
  for (const [idx, item] of suggestions.items.entries()) {
    const itemWidth = item.length + 2;
    if (shown.length > 0 && width + itemWidth > available) {
      break;
    }

    shown.push({ idx, item });
    width += itemWidth;
  }

  return (
    <Text>
      {' '.repeat(prefix)}
      {shown.map(({ idx, item }) => (
        <Text key={item}>
          {idx === suggestions.index ? <Text color="cyan" inverse>{item}</Text> : <Text dimColor>{item}</Text>}
          {'  '}
        </Text>
      ))}
    </Text>
  );
}

function fieldLabel(field: ParameterListField): string {
  return field.label ?? parameterLabel(field.path.at(-1) ?? '');
}

/** Fields with completions, for text or lists of text, that aren't secret */
function canHaveSuggestions(field: ParameterListField): boolean {
  if (!field.completions || field.sensitive) {
    return false;
  }

  return field.type === 'string' || field.type === undefined
    || (field.type === 'array' && (field.itemsType === 'string' || field.itemsType === undefined));
}

/** What to look up: the item being typed for lists (after the other items), the whole value otherwise */
function suggestionQuery(field: ParameterListField | undefined, value: string): { before: string; current: string } {
  if (field?.type === 'array') {
    const { before, current } = lastListItem(value);
    return { before, current: current.replace(/^["']/, '') };
  }

  return { before: '', current: value.trim() };
}

/** Lays out every resource as labelled values. Field lines are numbered across all resources in order. */
function layoutResources(resources: ParameterListResource[]): Line[] {
  const lines: Line[] = [];
  let fieldOffset = 0;

  for (const [resourceIdx, resource] of resources.entries()) {
    const keyPrefix = `${resource.id}-${resourceIdx}`;
    if (resourceIdx > 0) {
      lines.push({ kind: 'text', key: `${keyPrefix}-spacer`, indent: 0, text: '' });
    }

    lines.push({
      kind: 'text',
      key: `${keyPrefix}-header`,
      indent: 0,
      text: `${resource.id} · ${countText(resource.fields)}`,
      bold: true,
      isHeader: true,
    });

    if (resource.requiredBy && resource.requiredBy.length > 0) {
      lines.push({
        kind: 'text',
        key: `${keyPrefix}-required-by`,
        indent: 0,
        text: `Added automatically · ${formatRequiredBy(resource.requiredBy)}`,
        dim: true,
      });
    }

    // Insert a marker at every field path so missing keys show up in the right place
    const fieldIdxByPath = new Map(resource.fields.map((f, idx) => [pathKey(f.path), fieldOffset + idx]));
    const config = resource.fields.reduce<Record<string, unknown>>((result, field) => {
      const [key, ...rest] = field.path;
      return { ...result, [key]: setValueAtPath(result[key], rest, FIELD_MARKER) };
    }, Object.fromEntries(Object.entries(resource.config).filter(([key]) => !HIDDEN_KEYS.has(key))));

    const context: LayoutContext = {
      fieldIdxByPath,
      fieldPaths: resource.fields.map((f) => f.path),
      fields: resource.fields,
      keyPrefix,
      sensitiveKeys: resource.sensitiveKeys ?? [],
    };
    layoutChildren(config, [], 1, context, lines);

    fieldOffset += resource.fields.length;
  }

  return lines;
}

// Marks where a field goes while the resource is laid out. Never shown.
const FIELD_MARKER = '\u{0}codify-field\u{0}';

type LayoutContext = {
  fieldIdxByPath: Map<string, number>;
  fieldPaths: Array<Array<number | string>>;
  fields: ParameterListField[];
  keyPrefix: string;
  sensitiveKeys: string[];
}

/** The entries of an object or array, one per line, with their labels aligned */
function layoutChildren(value: Record<string, unknown>, path: Array<number | string>, indent: number, context: LayoutContext, lines: Line[]): void {
  const entries: Array<[number | string, unknown]> = Array.isArray(value) ? value.map((v, i) => [i, v]) : Object.entries(value);
  const labels = entries.map(([key]) => {
    const fieldIdx = context.fieldIdxByPath.get(pathKey([...path, key]));
    const field = fieldIdx === undefined ? undefined : context.fields.find((f) => pathKey(f.path) === pathKey([...path, key]));
    return field ? fieldLabel(field) : parameterLabel(key);
  });
  const labelWidth = Math.min(MAX_LABEL_WIDTH, Math.max(0, ...labels.map((l) => l.length)));

  for (const [idx, [key, child]] of entries.entries()) {
    const childPath = [...path, key];
    const lineKey = `${context.keyPrefix}-${pathKey(childPath)}`;

    const fieldIdx = context.fieldIdxByPath.get(pathKey(childPath));
    if (fieldIdx !== undefined) {
      lines.push({ kind: 'field', key: lineKey, indent, fieldIdx, labelWidth });
      continue;
    }

    // Containers holding a field are expanded under their label. Everything else is shown on one line.
    const isContainsField = context.fieldPaths.some((p) => p.length > childPath.length && childPath.every((k, i) => p[i] === k));
    if (isContainsField && typeof child === 'object' && child !== null) {
      lines.push({ kind: 'text', key: `${lineKey}-label`, indent, text: labels[idx], dim: true });
      layoutChildren(child as Record<string, unknown>, childPath, indent + 1, context, lines);
      continue;
    }

    const isSensitive = context.sensitiveKeys.includes('*') || context.sensitiveKeys.includes(String(childPath[0]));
    lines.push({ kind: 'entry', key: lineKey, indent, label: labels[idx], labelWidth, value: isSensitive ? '********' : readableValue(child) });
  }
}

function countText(fields: ParameterListField[]): string {
  const required = fields.filter((f) => !f.optional).length;
  const optional = fields.length - required;
  const parts = [
    ...(required > 0 ? [`${required} ${required === 1 ? 'value' : 'values'} needed`] : []),
    ...(optional > 0 ? [`${optional} optional`] : []),
  ];

  return parts.join(', ');
}

function pathKey(path: Array<number | string>): string {
  return JSON.stringify(path);
}

function validateField(field: ParameterListField, value: string): string | undefined {
  const trimmed = value.trim();
  if (trimmed === '') {
    return field.optional ? undefined : 'A value is required';
  }

  const isNumber = (text: string) => !Number.isNaN(Number(text));
  if ((field.type === 'number' || field.type === 'integer') && !isNumber(trimmed)) {
    return 'Must be a number';
  }

  if (field.type === 'integer' && !Number.isInteger(Number(trimmed))) {
    return 'Must be a whole number';
  }

  if (field.type === 'boolean' && !['false', 'n', 'no', 'true', 'y', 'yes'].includes(trimmed.toLowerCase())) {
    return 'Must be yes or no';
  }

  if (field.type === 'array' && !trimmed.startsWith('[')) {
    const items = splitListInput(trimmed);
    if (field.optional ? false : items.length === 0) {
      return 'A value is required';
    }

    if ((field.itemsType === 'number' || field.itemsType === 'integer') && !items.every(isNumber)) {
      return 'Every item must be a number';
    }
  }

  return undefined;
}

/** What to type into the field */
function inputHint(field: ParameterListField, suggestions: Suggestions | undefined): string {
  const hint = [expectedInput(field)];
  if (field.optional) {
    hint.push('optional, Enter to skip');
  }

  if (field.sensitive) {
    hint.push('hidden as you type');
  }

  if (suggestions) {
    hint.push(suggestions.index === -1 ? 'Tab for a suggestion' : 'Tab / Shift+Tab to switch suggestions');
  }

  return hint.join(' · ');
}

function expectedInput(field: ParameterListField): string {
  switch (field.type) {
    case 'array': { return 'Separate items with spaces'; }
    case 'boolean': { return 'Enter yes or no'; }
    case 'integer': { return 'Enter a whole number'; }
    case 'number': { return 'Enter a number'; }
    case 'object': { return 'Enter a JSON object, e.g. {"key": "value"}'; }
    default: { return 'Enter text'; }
  }
}

/**
 * Keep the focused field visible with as much of its resource as possible: the whole resource (from its header to the
 * end of the block) if it fits, otherwise from the header down, otherwise centered on the focused field.
 */
function visibleWindow(lines: Line[], focused: number, size: number): { end: number; start: number } {
  const total = lines.length;
  if (total <= size) {
    return { start: 0, end: total };
  }

  let header = focused;
  while (header >= 0 && !(lines[header].kind === 'text' && (lines[header] as { isHeader?: boolean }).isHeader)) {
    header--;
  }

  const nextHeader = lines.findIndex((l, idx) => idx > focused && l.kind === 'text' && l.isHeader);
  const blockEnd = nextHeader === -1 ? total : nextHeader;
  // The suggestions, description and hint lines come right after the focused field
  const focusedEnd = Math.min(total, focused + 4);

  let start: number;
  if (header !== -1 && blockEnd - header <= size) {
    start = header;
  } else if (header !== -1 && focusedEnd - header <= size) {
    start = header;
  } else {
    start = focused - Math.floor(size / 2);
  }

  start = Math.min(Math.max(0, start), total - size);
  return { start, end: start + size };
}
