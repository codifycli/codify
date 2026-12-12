import { Text } from 'ink';
import React, { useRef } from 'react';

import { MUTED } from '../../theme.js';

/**
 * The part of a list to show when it doesn't fit: `size` items that keep `selected` in view. The window only moves when
 * the selection leaves it (like a scrolling list, not a carousel), so it is kept between renders.
 */
export function useScrollWindow(total: number, selected: number, size: number): { end: number; start: number } {
  const start = useRef(0);
  start.current = scrollStart(start.current, selected, size, total);
  return { end: Math.min(total, start.current + size), start: start.current };
}

/** Where a window of `size` items starts so that it keeps `selected` in view, moving as little as possible from `previous` */
export function scrollStart(previous: number, selected: number, size: number, total: number): number {
  if (total <= size) return 0;
  let start = previous;
  if (selected < start) start = selected;
  if (selected >= start + size) start = selected - size + 1;
  return Math.min(Math.max(0, start), total - size);
}

/**
 * How many items a list shows at once: all of them when they fit in `limit` and the rows the terminal leaves (`room`),
 * else as many as fit with a "↑ N more" and a "↓ N more" line.
 */
export function listSize(total: number, limit: number | undefined, room: number): { scrolls: boolean; size: number } {
  const max = Math.min(limit ?? Number.POSITIVE_INFINITY, room);
  if (total <= max) return { scrolls: false, size: total };
  return { scrolls: true, size: Math.max(1, Math.min(limit ?? Number.POSITIVE_INFINITY, room - 2)) };
}

/** "↑ N more" / "↓ N more" above or below a list that scrolls; nothing when there is nothing on that side */
export function MoreLine(props: { count: number; direction: 'down' | 'up'; indent?: number }) {
  if (props.count <= 0) return null;
  return <Text {...MUTED}>{' '.repeat(props.indent ?? 2)}{props.direction === 'up' ? '↑' : '↓'} {props.count} more</Text>;
}
