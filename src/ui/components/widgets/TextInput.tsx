import { Text, useInput } from 'ink';
import React, { useState } from 'react';
import { MUTED } from '../../theme.js';
import { printable, withEnter } from './enter-key.js';

export function TextInput(props: {
  onSubmit: (value: string) => void;
  placeholder?: string;
  // Show * instead of the characters (sensitive values)
  mask?: boolean;
}) {
  const { onSubmit, placeholder, mask } = props;
  const [value, setValue] = useState('');

  useInput((input, rawKey) => {
    const key = withEnter(input, rawKey);
    if (key.return) {
      onSubmit(value);
      return;
    }

    if (key.backspace || key.delete) {
      setValue((prev) => prev.slice(0, -1));
      return;
    }

    if (input && !key.ctrl && !key.meta) {
      setValue((prev) => prev + printable(input));
    }
  });

  const showPlaceholder = value.length === 0 && placeholder;

  return (
    <Text>
      {showPlaceholder
        ? <Text {...MUTED}>{placeholder}<Text inverse> </Text></Text>
        : <Text>{mask ? '*'.repeat(value.length) : value}<Text inverse> </Text></Text>
      }
    </Text>
  );
}
