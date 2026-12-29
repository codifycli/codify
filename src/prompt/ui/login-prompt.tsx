import { Box, Text, useInput } from 'ink';
import React, { useSyncExternalStore } from 'react';

import SelectInput from '../../ui/components/widgets/SelectInput.js';
import { MUTED, WARNING } from '../../ui/theme.js';
import type { Relogin } from '../relogin.js';

/** "Your Codify login has expired": asks to log in again, then waits for the browser */
export function LoginPrompt({ relogin }: { relogin: Relogin }) {
  const request = useSyncExternalStore(relogin.request.subscribe, relogin.request.get);

  useInput((_input, key) => {
    if (!key.escape) return;
    if (request?.kind === 'ask') request.answer(false);
    if (request?.kind === 'waiting') request.cancel();
  }, { isActive: request !== null });

  if (!request) return null;

  if (request.kind === 'waiting') {
    return (
      <Box flexDirection="column" marginTop={1}>
        <Text bold>Log in in your browser to continue.</Text>
        <Text {...MUTED}>If it did not open, go to:</Text>
        <Text>{request.url}</Text>
        <Text {...MUTED}>Esc to go back</Text>
      </Box>
    );
  }

  return (
    <Box flexDirection="column" marginTop={1}>
      <Text bold color={WARNING}>Your Codify login has expired. Log in again?</Text>
      {request.error && <Text color="red">{request.error}</Text>}
      <SelectInput
        items={[{ label: 'Log in', value: true }, { label: request.decline, value: false }]}
        onSelect={(item) => request.answer(item.value)}
      />
    </Box>
  );
}
