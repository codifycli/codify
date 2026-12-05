import { Text } from 'ink';
import React from 'react';

export function Item(props: { description?: string, isHighlighted: boolean, label: string }) {
	const isHighlighted = props.isHighlighted ?? false;

	return <Text>
		<Text color={isHighlighted ? 'blue' : undefined}>{props.label}</Text>
		{props.description && <Text dimColor>{` ${props.description}`}</Text>}
	</Text>
}
