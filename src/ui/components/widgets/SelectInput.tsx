import { Box, Text, useInput } from 'ink';
import { isDeepStrictEqual } from 'node:util';
import React, { useEffect, useRef, useState } from 'react';

import { useTerminalSize } from '../../hooks/use-terminal-size.js';
import { ACCENT } from '../../theme.js';
import { listSize, MoreLine, useScrollWindow } from './scroll-window.js';

// Port of ink-select-input (MIT, Vadim Demedes): a list of items, up/down (or k/j) to move, enter or 1-9 to select.
// A list longer than `limit`, or than the terminal, scrolls with "↑ N more" and "↓ N more" lines.

export interface SelectItem<V> {
  key?: string;
  label: string;
  value: V;
}

interface Props<V> {
  initialIndex?: number;
  isFocused?: boolean;
  items: Array<SelectItem<V>>;
  /** Number of items shown at a time, at most. */
  limit?: number;
  /** Rows of the terminal the list leaves to the rest of the screen (the question above it, hints). Default 4. */
  reservedRows?: number;
  onHighlight?: (item: SelectItem<V>) => void;
  onSelect?: (item: SelectItem<V>) => void;
}

// Same as figures.pointer: the fallback is for terminals without unicode (the Linux console)
export const POINTER = process.platform !== 'win32' && process.env.TERM !== 'linux' ? '❯' : '>';

export default function SelectInput<V>({
  initialIndex = 0,
  isFocused = true,
  items,
  limit,
  onHighlight,
  onSelect,
  reservedRows = 4,
}: Props<V>) {
  const { rows } = useTerminalSize();
  const [selectedIndex, setSelectedIndex] = useState(Math.min(Math.max(0, initialIndex), Math.max(0, items.length - 1)));

  // Start over when the items change
  const previousItems = useRef(items);
  useEffect(() => {
    if (!isDeepStrictEqual(previousItems.current.map((item) => item.value), items.map((item) => item.value))) {
      setSelectedIndex(0);
    }

    previousItems.current = items;
  }, [items]);

  const { scrolls, size } = listSize(items.length, limit, rows - reservedRows);
  const { end, start } = useScrollWindow(items.length, selectedIndex, size);

  const move = (index: number) => {
    setSelectedIndex(index);
    onHighlight?.(items[index]);
  };

  useInput((input, key) => {
    if (items.length === 0) return;
    // Wraps around at both ends
    if (input === 'k' || key.upArrow) move(selectedIndex === 0 ? items.length - 1 : selectedIndex - 1);
    if (input === 'j' || key.downArrow) move(selectedIndex === items.length - 1 ? 0 : selectedIndex + 1);

    // Select directly with the number keys (of the items shown)
    if (/^[1-9]$/.test(input)) {
      const index = start + Number.parseInt(input, 10) - 1;
      if (index < end) onSelect?.(items[index]);
    }

    if (key.return && items[selectedIndex]) {
      onSelect?.(items[selectedIndex]);
    }
  }, { isActive: isFocused });

  return (
    <Box flexDirection='column'>
      {scrolls && <MoreLine count={start} direction="up" />}
      {items.slice(start, end).map((item, idx) => {
        const isSelected = start + idx === selectedIndex;
        return (
          <Box key={item.key ?? String(item.value)}>
            <Box marginRight={1}>{isSelected ? <Text color={ACCENT}>{POINTER}</Text> : <Text> </Text>}</Box>
            <Text color={isSelected ? ACCENT : undefined}>{item.label}</Text>
          </Box>
        );
      })}
      {scrolls && <MoreLine count={items.length - end} direction="down" />}
    </Box>
  );
}
