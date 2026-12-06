import { Box, Text, useInput, useWindowSize } from 'ink';
import React, { useEffect, useRef, useState } from 'react';

import type { TemplateSummary } from '../../../api/dashboard/types.js';

import { displayName, type TemplateBrowserRequest, type TemplateBrowserResults } from '../../../templates/template-browser.js';
import { ACCENT, Badge, KeyHints } from '../../theme.js';
import { POINTER } from '../widgets/SelectInput.js';

// Wait for the user to stop typing before searching
export const SEARCH_DEBOUNCE_MS = 200;
const MAX_RESOURCE_TYPES = 8;

type Row =
  | { index: number; kind: 'template'; template: TemplateSummary }
  | { kind: 'header'; label: string };

/**
 * Browse and search the marketplace's templates: Popular first, then every template. Typing searches (by relevance),
 * up/down move, enter picks the highlighted template, esc cancels. Keeps the live area within the terminal's height.
 */
export function TemplateBrowserPrompt(props: {
  onCancel: () => void;
  onSelect: (template: TemplateSummary) => void;
  request: TemplateBrowserRequest;
}) {
  const { onCancel, onSelect, request } = props;
  const { columns, rows: height } = useWindowSize();
  const [query, setQuery] = useState(request.query ?? '');
  const [results, setResults] = useState<null | TemplateBrowserResults>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<null | string>(null);
  const [selected, setSelected] = useState(0);
  const firstSearch = useRef(true);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    const timer = setTimeout(() => {
      request.search(query, controller.signal)
        .then((next) => {
          if (controller.signal.aborted) return;
          setResults(next);
          setError(null);
          setSelected(0);
        })
        .catch((error_: unknown) => {
          if (controller.signal.aborted) return;
          setError(error_ instanceof Error ? error_.message : String(error_));
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    }, firstSearch.current ? 0 : SEARCH_DEBOUNCE_MS);
    firstSearch.current = false;

    // A newer query replaces this one (its results would be stale)
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query]);

  const flat = results ? [...results.popular, ...results.templates] : [];
  const rows = buildRows(results);
  // Room for the header, search, detail pane and footer
  const visibleRows = Math.max(4, Math.min(12, height - 16));
  const pageSize = Math.max(1, visibleRows - 2);

  useInput((input, key) => {
    if (key.escape) {
      onCancel();
      return;
    }

    if (key.return) {
      const template = flat[selected];
      if (template) onSelect(template);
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
    if (text && !key.ctrl && !key.meta && !key.tab) {
      setQuery((current) => current + text);
    }
  });

  const selectedRow = rows.findIndex((row) => row.kind === 'template' && row.index === selected);
  const start = Math.max(0, Math.min(rows.length - visibleRows, selectedRow - Math.floor(visibleRows / 2)));
  const shown = rows.slice(start, start + visibleRows);
  const current = flat[selected];
  const nameWidth = Math.min(30, Math.max(12, ...flat.map((t) => displayName(t).length + 2)));
  const isShowSource = columns >= 90;

  return (
    <Box flexDirection="column">
      {request.message && <Box marginBottom={1}><Text color="yellow">{request.message}</Text></Box>}
      <Text>
        <Badge>Templates</Badge>
        {request.osLabel && <Text dimColor>  for {request.osLabel}</Text>}
      </Text>
      <Box marginTop={1}>
        <Text color={ACCENT}>{POINTER} </Text>
        {query ? <Text>{query}</Text> : <Text dimColor>type to search</Text>}
        <Text inverse> </Text>
        {loading && <Text dimColor>  searching…</Text>}
      </Box>

      <Box flexDirection="column" marginTop={1}>
        {error && <Text color="red">Couldn't load the templates: {error}</Text>}
        {!error && results && flat.length === 0 && <Text dimColor>No templates are available yet.</Text>}
        {!error && results && !results.searched && query.trim() && flat.length > 0 && (
          <Box marginBottom={1}><Text dimColor>No templates match "{query.trim()}". Showing every template.</Text></Box>
        )}
        {!error && start > 0 && <Text dimColor>  ↑ more</Text>}
        {!error && shown.map((row, i) => row.kind === 'header'
          ? <Box key={`h-${row.label}`} marginTop={i === 0 ? 0 : 1}><Text bold dimColor>{row.label.toUpperCase()}</Text></Box>
          : <TemplateRow
              key={`${row.kind}-${row.index}`}
              nameWidth={nameWidth}
              selected={row.index === selected}
              hasSourceColumn={isShowSource}
              template={row.template}
            />)}
        {!error && start + visibleRows < rows.length && <Text dimColor>  ↓ more</Text>}
      </Box>

      {!error && current && <TemplateDetails template={current} />}

      <Box marginTop={1}>
        <KeyHints hints={[['↑↓', 'move'], ['enter', 'choose'], ['esc', 'cancel']]} />
      </Box>
    </Box>
  );
}

function TemplateRow(props: { nameWidth: number; selected: boolean; hasSourceColumn: boolean; template: TemplateSummary }) {
  const { nameWidth, selected, hasSourceColumn, template } = props;
  const stats = [
    template.applyCount > 0 ? `${template.applyCount} ${template.applyCount === 1 ? 'apply' : 'applies'}` : null,
    template.ratingCount > 0 && template.ratingAvg !== null ? `★ ${template.ratingAvg.toFixed(1)}` : null,
  ].filter(Boolean).join(' · ');

  return (
    <Box>
      <Box width={2}><Text color={ACCENT}>{selected ? POINTER : ' '}</Text></Box>
      <Box width={nameWidth}>
        <Text bold={selected} color={selected ? ACCENT : undefined} wrap="truncate">{displayName(template)}</Text>
      </Box>
      {hasSourceColumn && <Box width={34}><Text dimColor wrap="truncate">{template.fullName}</Text></Box>}
      <Text dimColor>{stats}</Text>
      {template.scriptCount > 0 && <Text color="yellow">{stats ? ' · ' : ''}runs scripts</Text>}
    </Box>
  );
}

function TemplateDetails({ template }: { template: TemplateSummary }) {
  const types = template.resourceTypes;
  const installs = types.length > MAX_RESOURCE_TYPES
    ? `${types.slice(0, MAX_RESOURCE_TYPES).join(', ')} +${types.length - MAX_RESOURCE_TYPES} more`
    : types.join(', ');

  return (
    <Box borderBottom={false} borderColor="gray" borderRight={false} borderStyle="single" borderTop={false} flexDirection="column" marginTop={1} paddingLeft={1}>
      <Text>
        <Text bold>{displayName(template)}</Text>
        <Text dimColor>  {template.fullName}{template.version ? `@${template.version}` : ''}</Text>
      </Text>
      {template.description && <Text wrap="truncate-end">{template.description}</Text>}
      {installs && <Text wrap="truncate-end"><Text dimColor>Installs</Text> {installs}</Text>}
      {template.scriptCount > 0 && (
        <Text color="yellow" wrap="truncate-end">
          Runs {template.scriptCount === 1 ? 'a script' : `${template.scriptCount} scripts`}: you'll be asked to approve {template.scriptCount === 1 ? 'it' : 'them'} first.
        </Text>
      )}
    </Box>
  );
}

function buildRows(results: null | TemplateBrowserResults): Row[] {
  if (!results) return [];

  const rows: Row[] = [];
  let index = 0;
  if (results.popular.length > 0) {
    rows.push({ kind: 'header', label: 'Popular' });
    for (const template of results.popular) rows.push({ index: index++, kind: 'template', template });
  }

  if (results.templates.length > 0) {
    const label = results.searched
      ? `Results (${results.total})`
      : (results.popular.length > 0 ? 'All templates' : 'Templates');
    rows.push({ kind: 'header', label });
    for (const template of results.templates) rows.push({ index: index++, kind: 'template', template });
  }

  return rows;
}
