import { Box, Text } from 'ink';
import React from 'react';

import { MUTED, Step, SUCCESS } from '../../ui/theme.js';
import type { PreviewLine } from '../tools/document-tools.js';

const SYMBOLS = { added: '+', context: ' ', removed: '-' } as const;

/** The change the agent wants to save, printed in full above its approval (it can be longer than the terminal) */
export function changePreview(preview: { lines: PreviewLine[]; title: string }): React.ReactNode {
  return (
    <Box flexDirection="column" marginTop={1}>
      <Step title={<Text bold>{preview.title}</Text>}>
        {preview.lines.map(({ kind, text }, index) => (
          <Text
            // eslint-disable-next-line react/no-array-index-key
            key={index}
            {...(kind === 'added' ? { color: SUCCESS } : kind === 'removed' ? { color: 'red' } : MUTED)}
          >{SYMBOLS[kind]} {text.replaceAll('\t', '  ')}</Text>
        ))}
      </Step>
    </Box>
  );
}
