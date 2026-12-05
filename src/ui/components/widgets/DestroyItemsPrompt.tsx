import { Box, Text } from 'ink';
import React from 'react';

import { type DestroyItemsRequest, type DestroyItemsSelection, destroyResourceLabel } from '../../../orchestrators/destroy-items.js';
import { MultiSelect } from '../multi-select/MultiSelect.js';

const RESOURCE_ITSELF = '__resource__';

/** Which items of a resource to remove before a destroy (ex: homebrew formulae), or the resource itself */
export function DestroyItemsPrompt(props: {
  onSubmit: (selection: DestroyItemsSelection) => void;
  request: DestroyItemsRequest;
}) {
  const { request, onSubmit } = props;

  const items = request.items.map((item, idx) => ({
    label: `${item.label} (${item.parameter})`,
    value: String(idx),
  }));
  const resourceItself = { label: destroyResourceLabel(request), value: RESOURCE_ITSELF };

  return (
    <Box flexDirection="column">
      <Text bold>{request.resourceId}: what do you want to remove?</Text>
      <Text color="gray" dimColor>
        {request.items.some((i) => i.declared)
          ? 'The items in your config are selected. Nothing selected keeps everything.'
          : 'Nothing selected keeps everything.'}
      </Text>
      <Text> </Text>
      <MultiSelect
        defaultSelected={items.filter((_, idx) => request.items[idx].declared)}
        items={request.canDestroyResource ? [...items, resourceItself] : items}
        limit={10}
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
