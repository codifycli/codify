import { Text } from 'ink';
import React, { useEffect, useRef, useState } from 'react';

import { formatListItem, lastListItem, splitListInput } from '../../../utils/missing-parameters.js';
import { BADGE, MUTED } from '../../theme.js';
import Spinner from '../progress/spinner.js';

/**
 * Suggestions on one row under a text input, shared by the parameter prompts and the variable form so both complete
 * the same way. Tab completes like a shell:
 * - a single suggestion is filled in and the suggestions for the new value are looked up, so pressing Tab again goes on
 *   (into a folder's contents for paths);
 * - when every suggestion starts with what was typed and they share a longer start, the first Tab fills that in and
 *   looks up again;
 * - otherwise Tab highlights the next suggestion and Shift+Tab the previous one.
 *
 * The arrows choose too: → at the end of the value highlights the first suggestion, then →/← move the highlight (← from
 * the first one clears it and puts back what was typed). The highlighted suggestion is put in the input (in place of
 * the item being typed). Enter takes it and stays on the input: the suggestions for the new value are looked up, so a
 * folder shows its contents next. Enter without a highlight is left to the form, and typing clears the highlight.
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
  /** The input's value when the suggestions were looked up: put back when the highlight is cleared with ← */
  value: string;
  items: string[];
  /** Highlighted suggestion (its value is in the input), -1 when none is */
  index: number;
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
  /** A suggestion is highlighted (Enter takes it) */
  isPicking: boolean;
  /** Looks up the suggestions for a value (ex: the value of the input the focus moved to) */
  lookUp: (value: string, isList?: boolean) => void;
  /** Sets what is looked up as it is (ex: the empty first key of a new list item) */
  setQuery: (query: SuggestionQuery) => void;
  /**
   * Handles Tab, Shift+Tab, ←/→ and Enter while suggestions are shown. Returns false for keys it leaves to the form: Tab
   * with nothing to complete, Enter without a highlight, ←/→ that move the cursor, everything else.
   */
  handleKey: (key: SuggestionKey) => boolean;
  /** The target's value was typed or deleted: its suggestions are looked up and the highlight is cleared */
  edited: (value: string) => void;
}

/**
 * The suggestions of the focused input and the keys that choose them. `target` is undefined when the focused input
 * has no suggestions. `initial` is what is looked up first.
 */
export function useSuggestions(target: SuggestionTarget | undefined, initial: () => SuggestionQuery): SuggestionsState {
  // What suggestions are looked up for. Changed by typing and moving. Highlighting a suggestion (Tab, Shift+Tab, ←/→)
  // doesn't change it, so the row stays. It changes when Tab completes (a single suggestion, or the start all of them
  // share) and when Enter takes the highlighted one: the new value is looked up then.
  const [query, setQuery] = useState(initial);
  const [suggestions, setSuggestions] = useState<Suggestions | undefined>();
  // The input whose suggestions are being looked up: a spinner is shown in their place
  const [loadingKey, setLoadingKey] = useState<string | undefined>();

  // The latest target, read by lookups without re-running them each time it changes
  const targetRef = useRef(target);
  targetRef.current = target;

  useEffect(() => {
    setSuggestions(undefined);
    setLoadingKey(undefined);
    const lookup = targetRef.current;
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
        ? { inputKey: lookup.key, before: query.before, query: query.current, value: targetRef.current?.value ?? '', items: shown, index: -1 }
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
  const highlighted = shown && shown.index >= 0 ? shown.items[shown.index] : undefined;

  /** Highlights a suggestion and puts it in the input; -1 clears the highlight and puts back what was typed */
  const highlight = (current: Suggestions, index: number) => {
    const newValue = index === -1 ? current.value : completedValue(target!.isList, current.before, current.items[index]);
    setSuggestions({ ...current, index });
    target!.setValue(newValue);
  };

  const handleKey = (key: SuggestionKey): boolean => {
    if (!target || !shown || shown.items.length === 0) {
      return false;
    }

    const current = shown;
    if (key.tab) {
      const count = current.items.length;
      // A single suggestion is filled in and the new value looked up, so the next Tab goes on (into a folder, for paths).
      // When it is what was looked up, there is nothing more to complete.
      if (count === 1) {
        const [item] = current.items;
        const newValue = completedValue(target.isList, current.before, item);
        target.setValue(newValue);
        if (item === current.query) {
          setSuggestions({ ...current, index: 0 });
        } else {
          setQuery(suggestionQuery(newValue, target.isList));
        }

        return true;
      }

      // The first Tab fills in the start every suggestion shares, when it is longer than what was typed
      const prefix = current.index === -1 && !key.shift ? sharedStart(current.query, current.items) : undefined;
      if (prefix !== undefined) {
        const newValue = current.before + (target.isList ? formatPartialListItem(prefix) : prefix);
        target.setValue(newValue);
        setQuery(suggestionQuery(newValue, target.isList));
        return true;
      }

      highlight(current, key.shift
        ? (current.index <= 0 ? count - 1 : current.index - 1)
        : (current.index + 1) % count);
      return true;
    }

    if (key.return) {
      if (highlighted === undefined) {
        return false;
      }

      // Enter takes the highlighted suggestion (already in the input) and stays: the new value's suggestions are looked
      // up, so a folder shows its contents. When that is what was looked up, the highlight is only cleared.
      const newQuery = suggestionQuery(target.value, target.isList);
      if (newQuery.before === current.before && newQuery.current === current.query) {
        setSuggestions({ ...current, index: -1 });
      } else {
        setQuery(newQuery);
      }

      return true;
    }

    // The suggestions are on one row: while one is highlighted →/← move the highlight (← from the first one clears it),
    // and → at the end of the value highlights the first one. Elsewhere the arrows move the cursor.
    if (key.leftArrow || key.rightArrow) {
      if (highlighted !== undefined) {
        highlight(current, key.rightArrow ? Math.min(current.items.length - 1, current.index + 1) : current.index - 1);
        return true;
      }

      if (key.rightArrow && target.cursor === [...target.value].length) {
        highlight(current, 0);
        return true;
      }
    }

    return false;
  };

  const edited = (value: string) => {
    setQuery(suggestionQuery(value, target?.isList));
    // Typing clears the highlight
    if (shown && highlighted !== undefined) setSuggestions({ ...shown, index: -1 });
  };

  return {
    shown,
    isLoading: Boolean(target && loadingKey === target.key),
    isPicking: highlighted !== undefined,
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

/** The value with a suggestion in place of the item being typed (the whole value outside lists) */
function completedValue(isList: boolean | undefined, before: string, item: string): string {
  return isList ? before + formatListItem(item) : item;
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

/** The page of suggestions to show: the one with the highlighted suggestion (Tab and ←/→ page through them) */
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
 * One page of suggestions, after `prefix` spaces. The highlighted one (picked with Tab or ←/→) is shown inverted. Dim
 * counts on each side say how many come before and after the page (Tab, Shift+Tab and ←/→ reach them).
 */
export function SuggestionRow(props: { items: Array<{ idx: number; item: string }>; prefix: number; selected: number; total: number }) {
  const { items, prefix, selected, total } = props;
  const before = items[0]?.idx ?? 0;
  const after = total - before - items.length;
  return (
    <Text wrap="truncate-end">
      {' '.repeat(prefix)}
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

/**
 * The keys to pick a suggestion, under the suggestions: Tab completes (or cycles), ←/→ choose one, and Enter takes the
 * highlighted one.
 */
export function SuggestionKeys(props: { isPicking: boolean; prefix: number }) {
  return (
    <Text>
      {' '.repeat(props.prefix)}
      <Text>Tab</Text><Text {...MUTED}> complete · </Text><Text>←→</Text><Text {...MUTED}> choose</Text>
      {props.isPicking && <><Text {...MUTED}> · </Text><Text>Enter</Text><Text {...MUTED}> pick</Text></>}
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
