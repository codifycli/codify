import { Box, Text, useInput } from 'ink';
import React, { useEffect, useMemo, useRef, useState } from 'react';

import type { ParameterCompletions, ParameterForm, SubParameter } from '../../../entities/missing-parameter.js';
import { coerceParameterValue, formatListItem, lastListItem, setValueAtPath, splitListInput } from '../../../utils/missing-parameters.js';
import { parameterLabel } from '../../parameter-label.js';
import { readableValue } from '../../readable-value.js';
import { formatRequiredBy } from '../../required-by.js';
import { useTerminalSize } from '../../hooks/use-terminal-size.js';
import { ACCENT, BADGE, BADGE_MUTED, BOX_BORDER, BUTTON_FOCUSED, KeyHints, MUTED, WARNING, muted } from '../../theme.js';
import Spinner from '../progress/spinner.js';
import { withEnter } from '../widgets/enter-key.js';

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
  completions?: ParameterCompletions;
  /** The allowed values. Offered as suggestions and checked. */
  enum?: string[];
  /**
   * Objects and lists of objects are asked as groups of fields (see {@link ParameterForm}). The field's value is then
   * returned as JSON, or empty when nothing was filled in.
   */
  form?: ParameterForm;
  /** Shown under the resource's collapsed "More options" row (optional parameters that aren't asked by default) */
  more?: boolean;
  /** Shown in place of an empty value (ex: the default) */
  placeholder?: string;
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
  /**
   * Values to suggest for a field with completions, best first. Failures show no suggestions. `parameters` holds the
   * other values of the same resource entered so far (ex: the Node versions typed before the default version).
   */
  suggest?: (field: ParameterListField, query: string, signal: AbortSignal, parameters: Record<string, unknown>) => Promise<string[]>;
  /** Width of the form. Defaults to the terminal's width. Wide terminals show the help in a panel on the right. */
  columns?: number;
  /** Height of the terminal, for tests. Defaults to the terminal's; the form scrolls to fit it. */
  rows?: number;
}

/** Something the user types into: a field, or a key of an object or of a list item */
type Input = {
  /** Key of the value in the form's state */
  key: string;
  label: string;
  type?: string;
  itemsType?: string;
  description?: string;
  sensitive?: boolean;
  optional?: boolean;
  enum?: string[];
  keyValue?: boolean;
  placeholder?: string;
  /** Set for top level fields: their suggestions are looked up */
  field?: ParameterListField;
  /** Set for the keys of a list item */
  item?: { fieldIdx: number; id: number };
}

type Line =
  | { bold?: boolean; color?: string; dim?: boolean; indent: number; key: string; kind: 'text'; text: string }
  | { indent: number; key: string; kind: 'header'; label: string; needed: number }
  | { fieldIdx: number; indent: number; key: string; kind: 'add'; label: string }
  | { count: number; filled: number; indent: number; key: string; kind: 'more'; open: boolean; resourceIdx: number }
  | { fieldIdx: number; indent: number; key: string; kind: 'group'; label: string; labelWidth: number }
  | { indent: number; input: Input; key: string; kind: 'input'; labelWidth: number }
  | { indent: number; key: string; kind: 'entry'; label: string; labelWidth: number; value: string }
  | { indent: number; key: string; kind: 'submit' };

type FocusableLine = Extract<Line, { kind: 'add' | 'group' | 'input' | 'more' | 'submit' }>;

type GroupForm = Extract<ParameterForm, { fields: SubParameter[] }>;

type Suggestions = {
  inputKey: string;
  /** Text before the item being completed (the other items of a list) */
  before: string;
  /** The item being completed, as it was when the suggestions were looked up */
  query: string;
  /** The field's value when the suggestions were looked up: put back when the highlight is cleared with ← */
  value: string;
  items: string[];
  /** Highlighted suggestion (its value is in the field), -1 when none is */
  index: number;
}

type FormState = {
  values: Record<string, string>;
  /** Object groups that are open */
  open: Set<number>;
  /** The items of each list of objects (ids, so keys don't change when an item is removed) */
  items: Record<number, number[]>;
  /** Resources (by index) whose "More options" are shown */
  more: Set<number>;
}

const INDENT = '  ';
const MAX_LABEL_WIDTH = 24;
const SUGGEST_DEBOUNCE_MS = 120;
const MAX_SUGGESTIONS = 30;
// Suggestions are shown on this many rows under the field
const SUGGESTION_ROWS = 1;
// Keys that only identify the resource (shown in the header)
const HIDDEN_KEYS = new Set(['name', 'type']);
// The keys of an object group (list items have ids from 0)
const OBJECT_ITEM = -1;
const SUBMIT_KEY = 'submit';
// Terminals at least this wide show the focused field's description and what to type in a panel on the right.
// Narrower ones show descriptions in place of empty values and what to type in the footer.
export const PANEL_MIN_COLUMNS = 100;

/**
 * A form for the values a run still needs. Each resource is shown with its existing values (as `Label  value` lines)
 * and the missing ones as fields. ↑/↓ move between fields, ←/→ move in the text, Enter goes to the next field, and the
 * Submit row at the end submits. Esc closes the group or "More options" the focus is in, Ctrl+C cancels. Lists are
 * typed with spaces between the items (`git jq`).
 *
 * Fields with completions or allowed values show suggestions on one row under the field. Tab completes like a shell:
 * - a single suggestion is filled in and the suggestions for the new value are looked up, so pressing Tab again goes on
 *   (into a folder's contents for paths);
 * - when every suggestion starts with what was typed and they share a longer start, the first Tab fills that in and
 *   looks up again;
 * - otherwise Tab highlights the next suggestion and Shift+Tab the previous one.
 *
 * The arrows choose too: → at the end of the value highlights the first suggestion, then →/← move the highlight (← from
 * the first one clears it and puts back what was typed). The highlighted suggestion is put in the field (in place of
 * the item being typed). Enter takes it and stays on the field: the suggestions for the new value are looked up, so a
 * folder shows its contents next. Enter without a highlight goes to the next field, and typing clears the highlight.
 *
 * Terminals of {@link PANEL_MIN_COLUMNS} columns or more show the focused field's description and what to type in a
 * panel on the right. Narrower ones show each empty field's description in place of its value, and what to type in the
 * footer. Resource names are badges; the one being filled in is highlighted.
 *
 * Objects with known keys are groups that open with Enter. Lists of objects show each item as a group of fields and a
 * "+ Add" row. An item left empty is removed, so Enter on the first field of an empty item finishes the list.
 *
 * Fields marked `more` are under a collapsed "More options" row at the end of their resource: → (or space, or Enter)
 * shows them, ← (or Esc) hides them. Enter from a field skips the row.
 */
export function ParameterList(props: ParameterListProps) {
  const { title, subtitle, resources, onSubmit, onCancel, suggest } = props;
  const { columns, rows } = useTerminalSize({ columns: props.columns ?? (process.stdout.isTTY ? undefined : process.stdout.columns), rows: props.rows });
  const isWide = columns >= PANEL_MIN_COLUMNS;
  const panelWidth = isWide ? Math.min(48, Math.max(32, Math.floor(columns * 0.34))) : 0;
  const formWidth = columns - panelWidth;

  const fields = useMemo(() => resources.flatMap((r) => r.fields), [resources]);
  const [state, setState] = useState<FormState>(() => initialState(fields));
  const [cursors, setCursors] = useState<Record<string, number>>(() => Object.fromEntries(
    Object.entries(state.values).map(([key, value]) => [key, [...value].length]),
  ));
  const [errors, setErrors] = useState<Record<string, string | undefined>>({});

  const lines = useMemo(() => layoutResources(resources, state), [resources, state]);
  const focusables = lines.filter((l): l is FocusableLine => l.kind === 'input' || l.kind === 'group' || l.kind === 'add' || l.kind === 'more' || l.kind === 'submit');
  // Opening "More options" moves the focus to its first field once it is laid out
  const focusAfter = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!focusAfter.current) return;
    const idx = focusables.findIndex((l) => l.key === focusAfter.current);
    focusAfter.current = undefined;
    const next = focusables[idx + 1];
    if (idx >= 0 && next) {
      setFocusKey(next.key);
      const nextInput = next.kind === 'input' ? next.input : undefined;
      setQuery(suggestionQuery(nextInput, nextInput ? state.values[nextInput.key] ?? '' : ''));
    }
  }, [lines]);
  // Starts on the first field. A form with only "More options" starts on Submit (one Enter applies).
  const [focusKey, setFocusKey] = useState(() => focusables.find((l) => l.kind !== 'more')?.key ?? '');
  const focusedIdx = Math.max(0, focusables.findIndex((l) => l.key === focusKey));
  const focused = focusables[focusedIdx];
  const input = focused?.kind === 'input' ? focused.input : undefined;
  const value = input ? state.values[input.key] ?? '' : '';
  const cursor = input ? Math.min(cursors[input.key] ?? 0, [...value].length) : 0;

  // The latest values, read by suggestion lookups without re-running them each time another field changes
  const valuesRef = useRef(state.values);
  valuesRef.current = state.values;

  // What suggestions are looked up for. Changed by typing and moving. Highlighting a suggestion (Tab, Shift+Tab, ←/→)
  // doesn't change it, so the row stays. It changes when Tab completes (a single suggestion, or the start all of them
  // share) and when Enter takes the highlighted one: the new value is looked up then.
  const [query, setQuery] = useState(() => suggestionQuery(input, value));
  const [suggestions, setSuggestions] = useState<Suggestions | undefined>();
  // The field whose suggestions are being looked up: a spinner is shown in their place
  const [loadingKey, setLoadingKey] = useState<string | undefined>();
  const lookup = input && canHaveSuggestions(input, Boolean(suggest)) ? input : undefined;

  useEffect(() => {
    setSuggestions(undefined);
    setLoadingKey(undefined);
    if (!lookup) {
      return;
    }

    const controller = new AbortController();
    const show = (items: string[]) => {
      if (controller.signal.aborted) return;
      setLoadingKey(undefined);
      const taken = lookup.type === 'array' ? new Set(splitListInput(query.before)) : new Set<string>();
      const shown = items.filter((item) => !taken.has(item)).slice(0, MAX_SUGGESTIONS);
      setSuggestions(shown.length > 0
        ? { inputKey: lookup.key, before: query.before, query: query.current, value: valuesRef.current[lookup.key] ?? '', items: shown, index: -1 }
        : undefined);
    };

    // Allowed values are known: no need to wait
    const local = localSuggestions(lookup, query.current);
    if (local) {
      show(local);
      return () => controller.abort();
    }

    setLoadingKey(lookup.key);
    const timer = setTimeout(() => {
      suggest!(lookup.field!, query.current, controller.signal, enteredValues(lookup.field!, resources, valuesRef.current))
        .then(show)
        .catch(() => {
          // Offline or the service is down: no suggestions
          if (!controller.signal.aborted) setLoadingKey(undefined);
        });
    }, SUGGEST_DEBOUNCE_MS);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [lookup?.key, query.before, query.current]);

  const setValue = (key: string, newValue: string, newCursor: number) => {
    setState((prev) => ({ ...prev, values: { ...prev.values, [key]: newValue } }));
    setCursors((prev) => ({ ...prev, [key]: newCursor }));
    setErrors((prev) => ({ ...prev, [key]: undefined }));
  };

  const removeItem = (fieldIdx: number, id: number) => {
    setState((prev) => ({ ...prev, items: { ...prev.items, [fieldIdx]: (prev.items[fieldIdx] ?? []).filter((i) => i !== id) } }));
  };

  /** Moves the focus. Leaving a list item that is still empty removes it. */
  const focusLine = (target: FocusableLine | undefined) => {
    const left = input?.item;
    const isSameItem = target?.kind === 'input' && target.input.item?.id === left?.id && target.input.item?.fieldIdx === left?.fieldIdx;
    if (left && !isSameItem && isItemEmpty(fields[left.fieldIdx], left.fieldIdx, left.id, state.values)) {
      removeItem(left.fieldIdx, left.id);
    }

    if (target) {
      setFocusKey(target.key);
      const targetInput = target.kind === 'input' ? target.input : undefined;
      setQuery(suggestionQuery(targetInput, targetInput ? state.values[targetInput.key] ?? '' : ''));
    }
  };

  const submit = () => {
    const allErrors = validateForm(fields, state);
    if (Object.values(allErrors).some(Boolean)) {
      setErrors(allErrors);
      // Errors inside a closed group: open it to show them
      const closedWithError = fields.flatMap((f, idx) => f.form?.kind === 'object' && !state.open.has(idx)
        && f.form.fields.some((sub) => allErrors[subKey(idx, OBJECT_ITEM, sub.key)]) ? [idx] : []);
      if (closedWithError.length > 0) {
        setState((prev) => ({ ...prev, open: new Set([...prev.open, ...closedWithError]) }));
      }

      // Errors under a closed "More options": show them
      const moreWithError = resourceIndexes(resources).flatMap(({ resourceIdx, start, end }) => !state.more.has(resourceIdx)
        && fields.slice(start, end).some((f, offset) => f.more && Object.entries(allErrors)
          .some(([key, error]) => error && (key === fieldKey(start + offset) || key.startsWith(`${fieldKey(start + offset)}.`)))) ? [resourceIdx] : []);
      if (moreWithError.length > 0) {
        setState((prev) => ({ ...prev, more: new Set([...prev.more, ...moreWithError]) }));
      }

      const firstError = focusables.find((l) => allErrors[errorKey(l)])
        ?? focusables.find((l) => l.kind === 'group' && closedWithError.includes(l.fieldIdx));
      if (firstError) {
        setFocusKey(firstError.key);
      }

      return;
    }

    onSubmit(fields.map((field, idx) => fieldValue(field, idx, state)));
  };

  /** Closes the group or "More options" the focus is in (or on), and focuses its row */
  const closeOpen = (target: OpenContainer) => {
    if (target.kind === 'group') {
      setState((prev) => {
        const open = new Set(prev.open);
        open.delete(target.fieldIdx);
        return { ...prev, open };
      });
    } else {
      setState((prev) => {
        const more = new Set(prev.more);
        more.delete(target.resourceIdx);
        return { ...prev, more };
      });
    }

    focusLine(focusables.find((l) => l.key === target.rowKey));
  };

  const escapeTarget = focused ? openContainer(focused, fields, resources, state, focusables) : undefined;

  useInput((text, rawKey) => {
    const key = withEnter(text, rawKey);
    // Esc is easy to press by accident: it only steps back. Ctrl+C cancels.
    if (key.ctrl && text === 'c') {
      onCancel();
      return;
    }

    if (key.escape) {
      if (escapeTarget) closeOpen(escapeTarget);
      return;
    }

    if (!focused) {
      return;
    }

    if (focused.kind === 'submit') {
      if (key.return) {
        submit();
      } else if (key.upArrow) {
        focusLine(focusables[Math.max(0, focusedIdx - 1)]);
      }

      return;
    }

    // "More options": → (or space, or Enter) shows them, ← hides them
    if (focused.kind === 'more') {
      const { resourceIdx, open, key: lineKey } = focused;
      const shows = key.rightArrow || text === ' ' || key.return;
      if ((shows && !open) || ((key.leftArrow || key.return) && open)) {
        setState((prev) => {
          const more = new Set(prev.more);
          if (open) more.delete(resourceIdx); else more.add(resourceIdx);
          return { ...prev, more };
        });
        if (!open) {
          focusAfter.current = lineKey;
        }

        return;
      }

      if (!key.upArrow && !key.downArrow) {
        return;
      }
    }

    // The focused field's suggestions, and the highlighted one
    const current = input && suggestions?.inputKey === input.key ? suggestions : undefined;
    const highlighted = current && current.index >= 0 ? current.items[current.index] : undefined;

    /** Highlights a suggestion and puts it in the field; -1 clears the highlight and puts back what was typed */
    const highlight = (shownSuggestions: Suggestions, index: number) => {
      const newValue = index === -1 ? shownSuggestions.value : completedValue(input!, shownSuggestions.before, shownSuggestions.items[index]);
      setSuggestions({ ...shownSuggestions, index });
      setValue(input!.key, newValue, [...newValue].length);
    };

    if (key.tab) {
      if (!input || !current || current.items.length === 0) {
        return;
      }

      const count = current.items.length;
      // A single suggestion is filled in and the new value looked up, so the next Tab goes on (into a folder, for paths).
      // When it is what was looked up, there is nothing more to complete.
      if (count === 1) {
        const [item] = current.items;
        const newValue = completedValue(input, current.before, item);
        setValue(input.key, newValue, [...newValue].length);
        if (item === current.query) {
          setSuggestions({ ...current, index: 0 });
        } else {
          setQuery(suggestionQuery(input, newValue));
        }

        return;
      }

      // The first Tab fills in the start every suggestion shares, when it is longer than what was typed
      const prefix = current.index === -1 && !key.shift ? sharedStart(current.query, current.items) : undefined;
      if (prefix !== undefined) {
        const newValue = current.before + (input.type === 'array' ? formatPartialListItem(prefix) : prefix);
        setValue(input.key, newValue, [...newValue].length);
        setQuery(suggestionQuery(input, newValue));
        return;
      }

      highlight(current, key.shift
        ? (current.index <= 0 ? count - 1 : current.index - 1)
        : (current.index + 1) % count);
      return;
    }

    if (key.upArrow) {
      focusLine(focusables[Math.max(0, focusedIdx - 1)]);
      return;
    }

    if (key.downArrow) {
      focusLine(focusables[Math.min(focusables.length - 1, focusedIdx + 1)]);
      return;
    }

    if (key.return) {
      // Enter takes the highlighted suggestion (already in the field) and stays: the new value's suggestions are looked
      // up, so a folder shows its contents. When that is what was looked up, the highlight is only cleared.
      if (input && current && highlighted !== undefined) {
        const newQuery = suggestionQuery(input, value);
        if (newQuery.before === current.before && newQuery.current === current.query) {
          setSuggestions({ ...current, index: -1 });
        } else {
          setQuery(newQuery);
        }

        return;
      }

      if (focused.kind === 'group') {
        const { fieldIdx } = focused;
        const isOpen = state.open.has(fieldIdx);
        setState((prev) => {
          const open = new Set(prev.open);
          if (isOpen) open.delete(fieldIdx); else open.add(fieldIdx);
          return { ...prev, open };
        });
        // Opening goes to the group's first key
        if (!isOpen) {
          setFocusKey(subLineKey(fieldIdx, OBJECT_ITEM, firstSubKey(fields[fieldIdx])));
          setQuery({ before: '', current: state.values[subKey(fieldIdx, OBJECT_ITEM, firstSubKey(fields[fieldIdx]))] ?? '' });
        }

        return;
      }

      if (focused.kind === 'add') {
        const { fieldIdx } = focused;
        const id = nextItemId(state.items);
        setState((prev) => ({ ...prev, items: { ...prev.items, [fieldIdx]: [...(prev.items[fieldIdx] ?? []), id] } }));
        setErrors((prev) => ({ ...prev, [errorKey(focused)]: undefined }));
        setFocusKey(subLineKey(fieldIdx, id, firstSubKey(fields[fieldIdx])));
        setQuery({ before: '', current: '' });
        return;
      }

      // Enter on an empty item finishes the list: the item is removed and the focus goes past the list
      const item = input!.item;
      if (item && isItemEmpty(fields[item.fieldIdx], item.fieldIdx, item.id, state.values)) {
        removeItem(item.fieldIdx, item.id);
        const addIdx = focusables.findIndex((l) => l.kind === 'add' && l.fieldIdx === item.fieldIdx);
        const next = focusables.slice(addIdx + 1).find((l) => l.kind !== 'more');
        if (next) {
          setFocusKey(next.key);
          const nextInput = next.kind === 'input' ? next.input : undefined;
          setQuery(suggestionQuery(nextInput, nextInput ? state.values[nextInput.key] ?? '' : ''));
        }

        return;
      }

      const error = validateInput(input!, value);
      if (error) {
        setErrors((prev) => ({ ...prev, [input!.key]: error }));
        return;
      }

      // Enter goes on to the next field (the last one goes to Submit): "More options" rows are only opened on purpose
      // (↑/↓ to reach them)
      focusLine(focusables.slice(focusedIdx + 1).find((l) => l.kind !== 'more'));
      return;
    }

    if (!input) {
      return;
    }

    const length = [...value].length;
    // The suggestions are on one row: while one is highlighted →/← move the highlight (← from the first one clears it),
    // and → at the end of the value highlights the first one. Elsewhere the arrows move the cursor.
    if (current && current.items.length > 0 && (key.leftArrow || key.rightArrow)) {
      if (highlighted !== undefined) {
        highlight(current, key.rightArrow ? Math.min(current.items.length - 1, current.index + 1) : current.index - 1);
        return;
      }

      if (key.rightArrow && cursor === length) {
        highlight(current, 0);
        return;
      }
    }

    const moveTo = key.leftArrow ? cursor - 1
      : key.rightArrow ? cursor + 1
        : key.home || (key.ctrl && text === 'a') ? 0
          : key.end || (key.ctrl && text === 'e') ? length
            : undefined;
    if (moveTo !== undefined) {
      setCursors((prev) => ({ ...prev, [input.key]: Math.max(0, Math.min(length, moveTo)) }));
      return;
    }

    const chars = [...value];
    if (key.backspace || key.delete) {
      if (cursor === 0) {
        return;
      }

      const newValue = [...chars.slice(0, cursor - 1), ...chars.slice(cursor)].join('');
      setValue(input.key, newValue, cursor - 1);
      setQuery(suggestionQuery(input, newValue));
      if (highlighted !== undefined) setSuggestions({ ...current!, index: -1 });
      return;
    }

    // Ignore other control keys. Pasted lines become items of a list; elsewhere line breaks are dropped.
    if (text && !key.ctrl && !key.meta) {
      const typed = input.type === 'array' || input.keyValue
        ? text.replaceAll(/\r?\n|\r/g, ' ')
        : text.replaceAll(/[\n\r]/g, '');
      if (typed) {
        const inserted = [...typed];
        const newValue = [...chars.slice(0, cursor), ...inserted, ...chars.slice(cursor)].join('');
        setValue(input.key, newValue, cursor + inserted.length);
        setQuery(suggestionQuery(input, newValue));
        // Typing clears the highlight
        if (highlighted !== undefined) setSuggestions({ ...current!, index: -1 });
      }
    }
  });

  // The focused line shows its suggestions (and the keys to pick one) and its error right below it
  const shown = input && suggestions?.inputKey === input.key ? suggestions : undefined;
  const isPicking = Boolean(shown && shown.index >= 0);
  const isLoading = Boolean(input && loadingKey === input.key);
  const focusedIndent = (lines.find((l) => l.key === focused?.key)?.indent ?? 0) + 1;
  // Tab and ←/→ page through the suggestions: the row shows the page of the highlighted one
  const suggestionPages = shown ? pageSuggestions(shown.items, suggestionRowWidth(formWidth, focusedIndent)) : [];
  const suggestionPage = suggestionPages.find((page) => page.some(({ idx }) => idx === shown!.index)) ?? suggestionPages[0];
  const suggestionRows = suggestionPage ? [suggestionPage] : [];
  const shownLines = lines.flatMap((line): Line[] => {
    if (!focused || line.key !== focused.key) {
      return [line];
    }

    const indent = line.indent + 1;
    const error = errors[errorKey(focused)];
    return [
      line,
      ...(isLoading ? [{ kind: 'text', key: `${line.key}-suggestions-loading`, indent, text: '' } as Line] : []),
      ...(shown && !isLoading
        ? [
          ...suggestionRows.map((_, row) => ({ kind: 'text', key: `${line.key}-suggestions-${row}`, indent, text: '' } as Line)),
          { kind: 'text', key: `${line.key}-suggestion-keys`, indent, text: '' } as Line,
        ]
        : []),
      ...(error ? [{ kind: 'text', key: `${line.key}-error`, indent, text: error, color: 'red' } as Line] : []),
    ];
  });

  const focusedLine = shownLines.findIndex((l) => l.key === focused?.key);
  const activeHeader = headerOf(shownLines, Math.max(0, focusedLine));
  const help = focused ? focusedHelp(focused, fields, state) : undefined;
  const hints = keyHints(focused, state, Boolean(escapeTarget), isPicking);

  // The form gets the rows the title, subtitle and key hints leave (they can wrap), and the "more lines" rows
  const hintText = `${!isWide && help ? `${help.optional ? 'optional · ' : ''}${help.hint} · ` : ''}${hints.map(([key, action]) => `${key} ${action}`).join(' · ')}`;
  const chrome = FORM_CHROME_ROWS + wrappedRows(title, columns) + wrappedRows(subtitle, columns)
    + (title || subtitle ? 1 : 0) + wrappedRows(hintText, columns);
  const maxVisibleLines = props.maxVisibleLines ?? Math.max(3, rows - chrome - 2);
  const { start, end } = visibleWindow(shownLines, Math.max(0, focusedLine), maxVisibleLines);
  const scrolls = start > 0 || end < shownLines.length;

  const form = (
    <Box flexDirection="column" width={formWidth}>
      {start > 0 && <Text {...MUTED}>  ↑ {start} more lines</Text>}
      {shownLines.slice(start, end).map((line) => {
        if (line.key.endsWith('-suggestions-loading')) {
          return <SuggestionsLoading indent={line.indent} key={line.key} />;
        }

        const row = /-suggestions-(\d+)$/.exec(line.key);
        if (row && shown) {
          return <SuggestionRow indent={line.indent} items={suggestionRows[Number(row[1])] ?? []} key={line.key} selected={shown.index} total={shown.items.length} />;
        }

        if (line.key.endsWith('-suggestion-keys')) {
          return <SuggestionKeys indent={line.indent} isPicking={isPicking} key={line.key} />;
        }

        return (
          <LineView
            cursor={cursor}
            error={line.kind === 'text' || line.kind === 'entry' || line.kind === 'header' ? undefined : errors[errorKey(line)]}
            fields={fields}
            isActive={line.key === activeHeader}
            isFocused={line.key === focused?.key}
            isWide={isWide}
            key={line.key}
            line={line}
            state={state}
          />
        );
      })}
      {end < shownLines.length && <Text {...MUTED}>  ↓ {shownLines.length - end} more lines</Text>}
    </Box>
  );

  return (
    <Box flexDirection="column">
      {title && <Text bold>{title}</Text>}
      {subtitle && <Text {...MUTED}>{subtitle}</Text>}

      {/* While the form scrolls the row is as tall as it, so a long help panel is cut instead of growing the page */}
      <Box height={scrolls ? end - start + (start > 0 ? 1 : 0) + (end < shownLines.length ? 1 : 0) : undefined} marginTop={title || subtitle ? 1 : 0} overflow="hidden">
        {form}
        {isWide && (
          <Box
            borderBottom={false}
            borderColor={BOX_BORDER}
            borderRight={false}
            borderStyle="single"
            borderTop={false}
            flexDirection="column"
            flexShrink={0}
            gap={1}
            paddingLeft={1}
            width={panelWidth}
          >
            {help && <Box flexDirection="column" flexShrink={0} gap={1}><HelpPanel help={help} width={panelWidth - 2} /></Box>}
          </Box>
        )}
      </Box>

      <Box marginTop={1}>
        {isWide || !help
          ? <KeyHints hints={hints} />
          : <Text><Text {...MUTED}>{help.optional ? 'optional · ' : ''}{help.hint} · </Text><KeyHints hints={hints} /></Text>}
      </Box>
    </Box>
  );
}

/** Rows around the form besides the title, subtitle and hints: the reporter's top margin, the gap above the hints, one spare */
const FORM_CHROME_ROWS = 3;

/** How many rows a line of text takes in the terminal once it wraps; 0 for none */
function wrappedRows(text: string | undefined, columns: number): number {
  if (!text) return 0;
  return text.split('\n').reduce((sum, line) => sum + Math.max(1, Math.ceil([...line].length / Math.max(1, columns))), 0);
}

/** The focused field's name, description and what to type, wrapped to the panel */
function HelpPanel(props: { help: FocusedHelp; width: number }) {
  const { help, width } = props;
  return (
    <>
      <Box flexDirection="column">
        <Text><Text bold>{help.label}</Text>{help.optional && <Text {...MUTED}>  optional</Text>}</Text>
        {help.description && <Text {...MUTED}>{wrapWords(help.description, width).join('\n')}</Text>}
      </Box>
      <Text>{wrapWords(help.hint, width).join('\n')}</Text>
    </>
  );
}

/**
 * Wraps text at spaces, so lines don't start with one (Ink's own wrapping keeps them). Words longer than the width are
 * cut.
 */
export function wrapWords(text: string, width: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (let word of paragraph.split(/\s+/).filter(Boolean)) {
      while ([...word].length > width) {
        if (line) {
          lines.push(line);
          line = '';
        }

        lines.push([...word].slice(0, width).join(''));
        word = [...word].slice(width).join('');
      }

      if (line && [...line].length + 1 + [...word].length > width) {
        lines.push(line);
        line = word;
      } else {
        line = line ? `${line} ${word}` : word;
      }
    }

    lines.push(line);
  }

  return lines;
}

/**
 * The keys to pick a suggestion, under the suggestions: Tab completes (or cycles), ←/→ choose one, and Enter takes the
 * highlighted one.
 */
function SuggestionKeys(props: { indent: number; isPicking: boolean }) {
  return (
    <Text>
      {' '.repeat(2 + (props.indent * INDENT.length))}
      <Text>Tab</Text><Text {...MUTED}> complete · </Text><Text>←→</Text><Text {...MUTED}> choose</Text>
      {props.isPicking && <><Text {...MUTED}> · </Text><Text>Enter</Text><Text {...MUTED}> pick</Text></>}
    </Text>
  );
}

function LineView(props: {
  cursor: number;
  error?: string;
  fields: ParameterListField[];
  /** A header: its resource is the one being filled in */
  isActive: boolean;
  isFocused: boolean;
  isWide: boolean;
  line: Line;
  state: FormState;
}) {
  const { line, isActive, isFocused, isWide, error, cursor, fields, state } = props;
  const indent = INDENT.repeat(line.indent);
  const pointer = <Text color={ACCENT}>{isFocused ? '❯ ' : '  '}</Text>;

  if (line.kind === 'header') {
    return (
      <Text>
        {isActive
          ? <Text bold {...BADGE}>{` ${line.label} `}</Text>
          : <Text bold {...BADGE_MUTED}>{` ${line.label} `}</Text>}
        {line.needed > 0 && <Text color={WARNING}>{`  ${line.needed} ${line.needed === 1 ? 'value' : 'values'} needed`}</Text>}
      </Text>
    );
  }

  if (line.kind === 'text') {
    return (
      <Text bold={line.bold} color={line.color} {...muted(line.dim)}>{'  '}{indent}{line.text}</Text>
    );
  }

  if (line.kind === 'entry') {
    return (
      <Text>{'  '}{indent}{line.label.padEnd(line.labelWidth)}  <Text bold>{line.value}</Text></Text>
    );
  }

  if (line.kind === 'add') {
    return (
      <Box>
        {pointer}
        <Text>{indent}</Text>
        <Text bold={isFocused} color={error ? 'red' : (isFocused ? ACCENT : undefined)} {...muted(!isFocused && !error)}>+ Add {line.label}</Text>
      </Box>
    );
  }

  if (line.kind === 'submit') {
    return (
      <Box>
        {pointer}
        {isFocused
          ? <Text bold {...BUTTON_FOCUSED}> Submit </Text>
          : <Text bold {...BADGE_MUTED}> Submit </Text>}
      </Box>
    );
  }

  if (line.kind === 'more') {
    const label = `More options (${line.count})`;
    return (
      <Box>
        {pointer}
        <Text>{indent}</Text>
        <Text bold={isFocused} color={isFocused ? ACCENT : undefined}>{line.open ? '▾ ' : '▸ '}{label}</Text>
        {!line.open && line.filled > 0 && <Text {...MUTED}>{`  ${line.filled} set`}</Text>}
      </Box>
    );
  }

  if (line.kind === 'group') {
    const field = fields[line.fieldIdx];
    const isOpen = state.open.has(line.fieldIdx);
    const summary = groupSummary(field, line.fieldIdx, state);
    const closedText = summary
      ? <Text>{summary}</Text>
      : <EmptyValue description={field.description} error={error} isWide={isWide} optional={field.optional} />;
    return (
      <Box>
        {pointer}
        <Text>{indent}</Text>
        <Text bold={isFocused} color={error ? 'red' : (isFocused ? ACCENT : undefined)}>{line.label.padEnd(line.labelWidth)}  </Text>
        <Text {...MUTED}>{isOpen ? '▾' : '▸ '}</Text>
        {isOpen ? null : closedText}
      </Box>
    );
  }

  const { input } = line;
  const value = state.values[input.key] ?? '';
  const chars = [...(input.sensitive ? '*'.repeat([...value].length) : value)];
  const emptyText = <EmptyValue description={input.description} error={error} isWide={isWide} optional={input.optional} placeholder={input.placeholder} />;
  return (
    <Box>
      {pointer}
      <Text>{indent}</Text>
      <Box flexShrink={0}>
        <Text bold={isFocused} color={error ? 'red' : (isFocused ? ACCENT : undefined)}>{input.label.padEnd(line.labelWidth)}  </Text>
      </Box>
      {isFocused
        ? (
          <>
            <Text color={ACCENT}>
              {chars.slice(0, cursor).join('')}
              <Text inverse>{chars[cursor] ?? ' '}</Text>
              {chars.slice(cursor + 1).join('')}
            </Text>
            {chars.length === 0 && !isWide && input.description && (
              <Text {...MUTED} italic wrap="truncate-end">{input.description}</Text>
            )}
          </>
        )
        : (chars.length > 0 ? <Text>{chars.join('')}</Text> : emptyText)}
    </Box>
  );
}

/**
 * An empty value: required ones are marked. Wide terminals show the description in the panel, narrower ones in place
 * of the value (cut to the line).
 */
function EmptyValue(props: { description?: string; error?: string; isWide: boolean; optional?: boolean; placeholder?: string }) {
  const { description, error, isWide, optional, placeholder } = props;
  if (placeholder !== undefined) {
    return <Text {...MUTED} wrap="truncate-end">{placeholder} (default)</Text>;
  }

  const marker = optional ? undefined : <Text color={error ? 'red' : WARNING}>___</Text>;
  if (!isWide && description) {
    return (
      <Text wrap="truncate-end">
        {marker && <>{marker} </>}
        <Text {...MUTED} italic>{description}</Text>
      </Text>
    );
  }

  return marker ?? <Text {...MUTED}>·</Text>;
}

/** In place of the suggestions while they are looked up */
function SuggestionsLoading(props: { indent: number }) {
  return (
    <Text>
      {' '.repeat(suggestionPrefix(props.indent))}
      <Spinner />
      <Text {...MUTED}>Looking up suggestions…</Text>
    </Text>
  );
}

/**
 * One page of suggestions. The highlighted one (picked with Tab or ←/→) is shown inverted. Dim counts on each side say
 * how many come before and after the page (Tab, Shift+Tab and ←/→ reach them).
 */
function SuggestionRow(props: { indent: number; items: Array<{ idx: number; item: string }>; selected: number; total: number }) {
  const { indent, items, selected, total } = props;
  const before = items[0]?.idx ?? 0;
  const after = total - before - items.length;
  return (
    <Text wrap="truncate-end">
      {' '.repeat(suggestionPrefix(indent))}
      {before > 0 && <Text {...MUTED}>{earlierLabel(before)}</Text>}
      {items.map(({ idx, item }, i) => (
        <Text key={item}>
          {idx === selected ? <Text {...BADGE}>{item}</Text> : <Text>{item}</Text>}
          {i < items.length - 1 || after > 0 ? '  ' : ''}
        </Text>
      ))}
      {after > 0 && <Text {...MUTED}>{laterLabel(after)}</Text>}
    </Text>
  );
}

function earlierLabel(count: number): string {
  return `‹ ${count}  `;
}

function laterLabel(count: number): string {
  return `${count} more ›`;
}

function suggestionPrefix(indent: number): number {
  return 2 + (indent * INDENT.length);
}

function suggestionRowWidth(columns: number, indent: number): number {
  return Math.max(20, columns - suggestionPrefix(indent) - 2);
}

/**
 * Splits the suggestions into pages that fit on a row of the given width, in order (best first). When they don't all
 * fit, room is kept for the counts of the suggestions before and after the page. A suggestion longer than a row gets a
 * page of its own (cut at the end of the row).
 */
export function pageSuggestions(items: string[], width: number): Array<Array<{ idx: number; item: string }>> {
  // Each suggestion is followed by two spaces, except the last one of a row without a count after it
  const fitsOnOneRow = items.reduce((sum, item) => sum + item.length + 2, 0) - 2 <= width;
  if (fitsOnOneRow) {
    return items.length > 0 ? [items.map((item, idx) => ({ idx, item }))] : [];
  }

  const room = width - earlierLabel(items.length).length - laterLabel(items.length).length;
  const pages: Array<Array<{ idx: number; item: string }>> = [];
  let page: Array<{ idx: number; item: string }> = [];
  let used = 0;
  for (const [idx, item] of items.entries()) {
    const itemWidth = item.length + 2;
    if (page.length > 0 && used + itemWidth > room) {
      pages.push(page);
      page = [];
      used = 0;
    }

    page.push({ idx, item });
    used += itemWidth;
  }

  if (page.length > 0) {
    pages.push(page);
  }

  return pages;
}

function initialState(fields: ParameterListField[]): FormState {
  const values: Record<string, string> = {};
  const items: Record<number, number[]> = {};
  const open = new Set<number>();
  let nextId = 0;

  for (const [idx, field] of fields.entries()) {
    if (!field.form || field.form.kind === 'keyValue') {
      values[fieldKey(idx)] = field.initialValue ?? '';
    } else if (field.form.kind === 'list') {
      // A list that must have items starts with one
      items[idx] = field.optional ? [] : [nextId++];
    } else if (!field.optional) {
      open.add(idx);
    }
  }

  return { values, open, items, more: new Set() };
}

function fieldLabel(field: ParameterListField): string {
  return field.label ?? parameterLabel(field.path.at(-1) ?? '');
}

function fieldKey(fieldIdx: number): string {
  return `f${fieldIdx}`;
}

/** Key of a key of an object group ({@link OBJECT_ITEM}) or of a list item */
function subKey(fieldIdx: number, item: number, key: string): string {
  return `f${fieldIdx}.${item}.${key}`;
}

function subLineKey(fieldIdx: number, item: number, key: string): string {
  return `input-${subKey(fieldIdx, item, key)}`;
}

function firstSubKey(field: ParameterListField): string {
  return field.form && field.form.kind !== 'keyValue' ? field.form.fields[0]?.key ?? '' : '';
}

function errorKey(line: FocusableLine): string {
  switch (line.kind) {
    case 'input': { return line.input.key; }
    case 'submit': { return SUBMIT_KEY; }
    case 'add': { return `${fieldKey(line.fieldIdx)}.add`; }
    case 'more': { return `${line.key}.more`; }
    default: { return `${fieldKey(line.fieldIdx)}.group`; }
  }
}

function nextItemId(items: Record<number, number[]>): number {
  return Math.max(-1, ...Object.values(items).flat()) + 1;
}

function subInput(fieldIdx: number, item: number, sub: SubParameter, optional: boolean): Input {
  return {
    key: subKey(fieldIdx, item, sub.key),
    label: sub.label,
    type: sub.type,
    itemsType: sub.itemsType,
    description: sub.description,
    optional,
    enum: sub.enum ?? (sub.type === 'boolean' ? ['yes', 'no'] : undefined),
    item: item === OBJECT_ITEM ? undefined : { fieldIdx, id: item },
  };
}

function fieldInput(field: ParameterListField, fieldIdx: number): Input {
  return {
    key: fieldKey(fieldIdx),
    label: fieldLabel(field),
    type: field.type,
    itemsType: field.itemsType,
    description: field.description,
    sensitive: field.sensitive,
    optional: field.optional,
    enum: field.enum ?? (field.type === 'boolean' ? ['yes', 'no'] : undefined),
    keyValue: field.form?.kind === 'keyValue',
    placeholder: field.placeholder,
    field,
  };
}

function isItemEmpty(field: ParameterListField, fieldIdx: number, id: number, values: Record<string, string>): boolean {
  return field.form?.kind === 'list'
    && field.form.fields.every((sub) => (values[subKey(fieldIdx, id, sub.key)] ?? '').trim() === '');
}

/** The value of a field as returned by the form: as typed, or JSON for groups (empty when nothing was filled in) */
function fieldValue(field: ParameterListField, fieldIdx: number, state: FormState): string {
  const { form } = field;
  if (!form || form.kind === 'keyValue') {
    return state.values[fieldKey(fieldIdx)] ?? '';
  }

  const toObject = (item: number) => Object.fromEntries(form.fields
    .map((sub) => ({ sub, text: (state.values[subKey(fieldIdx, item, sub.key)] ?? '').trim() }))
    .filter(({ text }) => text !== '')
    .map(({ sub, text }) => [sub.key, coerceParameterValue(text, sub.type, sub.itemsType)]));

  if (form.kind === 'object') {
    const object = toObject(OBJECT_ITEM);
    return Object.keys(object).length > 0 ? JSON.stringify(object) : '';
  }

  const list = (state.items[fieldIdx] ?? []).map(toObject).filter((item) => Object.keys(item).length > 0);
  return list.length > 0 ? JSON.stringify(list) : '';
}

function validateForm(fields: ParameterListField[], state: FormState): Record<string, string | undefined> {
  const errors: Record<string, string | undefined> = {};
  for (const [idx, field] of fields.entries()) {
    const { form } = field;
    if (!form || form.kind === 'keyValue') {
      errors[fieldKey(idx)] = validateInput(fieldInput(field, idx), state.values[fieldKey(idx)] ?? '');
      continue;
    }

    const validateItem = (item: number, mustBeFilled: boolean) => {
      const isFilled = form.fields.some((sub) => (state.values[subKey(idx, item, sub.key)] ?? '').trim() !== '');
      for (const sub of form.fields) {
        // Keys required by the schema only matter once the item (or an optional object) has a value
        const isOptional = !sub.required || !(isFilled || mustBeFilled);
        errors[subKey(idx, item, sub.key)] = validateInput(subInput(idx, item, sub, isOptional), state.values[subKey(idx, item, sub.key)] ?? '');
      }
    };

    if (form.kind === 'object') {
      validateItem(OBJECT_ITEM, !field.optional);
      continue;
    }

    const items = state.items[idx] ?? [];
    for (const item of items) {
      validateItem(item, false);
    }

    const hasItem = items.some((item) => !isItemEmpty(field, idx, item, state.values));
    errors[`${fieldKey(idx)}.add`] = !field.optional && !hasItem ? 'Add at least one' : undefined;
  }

  return errors;
}

function validateInput(input: Input, value: string): string | undefined {
  const trimmed = value.trim();
  if (trimmed === '') {
    return input.optional ? undefined : 'A value is required';
  }

  const isNumber = (text: string) => !Number.isNaN(Number(text));
  if ((input.type === 'number' || input.type === 'integer') && !isNumber(trimmed)) {
    return 'Must be a number';
  }

  if (input.type === 'integer' && !Number.isInteger(Number(trimmed))) {
    return 'Must be a whole number';
  }

  if (input.type === 'boolean' && !['false', 'n', 'no', 'true', 'y', 'yes'].includes(trimmed.toLowerCase())) {
    return 'Must be yes or no';
  }

  if (input.enum && input.type !== 'boolean' && input.type !== 'array' && !input.enum.includes(trimmed)) {
    return `Must be one of: ${input.enum.join(', ')}`;
  }

  if (input.keyValue && !trimmed.startsWith('{') && !splitListInput(trimmed).every((pair) => /^[^=]+=/.test(pair))) {
    return 'Enter KEY=value pairs separated by spaces';
  }

  if (input.type === 'array' && !trimmed.startsWith('[')) {
    const items = splitListInput(trimmed);
    if (input.optional ? false : items.length === 0) {
      return 'A value is required';
    }

    if ((input.itemsType === 'number' || input.itemsType === 'integer') && !items.every(isNumber)) {
      return 'Every item must be a number';
    }

    const unknown = input.enum && input.itemsType !== 'boolean' ? items.find((item) => !input.enum!.includes(item)) : undefined;
    if (unknown !== undefined) {
      return `"${unknown}" isn't allowed. Pick from: ${input.enum!.join(', ')}`;
    }
  }

  return undefined;
}

/** Inputs with allowed values, or completions (and a way to look them up), for text or lists of text, that aren't secret */
function canHaveSuggestions(input: Input, canLookUp: boolean): boolean {
  if (input.sensitive || input.keyValue || !(input.enum || (canLookUp && input.field?.completions))) {
    return false;
  }

  return input.type !== 'object'
    && (input.type !== 'array' || input.itemsType === 'string' || input.itemsType === undefined);
}

/** Allowed values that start with what was typed (all of them when none does). Undefined when they are looked up. */
function localSuggestions(input: Input, query: string): string[] | undefined {
  if (!input.enum) {
    return undefined;
  }

  const lower = query.toLowerCase();
  const matching = input.enum.filter((value) => value.toLowerCase().startsWith(lower));
  return matching.length > 0 ? matching : input.enum;
}

/** What to look up: the item being typed for lists (after the other items, without quotes), the whole value otherwise */
function suggestionQuery(input: Input | undefined, value: string): { before: string; current: string } {
  if (input?.type === 'array') {
    const { before, current } = lastListItem(value);
    return { before, current: current.replace(/^(["'])(.*)\1$/, '$2').replace(/^["']/, '') };
  }

  return { before: '', current: value.trim() };
}

/** The field's value with a suggestion in place of the item being typed (the whole value outside lists) */
function completedValue(input: Input, before: string, item: string): string {
  return input.type === 'array' ? before + formatListItem(item) : item;
}

/** An item that is still being typed: quoted when it needs to be, but left open so typing can go on */
function formatPartialListItem(item: string): string {
  return /[\s,"']/.test(item) ? `"${item.replaceAll('"', '')}` : item;
}

/**
 * The start shared by every suggestion, when they all start with what was typed (ignoring case, the suggestion's case
 * is kept) and it is longer than that. Undefined otherwise.
 */
export function sharedStart(typed: string, items: string[]): string | undefined {
  if (items.length === 0 || items.some((item) => !item.toLowerCase().startsWith(typed.toLowerCase()))) {
    return undefined;
  }

  let prefix = [...items[0]];
  for (const item of items.slice(1)) {
    const chars = [...item];
    let length = 0;
    while (length < prefix.length && length < chars.length && prefix[length] === chars[length]) {
      length++;
    }

    prefix = prefix.slice(0, length);
  }

  return prefix.length > [...typed].length ? prefix.join('') : undefined;
}

/** Ex: Autohide yes · Icon size 48 */
function groupSummary(field: ParameterListField, fieldIdx: number, state: FormState): string {
  if (field.form?.kind !== 'object') {
    return '';
  }

  return field.form.fields
    .map((sub) => ({ label: sub.label, text: (state.values[subKey(fieldIdx, OBJECT_ITEM, sub.key)] ?? '').trim() }))
    .filter(({ text }) => text !== '')
    .map(({ label, text }) => `${label} ${text}`)
    .join(' · ');
}

type FocusedHelp = { description?: string; hint: string; label: string; optional?: boolean };

/** What the focused line is and what to do there */
function focusedHelp(line: FocusableLine, fields: ParameterListField[], state: FormState): FocusedHelp {
  if (line.kind === 'group') {
    const field = fields[line.fieldIdx];
    const count = (field.form as GroupForm | undefined)?.fields.length ?? 0;
    return {
      label: line.label,
      description: field.description,
      hint: state.open.has(line.fieldIdx) ? 'Enter to close' : `Enter to open (${count} ${count === 1 ? 'setting' : 'settings'})`,
      optional: field.optional,
    };
  }

  if (line.kind === 'more') {
    return {
      label: `More options (${line.count})`,
      description: 'Other settings of this resource. Leave them empty to keep the defaults.',
      hint: line.open ? '← to hide' : '→ or Enter to show',
    };
  }

  if (line.kind === 'submit') {
    return { label: 'Submit', hint: 'Enter to continue with these values' };
  }

  if (line.kind === 'add') {
    const field = fields[line.fieldIdx];
    return {
      label: fieldLabel(field),
      description: field.description,
      hint: `Enter to add ${line.label} · an item left empty is removed`,
    };
  }

  const { input } = line;
  const hint = [expectedInput(input)];
  if (input.item) {
    hint.push('leave the item empty and press Enter to finish the list');
  } else if (input.optional) {
    hint.push('Enter to skip');
  }

  if (input.sensitive) {
    hint.push('hidden as you type');
  }

  return { label: input.label, description: input.description, hint: hint.join(' · '), optional: input.optional && !input.item };
}

function keyHints(focused: FocusableLine | undefined, state: FormState, canGoBack: boolean, isPicking: boolean): Array<[string, string]> {
  const hints: Array<[string, string]> = [['↑↓', 'move']];
  if (focused?.kind === 'more') {
    hints.push(focused.open ? ['←', 'hide'] : ['→', 'show']);
  }

  const enter = focused?.kind === 'submit' ? 'submit'
    : focused?.kind === 'group' ? (state.open.has(focused.fieldIdx) ? 'close' : 'open')
      : focused?.kind === 'add' ? 'add'
        : focused?.kind === 'more' ? (focused.open ? 'hide' : 'show')
          // A highlighted suggestion is taken and the focus stays
          : isPicking ? 'pick' : 'next';
  hints.push(['enter', enter]);
  if (canGoBack) {
    hints.push(['esc', 'back']);
  }

  hints.push(['ctrl+c', 'cancel']);
  return hints;
}

type OpenContainer =
  | { fieldIdx: number; kind: 'group'; rowKey: string }
  | { kind: 'more'; resourceIdx: number; rowKey: string };

/**
 * What Esc closes: the open object group the focus is in (or on), else the open "More options" of the focused field's
 * resource (or the row itself). Undefined when nothing open contains the focus.
 */
function openContainer(
  focused: FocusableLine,
  fields: ParameterListField[],
  resources: ParameterListResource[],
  state: FormState,
  focusables: FocusableLine[],
): OpenContainer | undefined {
  if (focused.kind === 'submit') {
    return undefined;
  }

  if (focused.kind === 'more') {
    return focused.open ? { kind: 'more', resourceIdx: focused.resourceIdx, rowKey: focused.key } : undefined;
  }

  const fieldIdx = focused.kind === 'input' ? Number(/^f(\d+)/.exec(focused.input.key)?.[1]) : focused.fieldIdx;
  const field = fields[fieldIdx];
  if (!field) {
    return undefined;
  }

  // In (or on) an open object group
  const isInGroup = focused.kind === 'group' || (focused.kind === 'input' && focused.input.key.startsWith(`${fieldKey(fieldIdx)}.${OBJECT_ITEM}.`));
  if (field.form?.kind === 'object' && isInGroup && state.open.has(fieldIdx)) {
    const row = focusables.find((l) => l.kind === 'group' && l.fieldIdx === fieldIdx);
    if (row) {
      return { kind: 'group', fieldIdx, rowKey: row.key };
    }
  }

  if (field.more) {
    const resourceIdx = resourceIndexes(resources).find(({ start, end }) => fieldIdx >= start && fieldIdx < end)?.resourceIdx;
    const row = focusables.find((l) => l.kind === 'more' && l.resourceIdx === resourceIdx);
    if (resourceIdx !== undefined && row && state.more.has(resourceIdx)) {
      return { kind: 'more', resourceIdx, rowKey: row.key };
    }
  }

  return undefined;
}

/** Where each resource's fields are in the form's list of fields */
/**
 * The values entered so far for the other top level fields of the resource `field` belongs to, by parameter name.
 * Lists are split into their items.
 */
function enteredValues(field: ParameterListField, resources: ParameterListResource[], values: Record<string, string>): Record<string, unknown> {
  const fields = resources.flatMap((r) => r.fields);
  const fieldIdx = fields.indexOf(field);
  const range = resourceIndexes(resources).find(({ start, end }) => fieldIdx >= start && fieldIdx < end);
  if (!range) {
    return {};
  }

  const entered: Record<string, unknown> = {};
  for (let idx = range.start; idx < range.end; idx++) {
    const other = fields[idx];
    const value = values[fieldKey(idx)];
    if (idx === fieldIdx || !value || other.path.length !== 1 || typeof other.path[0] !== 'string') {
      continue;
    }

    entered[other.path[0]] = other.type === 'array' ? splitListInput(value) : value;
  }

  return entered;
}

function resourceIndexes(resources: ParameterListResource[]): Array<{ end: number; resourceIdx: number; start: number }> {
  let start = 0;
  return resources.map((resource, resourceIdx) => {
    const range = { resourceIdx, start, end: start + resource.fields.length };
    start = range.end;
    return range;
  });
}

/** The key of the header of the resource a line is in */
function headerOf(lines: Line[], idx: number): string | undefined {
  for (let i = Math.min(idx, lines.length - 1); i >= 0; i--) {
    if (lines[i].kind === 'header') {
      return lines[i].key;
    }
  }

  return undefined;
}

function expectedInput(input: Input): string {
  if (input.keyValue) {
    return 'Enter KEY=value pairs separated by spaces';
  }

  if (input.enum && input.type !== 'boolean' && input.type !== 'array') {
    return `One of: ${input.enum.join(', ')}`;
  }

  if (input.enum && input.type === 'array' && input.itemsType !== 'boolean') {
    return `Any of: ${input.enum.join(', ')} (separated by spaces)`;
  }

  switch (input.type) {
    case 'array': { return 'Separate items with spaces'; }
    case 'boolean': { return 'Enter yes or no'; }
    case 'integer': { return 'Enter a whole number'; }
    case 'number': { return 'Enter a number'; }
    case 'object': { return 'Enter a JSON object, e.g. {"key": "value"}'; }
    default: { return 'Enter text'; }
  }
}

/** Lays out every resource as labelled values. Field lines are numbered across all resources in order. */
function layoutResources(resources: ParameterListResource[], state: FormState): Line[] {
  const lines: Line[] = [];
  let fieldOffset = 0;

  for (const [resourceIdx, resource] of resources.entries()) {
    const keyPrefix = `${resource.id}-${resourceIdx}`;
    if (resourceIdx > 0) {
      lines.push({ kind: 'text', key: `${keyPrefix}-spacer`, indent: 0, text: '' });
    }

    lines.push({
      kind: 'header',
      key: `${keyPrefix}-header`,
      indent: 0,
      label: resource.id,
      needed: resource.fields.filter((f) => !f.optional).length,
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
    const config = resource.fields.filter((f) => !f.more).reduce<Record<string, unknown>>((result, field) => {
      const [key, ...rest] = field.path;
      return { ...result, [key]: setValueAtPath(result[key], rest, FIELD_MARKER) };
    }, Object.fromEntries(Object.entries(resource.config).filter(([key]) => !HIDDEN_KEYS.has(key))));

    const context: LayoutContext = {
      fieldIdxByPath,
      fieldPaths: resource.fields.map((f) => f.path),
      fields: resource.fields,
      fieldOffset,
      keyPrefix,
      sensitiveKeys: resource.sensitiveKeys ?? [],
      state,
    };
    layoutChildren(config, [], 1, context, lines);

    // The other optional parameters, collapsed under one row
    const more = resource.fields.flatMap((f, idx) => f.more ? [{ field: f, fieldIdx: fieldOffset + idx }] : []);
    if (more.length > 0) {
      const isOpen = state.more.has(resourceIdx);
      lines.push({
        kind: 'more',
        key: `${keyPrefix}-more`,
        indent: 1,
        resourceIdx,
        count: more.length,
        filled: more.filter(({ field, fieldIdx }) => fieldValue(field, fieldIdx, state).trim() !== '').length,
        open: isOpen,
      });
      if (isOpen) {
        const moreConfig = Object.fromEntries(more.map(({ field }) => [field.path[0], FIELD_MARKER]));
        layoutChildren(moreConfig, [], 2, context, lines);
      }
    }

    fieldOffset += resource.fields.length;
  }

  lines.push(
    { kind: 'text', key: `${SUBMIT_KEY}-spacer`, indent: 0, text: '' },
    { kind: 'submit', key: SUBMIT_KEY, indent: 0 },
  );
  return lines;
}

// Marks where a field goes while the resource is laid out. Never shown.
const FIELD_MARKER = '\u{0}codify-field\u{0}';

type LayoutContext = {
  fieldIdxByPath: Map<string, number>;
  fieldPaths: Array<Array<number | string>>;
  fields: ParameterListField[];
  fieldOffset: number;
  keyPrefix: string;
  sensitiveKeys: string[];
  state: FormState;
}

/** The entries of an object or array, one per line, with their labels aligned */
function layoutChildren(value: Record<string, unknown>, path: Array<number | string>, indent: number, context: LayoutContext, lines: Line[]): void {
  const entries: Array<[number | string, unknown]> = Array.isArray(value) ? value.map((v, i) => [i, v]) : Object.entries(value);
  const labels = entries.map(([key]) => {
    const fieldIdx = context.fieldIdxByPath.get(pathKey([...path, key]));
    return fieldIdx === undefined ? parameterLabel(key) : fieldLabel(context.fields[fieldIdx - context.fieldOffset]);
  });
  const labelWidth = Math.min(MAX_LABEL_WIDTH, Math.max(0, ...labels.map((l) => l.length)));

  for (const [idx, [key, child]] of entries.entries()) {
    const childPath = [...path, key];
    const lineKey = `${context.keyPrefix}-${pathKey(childPath)}`;

    const fieldIdx = context.fieldIdxByPath.get(pathKey(childPath));
    if (fieldIdx !== undefined) {
      layoutField(context.fields[fieldIdx - context.fieldOffset], fieldIdx, lineKey, indent, labelWidth, context.state, lines);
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

/** A field: one input, a group of inputs (object) or its items and a row to add one (list of objects) */
function layoutField(
  field: ParameterListField,
  fieldIdx: number,
  lineKey: string,
  indent: number,
  labelWidth: number,
  state: FormState,
  lines: Line[],
): void {
  const { form } = field;
  if (!form || form.kind === 'keyValue') {
    lines.push({ kind: 'input', key: lineKey, indent, input: fieldInput(field, fieldIdx), labelWidth });
    return;
  }

  const subWidth = Math.min(MAX_LABEL_WIDTH, Math.max(0, ...form.fields.map((sub) => sub.label.length)));
  const pushSubs = (item: number, subIndent: number) => {
    for (const sub of form.fields) {
      lines.push({
        kind: 'input',
        key: subLineKey(fieldIdx, item, sub.key),
        indent: subIndent,
        input: subInput(fieldIdx, item, sub, !sub.required),
        labelWidth: subWidth,
      });
    }
  };

  if (form.kind === 'object') {
    lines.push({ kind: 'group', key: lineKey, indent, fieldIdx, label: fieldLabel(field), labelWidth });
    if (state.open.has(fieldIdx)) {
      pushSubs(OBJECT_ITEM, indent + 1);
    }

    return;
  }

  const items = state.items[fieldIdx] ?? [];
  lines.push({
    kind: 'text',
    key: `${lineKey}-label`,
    indent,
    text: `${fieldLabel(field)}${field.optional && items.length === 0 ? '  (optional)' : ''}`,
    dim: true,
  });
  for (const [position, item] of items.entries()) {
    lines.push({ kind: 'text', key: `${lineKey}-item-${item}`, indent: indent + 1, text: `${form.itemLabel || 'Item'} ${position + 1}`, bold: true });
    pushSubs(item, indent + 2);
  }

  lines.push({ kind: 'add', key: `${lineKey}-add`, indent: indent + 1, fieldIdx, label: lowerFirst(form.itemLabel || 'an item') });
}

/** Ex: Alias => alias, SSH key => SSH key */
function lowerFirst(text: string): string {
  return /^[A-Z][a-z]/.test(text) ? text[0].toLowerCase() + text.slice(1) : text;
}

function pathKey(path: Array<number | string>): string {
  return JSON.stringify(path);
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
  while (header >= 0 && lines[header].kind !== 'header') {
    header--;
  }

  const nextHeader = lines.findIndex((l, idx) => idx > focused && l.kind === 'header');
  const blockEnd = nextHeader === -1 ? total : nextHeader;
  // The suggestions, their keys and an error come right after the focused field
  const focusedEnd = Math.min(total, focused + 3 + SUGGESTION_ROWS);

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
