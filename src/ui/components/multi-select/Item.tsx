import { Text } from 'ink';
import React from 'react';

import { ACCENT, MUTED } from '../../theme.js';

export function Item(props: { description?: string, isHighlighted: boolean, label: string }) {
	const isHighlighted = props.isHighlighted ?? false;

	return <Text>
		<Text bold={isHighlighted} color={isHighlighted ? ACCENT : undefined}>{props.label}</Text>
		{props.description && <Text {...MUTED}>{` ${props.description}`}</Text>}
	</Text>
}
