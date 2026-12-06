import { Box, Text } from 'ink';
import React from 'react';

import { ACCENT } from '../../theme.js';

export function Indicator(props: { isHighlighted: boolean }) {
	const isHighlighted = props.isHighlighted ?? false;

	return <Box marginRight={1}>
		<Text color={isHighlighted ? ACCENT : undefined}>
			{isHighlighted ? '❯' : ' '}
		</Text>
	</Box>
}

export default Indicator;
