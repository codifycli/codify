import { Box, Text } from 'ink';
import React from 'react';

import { ACCENT } from '../../theme.js';

export function Checkbox(props: { isSelected: boolean }) {
	const isSelected = props.isSelected ?? false;

	return <Box marginRight={1}>
		<Text color={isSelected ? ACCENT : undefined}>{isSelected ? '◉' : '◯'}</Text>
	</Box>
}

export default Checkbox;
