import { Box, Text } from 'ink';
import React from 'react';

import { ACCENT } from '../../theme.js';

export function Checkbox(props: { isSelected: boolean }) {
	const isSelected = props.isSelected ?? false;

	// Never shrinks: a row too wide for the terminal would shrink it to nothing while its glyph is still drawn, so the
	// row ends up one column wider than the terminal and wraps
	return <Box flexShrink={0} marginRight={1}>
		<Text color={isSelected ? ACCENT : undefined}>{isSelected ? '◉' : '◯'}</Text>
	</Box>
}

export default Checkbox;
