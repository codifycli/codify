import { Box, Text } from 'ink';
import React from 'react';

import { type DestroyItemsRequest, type DestroyItemsSelection, destroyResourceLabel } from '../../../orchestrators/destroy-items.js';
import { MultiSelect } from '../multi-select/MultiSelect.js';
import { MUTED } from '../../theme.js';

const RESOURCE_ITSELF = '__resource__';
/** Title, help text, blank line, the reporter's top margin and a spare row (the list counts its own lines and hints) */
const CHROME_LINES = 5;

/** Which items of a resource to remove before a destroy (ex: homebrew formulae), or the resource itself */
export function DestroyItemsPrompt(props: {
  onSubmit: (selection: DestroyItemsSelection) => void;
  request: DestroyItemsRequest;
}) {
  const { request, onSubmit } = props;

  // The parameter only tells items apart when there are several (formulae and casks)
  const showParameter = new Set(request.items.map((i) => i.parameter)).size > 1;
  const items = request.items.map((item, idx) => ({
    description: item.description ?? (showParameter ? item.parameter : undefined),
    label: item.label,
    value: String(idx),
  }));
  const resourceItself = { label: destroyResourceLabel(request), value: RESOURCE_ITSELF };
  const allItems = request.canDestroyResource ? [resourceItself, ...items] : items;

  return (
    <Box flexDirection="column">
      <Text bold>{request.resourceId}: what do you want to remove?</Text>
      <Text>
        {request.items.some((i) => i.declared)
          ? 'The items in your config are selected. Selecting nothing keeps everything.'
          : 'Selecting nothing keeps everything.'}
      </Text>
      {(request.notes ?? []).map((note) => <Text key={note} {...MUTED}>{note}</Text>)}
      <Text> </Text>
      <MultiSelect
        defaultSelected={items.filter((_, idx) => request.items[idx].declared)}
        items={allItems}
        reservedRows={CHROME_LINES + (request.notes?.length ?? 0)}
        onSubmit={(result) => {
          const values = new Set(result.map((r) => r.value));
          onSubmit({
            destroyResource: values.has(RESOURCE_ITSELF),
            items: request.items.filter((_, idx) => values.has(String(idx))),
          });
        }}
      />
    </Box>
  );
}
