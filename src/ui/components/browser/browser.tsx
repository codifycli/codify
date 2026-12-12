import { Box, Text, useInput, useWindowSize } from 'ink';
import React, { useEffect, useRef, useState } from 'react';

import type { DocumentSummary, TemplateSummary } from '../../../api/dashboard/types.js';

import { type BrowseItem, Browser, type BrowseRequest, type BrowseTab, type BrowseView, itemKey, itemName, resourceColumn, targetName } from '../../../browse/browser.js';
import { ConfigType } from '../../../entities/config.js';
import { categoryLabel, type ResourceBrowserResults, type ResourceSummary } from '../../../browse/resource-catalog.js';
import type { SetupBrowserResults } from '../../../browse/setup-catalog.js';
import { formatAge } from '../../../utils/relative-time.js';
import { displayName, type TemplateBrowserResults } from '../../../templates/template-browser.js';
import { ACCENT, BOX_BORDER, Badge, HEADING, KeyHints, MUTED, WARNING } from '../../theme.js';
import { wrapWords } from '../parameter-list/parameter-list.js';
import { POINTER } from '../widgets/SelectInput.js';
import { Checkbox } from '../multi-select/Checkbox.js';

// Wait for the user to stop typing before searching
export const SEARCH_DEBOUNCE_MS = 200;
const MAX_RESOURCE_TYPES = 8;
const CORE_BLOCKS = new Set<string>([ConfigType.PROJECT, ConfigType.TEMPLATE, ConfigType.VARIABLE, ConfigType.NOTICE]);

const TAB_LABELS: Record<BrowseTab, string> = { all: 'All', resource: 'Resources', setup: 'Your setups', template: 'Templates' };
// The title when only one kind is shown (no tabs). Only setups: codify apply without a codify file.
const SINGLE_KIND_TITLES: Record<BrowseTab, string> = {
  all: 'Codify', resource: 'Codify resources', setup: 'Apply one of your setups', template: 'Codify templates',
};
const DEFAULT_TAG = 'default';

type Row =
  | { index: number; item: BrowseItem; kind: 'item' }
  | { kind: 'header'; label: string };

type Loaded<T> = { error: null | string; results: null | T };

/** Starts select mode, and applies the picks in it */
export const SELECT_KEY = 't';

/**
 * Browse and search the user's setups (dashboard documents), templates and resources, and pick one: `codify browse`,
 * `codify install` (no arguments, or a name that isn't found), and `codify apply` without a codify file (setups only).
 *
 * Select mode (ctrl+t) picks several templates and resources: enter ticks or unticks the highlighted one (space still
 * types), ctrl+t applies the picks in the order they were made, esc leaves the mode (the picks are kept). Picks stay
 * through searches and tabs. Setups are left out: a run takes a single setup. With several kinds, tab switches between
 * All and each kind. Typing searches, up/down move, enter picks the highlighted item, esc clears the search, ctrl+c
 * cancels (esc is too easy to press by accident to close). Keeps the live area within the terminal's height.
 */
export function BrowserPrompt(props: {
  onCancel: () => void;
  onSelect: (items: BrowseItem[]) => void;
  request: BrowseRequest;
}) {
  const { onCancel, onSelect, request } = props;
  const { columns, rows: height } = useWindowSize();
  const [selecting, setSelecting] = useState(false);
  const [picks, setPicks] = useState<BrowseItem[]>([]);
  const allTabs: BrowseTab[] = request.kinds.length > 1 ? ['all', ...request.kinds] : [...request.kinds];
  const selectableTabs = allTabs.filter((t) => t !== 'setup');
  const tabs = selecting ? selectableTabs : allTabs;
  const [tab, setTab] = useState<BrowseTab>(allTabs[0]);
  const [query, setQuery] = useState(request.query ?? '');
  const [templates, setTemplates] = useState<Loaded<TemplateBrowserResults>>({ error: null, results: null });
  const [resources, setResources] = useState<Loaded<ResourceBrowserResults>>({ error: null, results: null });
  const [setups, setSetups] = useState<Loaded<SetupBrowserResults>>({ error: null, results: null });
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState(0);
  const firstSearch = useRef(true);

  useEffect(() => {
    const controller = new AbortController();
    const searches: Array<Promise<void>> = [];
    const run = <T, >(search: ((q: string, signal: AbortSignal) => Promise<T>) | undefined, set: (value: Loaded<T>) => void) => {
      if (!search) return;
      searches.push(search(query, controller.signal)
        .then((results) => {
          if (!controller.signal.aborted) set({ error: null, results });
        })
        .catch((error: unknown) => {
          if (!controller.signal.aborted) set({ error: error instanceof Error ? error.message : String(error), results: null });
        }));
    };

    setLoading(true);
    const timer = setTimeout(() => {
      run(request.searchSetups, setSetups);
      run(request.searchTemplates, setTemplates);
      run(request.searchResources, setResources);
      Promise.all(searches).finally(() => {
        if (controller.signal.aborted) {
        	return;
        }

        setSelected(0);
        setLoading(false);
      });
    }, firstSearch.current ? 0 : SEARCH_DEBOUNCE_MS);
    firstSearch.current = false;

    // A newer query replaces this one (its results would be stale)
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query]);

  const fullView = Browser.view(tab, query, templates.results, resources.results, setups.results, { loginHint: request.loginHint });
  const view = selecting ? withoutSetups(fullView) : fullView;
  const pickedKeys = new Set(picks.map(itemKey));
  const showPicks = picks.length > 0;
  const flat = view.sections.flatMap((s) => s.items);
  const rows = buildRows(view.sections);
  const errors = [
    (tab === 'all' || tab === 'setup') && setups.error ? `Couldn't load your setups: ${setups.error}` : null,
    (tab === 'all' || tab === 'template') && templates.error ? `Couldn't load the templates: ${templates.error}` : null,
    (tab === 'all' || tab === 'resource') && resources.error ? `Couldn't load the resources: ${resources.error}` : null,
  ].filter((e): e is string => e !== null);
  const isLoaded = (tab === 'resource' || tab === 'setup' || !request.searchTemplates || templates.results || templates.error)
    && (tab === 'template' || tab === 'setup' || !request.searchResources || resources.results || resources.error)
    && (tab === 'template' || tab === 'resource' || !request.searchSetups || setups.results || setups.error);

  // Short terminals drop the details before the list gets too short to use
  const roomWithDetails = height - fixedLines(request.message, columns, Boolean(view.notice), true, showPicks);
  const showDetails = roomWithDetails >= 4;
  const room = showDetails ? roomWithDetails : height - fixedLines(request.message, columns, Boolean(view.notice), false, showPicks);
  const visibleRows = Math.max(3, Math.min(14, room));
  const pageSize = Math.max(1, visibleRows - 2);

  useInput((input, key) => {
    if (key.ctrl && input === 'c') {
      onCancel();
      return;
    }

    // Steps back: leaves select mode, else clears the search
    if (key.escape) {
      if (selecting) {
        setSelecting(false);
      } else if (query) {
        setQuery('');
      }

      return;
    }

    if (key.ctrl && input === SELECT_KEY && selectableTabs.length > 0) {
      if (!selecting) {
        setSelecting(true);
        if (tab === 'setup') setTab(selectableTabs[0]);
        setSelected(0);
      } else if (picks.length > 0) {
        onSelect(picks);
      } else {
        setSelecting(false);
      }

      return;
    }

    if (key.tab) {
      if (tabs.length > 1) {
        const next = tabs.indexOf(tab) + (key.shift ? -1 : 1);
        setTab(tabs[(next + tabs.length) % tabs.length]);
        setSelected(0);
      }

      return;
    }

    if (key.return) {
      const item = flat[selected];
      if (item && selecting) {
        const key = itemKey(item);
        setPicks((current) => (current.some((p) => itemKey(p) === key)
          ? current.filter((p) => itemKey(p) !== key)
          : [...current, item]));
      } else if (item) {
        onSelect([item]);
      }

      return;
    }

    if (key.upArrow || key.downArrow || key.pageUp || key.pageDown) {
      const step = key.pageUp || key.pageDown ? pageSize : 1;
      const direction = key.upArrow || key.pageUp ? -1 : 1;
      setSelected((current) => Math.max(0, Math.min(flat.length - 1, current + (direction * step))));
      return;
    }

    if (key.backspace || key.delete) {
      setQuery((current) => current.slice(0, -1));
      return;
    }

    // Clear the search
    if (key.ctrl && input === 'u') {
      setQuery('');
      return;
    }

    // eslint-disable-next-line no-control-regex -- typed text only
    const text = input.replaceAll(/[\u0000-\u001F\u007F]/g, '');
    if (text && !key.ctrl && !key.meta) {
      setQuery((current) => current + text);
    }
  });

  const selectedRow = rows.findIndex((row) => row.kind === 'item' && row.index === selected);
  const start = Math.max(0, Math.min(rows.length - visibleRows, selectedRow - Math.floor(visibleRows / 2)));
  const shown = rows.slice(start, start + visibleRows);
  const current = flat[selected];
  const nameWidth = Math.min(30, Math.max(12, ...flat.map((item) => rowNameLength(item) + 2)));
  const isByCategory = tab === 'resource' && !resources.results?.searched;
  const columnsShown = { byCategory: isByCategory, source: columns >= 90 };
  const placeholder = tab === 'all'
    ? (request.searchSetups ? 'setups, templates and resources' : 'templates and resources')
    : (tabs.length > 1 ? TAB_LABELS[tab].toLowerCase() : 'type to search');

  return (
    <Box flexDirection="column">
      {request.message && <Box marginBottom={1}><Text color={WARNING}>{request.message}</Text></Box>}
      <Text>
        {tabs.length > 1
          ? tabs.map((t, i) => (
            <Text key={t}>
              {i > 0 && '  '}
              {t === tab ? <Badge>{TAB_LABELS[t]}</Badge> : <Text>{TAB_LABELS[t]}</Text>}
            </Text>
          ))
          : <Text bold>{SINGLE_KIND_TITLES[tab]}</Text>}
        {request.osLabel && <Text {...MUTED}>  for {request.osLabel}</Text>}
        {selecting && <Text bold color={ACCENT}>  Selecting</Text>}
      </Text>
      <Box marginTop={1}>
        <Text bold>Search: </Text>
        {query ? <Text>{query}</Text> : <Text {...MUTED}>{placeholder}</Text>}
        <Text inverse> </Text>
        {loading && <Text {...MUTED}>  searching…</Text>}
      </Box>
      {showPicks && (
        <Box marginTop={1}>
          <Text wrap="truncate-end"><Text bold>Selected ({picks.length}):</Text> {picks.map(targetName).join(', ')}</Text>
        </Box>
      )}

      <Box flexDirection="column" marginTop={1}>
        {errors.map((error) => <Text color="red" key={error}>{error}</Text>)}
        {isLoaded && errors.length === 0 && flat.length === 0 && (
          <Text {...MUTED}>{tab === 'setup' ? 'No setups yet. The ones you save on the Codify dashboard show here.' : 'Nothing to show yet.'}</Text>
        )}
        {view.notice && flat.length > 0 && <Box marginBottom={1}><Text {...MUTED}>{view.notice}</Text></Box>}
        {start > 0 && <Text {...MUTED}>  ↑ more</Text>}
        {shown.map((row, i) => row.kind === 'header'
          ? <Box key={`h-${row.label}`} marginTop={i === 0 ? 0 : 1}><Text bold color={HEADING}>{row.label}</Text></Box>
          : <ItemRow
              checked={selecting ? pickedKeys.has(itemKey(row.item)) : undefined}
              columns={columnsShown}
              item={row.item}
              key={`${row.item.kind}-${itemName(row.item)}-${row.index}`}
              nameWidth={nameWidth}
              selected={row.index === selected}
            />)}
        {start + visibleRows < rows.length && <Text {...MUTED}>  ↓ more</Text>}
        {view.footer && flat.length > 0 && start + visibleRows >= rows.length && <Text {...MUTED}>  {view.footer}</Text>}
      </Box>

      {showDetails && current?.kind === 'setup' && <SetupDetails setup={current.setup} />}
      {showDetails && current?.kind === 'template' && <TemplateDetails showKind={tab === 'all'} template={current.template} />}
      {showDetails && current?.kind === 'resource' && <ResourceDetails resource={current.resource} showKind={tab === 'all'} />}

      <Box marginTop={1}>
        <KeyHints hints={hints({ current, picked: current ? pickedKeys.has(itemKey(current)) : false, picks: picks.length, query, selecting, tab, tabs })} />
      </Box>
    </Box>
  );
}

/**
 * The lines around the list: message, tabs, search, notice, more indicators, details and key hints. The frame must stay
 * shorter than the terminal: when it fills the screen, its first line scrolls into the history before Ink can erase it,
 * and every redraw (each key, each search) leaves a copy of it there.
 */
export function fixedLines(message: string | undefined, columns: number, hasNotice: boolean, hasDetails: boolean, hasPicks = false): number {
  const messageLines = message ? wrapWords(message, columns).length + 1 : 0;
  const header = 1 + 2 + 1; // tabs or title, search (and its margin), the list's margin
  const notice = hasNotice ? 2 : 0;
  const moreIndicators = 2; // ↑ more, and ↓ more or the footer
  const details = hasDetails ? 1 + 2 + 4 : 0; // margin, border, name, description, installs or asks for, runs scripts
  const hints = 2;
  const spare = 1;
  const picks = hasPicks ? 2 : 0; // the selected line and its margin
  return messageLines + header + notice + moreIndicators + details + hints + spare + picks;
}

function hints(state: {
  current: BrowseItem | undefined; picked: boolean; picks: number; query: string; selecting: boolean; tab: BrowseTab; tabs: BrowseTab[];
}): Array<[string, string]> {
  const { current, picked, picks, query, selecting, tab, tabs } = state;
  const tabHint: Array<[string, string]> = tabs.length > 1 ? [['tab', nextTabHint(tabs, tab)]] : [];
  if (selecting) {
    return [
      ['↑↓', 'move'],
      ...tabHint,
      ['enter', picked ? 'unselect' : 'select'],
      ...(picks > 0 ? [['ctrl+t', `apply ${picks}`] as [string, string]] : []),
      ['esc', 'stop selecting'],
      ['ctrl+c', 'cancel'],
    ];
  }

  return [
    ['↑↓', 'move'],
    ...tabHint,
    ['enter', current?.kind === 'setup' ? 'apply' : 'choose'],
    ['ctrl+t', picks > 0 ? `back to the ${picks} selected` : 'select several'],
    ...(query ? [['esc', 'clear'] as [string, string]] : []),
    ['ctrl+c', 'cancel'],
  ];
}

/** Select mode lists templates and resources only */
function withoutSetups(view: BrowseView): BrowseView {
  return {
    ...view,
    sections: view.sections
      .map((section) => ({ ...section, items: section.items.filter((item) => item.kind !== 'setup') }))
      .filter((section) => section.items.length > 0),
  };
}

function nextTabHint(tabs: BrowseTab[], tab: BrowseTab): string {
  return TAB_LABELS[tabs[(tabs.indexOf(tab) + 1) % tabs.length]].toLowerCase();
}

/** The name column of a row: the setup's name and its default tag */
function rowNameLength(item: BrowseItem): number {
  return itemName(item).length + (item.kind === 'setup' && item.setup.isDefault ? DEFAULT_TAG.length + 1 : 0);
}

function ItemRow(props: {
  // Select mode: whether the item is picked (undefined outside select mode)
  checked?: boolean;
  columns: { byCategory: boolean; source: boolean };
  item: BrowseItem;
  nameWidth: number;
  selected: boolean;
}) {
  const { checked, columns, item, nameWidth, selected } = props;
  return (
    <Box>
      <Box flexShrink={0} width={2}><Text bold color={ACCENT}>{selected ? POINTER : ' '}</Text></Box>
      {checked !== undefined && <Checkbox isSelected={checked} />}
      <Box flexShrink={0} width={nameWidth}>
        <Text wrap="truncate">
          <Text bold={selected} color={selected ? ACCENT : undefined}>{itemName(item)}</Text>
          {item.kind === 'setup' && item.setup.isDefault && <Text color={ACCENT}> {DEFAULT_TAG}</Text>}
        </Text>
      </Box>
      {item.kind === 'template' && <TemplateColumns showSource={columns.source} template={item.template} />}
      {item.kind === 'resource' && <Box flexShrink={1}><Text {...MUTED} wrap="truncate">{resourceColumn(item.resource, columns.byCategory)}</Text></Box>}
      {item.kind === 'setup' && <Box flexShrink={1}><Text {...MUTED} wrap="truncate">{setupColumn(item.setup)}</Text></Box>}
    </Box>
  );
}

/** "12 resources · edited 2 days ago", and who shared it */
export function setupColumn(setup: DocumentSummary): string {
  const count = setup.resources.length;
  const edited = formatAge(setup.updatedAt);
  return [
    `${count} ${count === 1 ? 'resource' : 'resources'}`,
    edited && `edited ${edited}`,
    !setup.owned && setup.ownerName && `from ${setup.ownerName}`,
  ].filter(Boolean).join(' · ');
}

function TemplateColumns({ showSource, template }: { showSource: boolean; template: TemplateSummary }) {
  // The number of applies only orders Popular: on every row it made the list too busy
  const stats = template.ratingCount > 0 && template.ratingAvg !== null ? `★ ${template.ratingAvg.toFixed(1)}` : '';

  return (
    <>
      {showSource && <Box flexShrink={0} width={34}><Text {...MUTED} wrap="truncate">{template.fullName}</Text></Box>}
      <Text {...MUTED}>{stats}</Text>
      {template.scriptCount > 0 && <Text color={WARNING}>{stats ? ' · ' : ''}runs scripts</Text>}
    </>
  );
}

function Details({ children }: { children: React.ReactNode }) {
  return (
    <Box alignSelf="flex-start" borderColor={BOX_BORDER} borderStyle="round" flexDirection="column" marginTop={1} paddingX={1}>
      {children}
    </Box>
  );
}

function TemplateDetails({ showKind, template }: { showKind: boolean; template: TemplateSummary }) {
  // Core blocks (variable, notice, ...) are part of the template, not something it installs
  const types = template.resourceTypes.filter((type) => !CORE_BLOCKS.has(type));
  const installs = types.length > MAX_RESOURCE_TYPES
    ? `${types.slice(0, MAX_RESOURCE_TYPES).join(', ')} +${types.length - MAX_RESOURCE_TYPES} more`
    : types.join(', ');

  return (
    <Details>
      <Text>
        <Text bold>{displayName(template)}</Text>
        <Text {...MUTED}>  {showKind ? 'template · ' : ''}{template.fullName}{template.version ? `@${template.version}` : ''}</Text>
      </Text>
      {template.description && <Text wrap="truncate-end">{template.description}</Text>}
      {installs && <Text wrap="truncate-end">Installs <Text {...MUTED}>{installs}</Text></Text>}
      {template.scriptCount > 0 && (
        <Text color={WARNING} wrap="truncate-end">
          Runs {template.scriptCount === 1 ? 'a script' : `${template.scriptCount} scripts`}: you'll be asked to approve {template.scriptCount === 1 ? 'it' : 'them'} first.
        </Text>
      )}
    </Details>
  );
}

function SetupDetails({ setup }: { setup: DocumentSummary }) {
  const edited = formatAge(setup.updatedAt);
  const whose = setup.isDefault ? 'your default setup' : (setup.owned ? 'your setup' : `shared by ${setup.ownerName ?? 'someone else'}`);
  return (
    <Details>
      <Text>
        <Text bold>{setup.name}</Text>
        <Text {...MUTED}>  {whose}{edited ? ` · edited ${edited}` : ''}</Text>
      </Text>
      {setup.resources.length > 0 && <Text wrap="truncate-end">Installs <Text {...MUTED}>{installsList(setup.resources)}</Text></Text>}
    </Details>
  );
}

function installsList(types: string[]): string {
  return types.length > MAX_RESOURCE_TYPES
    ? `${types.slice(0, MAX_RESOURCE_TYPES).join(', ')} +${types.length - MAX_RESOURCE_TYPES} more`
    : types.join(', ');
}

function ResourceDetails({ resource, showKind }: { resource: ResourceSummary; showKind: boolean }) {
  return (
    <Details>
      <Text>
        <Text bold>{resource.type}</Text>
        <Text {...MUTED}>  {showKind ? 'resource · ' : ''}{categoryLabel(resource.category)}</Text>
      </Text>
      {resource.description && <Text wrap="truncate-end">{resource.description}</Text>}
      {resource.asksFor.length > 0 && <Text wrap="truncate-end">Asks for <Text {...MUTED}>{resource.asksFor.join(', ')}</Text></Text>}
    </Details>
  );
}

function buildRows(sections: Array<{ items: BrowseItem[]; label: string }>): Row[] {
  const rows: Row[] = [];
  let index = 0;
  for (const section of sections) {
    rows.push({ kind: 'header', label: section.label });
    for (const item of section.items) rows.push({ index: index++, item, kind: 'item' });
  }

  return rows;
}
