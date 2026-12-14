import { Text } from 'ink';
import React, { useEffect, useRef, useState } from 'react';

import { formatListItem, lastListItem, splitListInput } from '../../../utils/missing-parameters.js';
import { ACCENT, BADGE, MUTED } from '../../theme.js';
import Spinner from '../progress/spinner.js';

/**
 * Suggestions on one row under a text input, shared by the parameter prompts and the variable form so both complete
 * the same way. While suggestions are shown one of them is marked (the first by default): it is what Tab takes.
 * - Tab puts the marked suggestion in the input (in place of the item being typed for lists).
 * - → and ← move the mark along the row when the cursor is at the end of the value (paging the row). Elsewhere, and ←
 *   on the first suggestion, they move the cursor.
 * - Enter puts the marked suggestion in the input and stays there once the mark was moved with the arrows. Otherwise it
 *   is left to the form (the value stays as typed).
 * - Typing marks the first suggestion of the new results again.
 *
 * After a suggestion is put in the input, a folder (ending with /) shows what is in it. Anything else closes the row
 * until the value is edited again.
 */

const SUGGEST_DEBOUNCE_MS = 120;
const MAX_SUGGESTIONS = 30;

/** The input suggestions are shown for */
export type SuggestionTarget = {
  /** Identifies the input. Suggestions looked up for another input are not shown. */
  key: string;
  /** The value is a list of items separated by spaces: the last item is completed */
  isList?: boolean;
  value: string;
  /** Position of the cursor in the value (in characters) */
  cursor: number;
  /** Puts a new value in the input, with the cursor at its end */
  setValue: (value: string) => void;
  /** Known values that start with the query (no waiting). Undefined when they must be looked up with {@link find}. */
  local?: (query: string) => string[] | undefined;
  /** Looks the suggestions up (debounced, a spinner is shown meanwhile). Failures show no suggestions. */
  find?: (query: string, signal: AbortSignal) => Promise<string[]>;
}

export type SuggestionQuery = {
  /** Text before the item being completed (the other items of a list) */
  before: string;
  /** The item being completed */
  current: string;
}

export type Suggestions = {
  inputKey: string;
  /** Text before the item being completed (the other items of a list) */
  before: string;
  /** The item being completed, as it was when the suggestions were looked up */
  query: string;
  items: string[];
  /** The marked suggestion: Tab takes it */
  index: number;
  /** The mark was moved with the arrows since the value was last edited: Enter takes it too */
  chosen: boolean;
}

/** The keys of Ink's useInput this needs */
export type SuggestionKey = {
  leftArrow?: boolean;
  return?: boolean;
  rightArrow?: boolean;
  shift?: boolean;
  tab?: boolean;
}

export type SuggestionsState = {
  /** The suggestions of the target, when it has some */
  shown?: Suggestions;
  /** The target's suggestions are being looked up */
  isLoading: boolean;
  /** The mark was moved with the arrows (Enter takes the marked suggestion) */
  chosen: boolean;
  /** Looks up the suggestions for a value (ex: the value of the input the focus moved to) */
  lookUp: (value: string, isList?: boolean) => void;
  /** Sets what is looked up as it is (ex: the empty first key of a new list item) */
  setQuery: (query: SuggestionQuery) => void;
  /**
   * Handles Tab, ←/→ and Enter while suggestions are shown. Returns false for keys it leaves to the form: Enter when the
   * mark wasn't moved, ←/→ that move the cursor, Shift+Tab, everything else.
   */
  handleKey: (key: SuggestionKey) => boolean;
  /** The target's value was typed or deleted: its suggestions are looked up and the first one is marked */
  edited: (value: string) => void;
}

/**
 * The suggestions of the focused input and the keys that choose them. `target` is undefined when the focused input
 * has no suggestions. `initial` is what is looked up first.
 */
export function useSuggestions(target: SuggestionTarget | undefined, initial: () => SuggestionQuery): SuggestionsState {
  // What suggestions are looked up for. Changed by typing, moving to another input and taking a suggestion. Moving the
  // mark doesn't change it, so the row stays.
  const [query, setQuery] = useState(initial);
  const [suggestions, setSuggestions] = useState<Suggestions | undefined>();
  // The input whose suggestions are being looked up: a spinner is shown in their place
  const [loadingKey, setLoadingKey] = useState<string | undefined>();
  // Set when a suggestion that isn't a folder was taken: the next query (its value) is not looked up, so the row closes
  const skipLookup = useRef(false);

  // The latest target, read by lookups without re-running them each time it changes
  const targetRef = useRef(target);
  targetRef.current = target;

  useEffect(() => {
    setSuggestions(undefined);
    setLoadingKey(undefined);
    const lookup = targetRef.current;
    if (skipLookup.current) {
      skipLookup.current = false;
      return;
    }

    if (!lookup) {
      return;
    }

    const controller = new AbortController();
    const show = (items: string[]) => {
      if (controller.signal.aborted) return;
      setLoadingKey(undefined);
      const taken = lookup.isList ? new Set(splitListInput(query.before)) : new Set<string>();
      const shown = items.filter((item) => !taken.has(item)).slice(0, MAX_SUGGESTIONS);
      setSuggestions(shown.length > 0
        ? { inputKey: lookup.key, before: query.before, query: query.current, items: shown, index: 0, chosen: false }
        : undefined);
    };

    // Known values: no need to wait
    const local = lookup.local?.(query.current);
    if (local) {
      show(local);
      return () => controller.abort();
    }

    if (!lookup.find) {
      return;
    }

    setLoadingKey(lookup.key);
    const timer = setTimeout(() => {
      lookup.find!(query.current, controller.signal)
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
  }, [target?.key, query.before, query.current]);

  const shown = target && suggestions?.inputKey === target.key ? suggestions : undefined;

  /**
   * Puts the marked suggestion in the input. A folder shows what is in it (the new value is looked up), anything else
   * closes the row until the value is edited. When the value is what was looked up already, nothing is looked up again.
   */
  const take = (current: Suggestions) => {
    const item = current.items[current.index];
    const newValue = completedValue(target!.isList, current.before, item);
    target!.setValue(newValue);
    const newQuery = suggestionQuery(newValue, target!.isList);
    const isSame = newQuery.before === current.before && newQuery.current === current.query;
    if (item.endsWith('/')) {
      if (isSame) setSuggestions({ ...current, index: 0, chosen: false });
      else setQuery(newQuery);
      return;
    }

    if (isSame) {
      setSuggestions(undefined);
    } else {
      skipLookup.current = true;
      setQuery(newQuery);
    }
  };

  const handleKey = (key: SuggestionKey): boolean => {
    if (!target || !shown || shown.items.length === 0) {
      return false;
    }

    if (key.tab) {
      if (key.shift) return false;
      take(shown);
      return true;
    }

    if (key.return) {
      if (!shown.chosen) return false;
      take(shown);
      return true;
    }

    // The suggestions are on one row: at the end of the value →/← move the mark. Elsewhere, and ← from the first
    // suggestion, they move the cursor.
    if ((key.leftArrow || key.rightArrow) && target.cursor === [...target.value].length) {
      if (key.rightArrow) {
        setSuggestions({ ...shown, index: Math.min(shown.items.length - 1, shown.index + 1), chosen: true });
        return true;
      }

      if (shown.index > 0) {
        setSuggestions({ ...shown, index: shown.index - 1, chosen: true });
        return true;
      }

      // Leaving the row for the text: Enter goes back to moving on
      if (shown.chosen) setSuggestions({ ...shown, chosen: false });
    }

    return false;
  };

  const edited = (value: string) => {
    setQuery(suggestionQuery(value, target?.isList));
    // Typing marks the first suggestion again (until the new ones are shown)
    if (shown && (shown.index !== 0 || shown.chosen)) setSuggestions({ ...shown, index: 0, chosen: false });
  };

  return {
    shown,
    isLoading: Boolean(target && loadingKey === target.key),
    chosen: Boolean(shown?.chosen),
    lookUp: (value, isList) => setQuery(suggestionQuery(value, isList)),
    setQuery,
    handleKey,
    edited,
  };
}

/** What to look up: the item being typed for lists (after the other items, without quotes), the whole value otherwise */
export function suggestionQuery(value: string, isList?: boolean): SuggestionQuery {
  if (isList) {
    const { before, current } = lastListItem(value);
    return { before, current: current.replace(/^(["'])(.*)\1$/, '$2').replace(/^["']/, '') };
  }

  return { before: '', current: value.trim() };
}

/**
 * A folder or file path as it is saved: without a trailing / (`~/code/` is `~/code`). `/` stays, `~/` becomes `~`.
 */
export function withoutTrailingSlash(value: string): string {
  if (value === '/' || !value.endsWith('/')) return value;
  return value.slice(0, -1);
}

/** Each item of a list of paths without a trailing / (see {@link withoutTrailingSlash}). Unchanged when none has one. */
export function listWithoutTrailingSlash(value: string): string {
  const items = splitListInput(value);
  const trimmed = items.map((item) => withoutTrailingSlash(item));
  return trimmed.some((item, idx) => item !== items[idx]) ? trimmed.map((item) => formatListItem(item)).join(' ') : value;
}

/** The value with a suggestion in place of the item being typed (the whole value outside lists) */
function completedValue(isList: boolean | undefined, before: string, item: string): string {
  return isList ? before + formatListItem(item) : item;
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

/** The page of suggestions to show: the one with the marked suggestion (←/→ page through them) */
export function shownPage(shown: Suggestions, width: number): Array<{ idx: number; item: string }> {
  const pages = pageSuggestions(shown.items, width);
  return pages.find((page) => page.some(({ idx }) => idx === shown.index)) ?? pages[0] ?? [];
}

function earlierLabel(count: number): string {
  return `‹ ${count}  `;
}

function laterLabel(count: number): string {
  return `${count} more ›`;
}

/**
 * One page of suggestions, after `prefix` spaces. The marked one (what Tab takes) is underlined in the accent color,
 * and shown as a badge once it was chosen with ←/→ (Enter takes it too). Dim counts on each side say how many come
 * before and after the page (←/→ reach them).
 */
export function SuggestionRow(props: { chosen?: boolean; items: Array<{ idx: number; item: string }>; prefix: number; selected: number; total: number }) {
  const { chosen, items, prefix, selected, total } = props;
  const before = items[0]?.idx ?? 0;
  const after = total - before - items.length;
  return (
    <Text wrap="truncate-end">
      {' '.repeat(prefix)}
      {before > 0 && <Text {...MUTED}>{earlierLabel(before)}</Text>}
      {items.map(({ idx, item }, i) => (
        <Text key={item}>
          {idx === selected
            ? (chosen ? <Text {...BADGE}>{item}</Text> : <Text color={ACCENT} underline>{item}</Text>)
            : <Text>{item}</Text>}
          {i < items.length - 1 || after > 0 ? '  ' : ''}
        </Text>
      ))}
      {after > 0 && <Text {...MUTED}>{laterLabel(after)}</Text>}
    </Text>
  );
}

/**
 * The keys under the suggestions: Tab completes with the marked one, ←/→ choose another, and once one was chosen with
 * the arrows Enter picks it.
 */
export function SuggestionKeys(props: { chosen: boolean; prefix: number }) {
  return (
    <Text>
      {' '.repeat(props.prefix)}
      <Text>Tab</Text><Text {...MUTED}> complete · </Text><Text>←→</Text><Text {...MUTED}> choose</Text>
      {props.chosen && <><Text {...MUTED}> · </Text><Text>Enter</Text><Text {...MUTED}> pick</Text></>}
    </Text>
  );
}

/** In place of the suggestions while they are looked up */
export function SuggestionsLoading(props: { prefix: number }) {
  return (
    <Text>
      {' '.repeat(props.prefix)}
      <Spinner />
      <Text {...MUTED}>Looking up suggestions…</Text>
    </Text>
  );
}
