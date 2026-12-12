import { Box, Text, useInput, useStdin } from 'ink';
import React, { useLayoutEffect, useState } from 'react';

import { useTerminalSize } from '../../hooks/use-terminal-size.js';
import { KeyHints } from '../../theme.js';
import { listSize, MoreLine, useScrollWindow } from '../widgets/scroll-window.js';
import Checkbox from './Checkbox.js';
import Indicator from './Indicator.js';
import { Item } from './Item.js';

interface Item {
	key?: string;
	value: string;
	label: string;
	/** Shown dim after the label */
	description?: string;
}

interface Props {
	items: Array<Item>;
	selected?: Array<Item>;
	defaultSelected?: Array<Item>;
	defaultHighlightedIndex?: number;
	focus?: boolean;
	initialIndex?: number;
	/** Items shown at a time, at most. The list also scrolls when it's taller than the terminal. */
	limit?: number
	/** Rows of the terminal the list leaves to the rest of the screen (title, help). Default 4. */
	reservedRows?: number
	/** The `a` key ticks every item (default true) */
	allowSelectAll?: boolean;
	onSelect?: (item: Item) => void;
	onUnselect?: (item: Item) => void;
	onSubmit?: (result: Item[]) => void;
	onHighlight?: (item: Item) => void;
}


export function MultiSelect(props: Props) {
	const [highlightedIndex, setHighlightedIndex] = useState(props.defaultHighlightedIndex ?? 0);
	const [selected, setSelected] = useState<Array<Item>>(props.selected ?? props.defaultSelected ?? []);
	const { setRawMode } = useStdin();
	const { rows } = useTerminalSize();

	// The list scrolls when it is longer than `limit` or than the terminal: the hints take a row
	const { scrolls, size } = listSize(props.items.length, props.limit, rows - (props.reservedRows ?? 4) - 1);
	const { end, start } = useScrollWindow(props.items.length, highlightedIndex, size);

	const isSelected = (value: string) => (props.selected ?? selected).some((item) => item.value === value);

	useLayoutEffect(() => {
		setRawMode(true);
		return () => { setRawMode(false) }
	}, []);

	const move = (index: number) => {
		setHighlightedIndex(index);
		props.onHighlight?.(props.items[index]);
	};

	const selectItem = (item: Item) => {
		const current = props.selected ?? selected;
		if (isSelected(item.value)) {
			props.onUnselect?.(item);
			return current.filter(({ value }) => value !== item.value);
		}

		props.onSelect?.(item);
		return [...current, item];
	};

	useInput((input, key) => {
		const { items } = props;
		if (items.length === 0) return;

		// Wraps around at both ends
		if (key.upArrow || input === 'k') move(highlightedIndex === 0 ? items.length - 1 : highlightedIndex - 1);
		if (key.downArrow || input === 'j') move(highlightedIndex === items.length - 1 ? 0 : highlightedIndex + 1);
		if (input === ' ') setSelected(selectItem(items[highlightedIndex]));
		if (key.return) props.onSubmit?.(props.selected ?? selected);
		if (input === 'a' && props.allowSelectAll !== false) setSelected(items);
		if (input === 'd') setSelected([]);
	});

	return (
		<Box flexDirection='column'>
			{scrolls && <MoreLine count={start} direction="up" />}
			<Box flexDirection="column">
				{props.items.slice(start, end).map((item, idx) => {
					const isHighlighted = start + idx === highlightedIndex;
					return (
						<Box key={item.key ?? item.value}>
							<Indicator isHighlighted={isHighlighted} />
							<Checkbox isSelected={isSelected(item.value)} />
							<Item {...item} isHighlighted={isHighlighted} />
						</Box>
					);
				})}
			</Box>
			{scrolls && <MoreLine count={props.items.length - end} direction="down" />}
			<KeyHints hints={[['space', 'select'], ...(props.allowSelectAll === false ? [] : [['a', 'all'] as [string, string]]), ['d', 'none'], ['enter', 'confirm']]} />
		</Box>
	);
}
