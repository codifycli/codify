import { Text } from 'ink';
import React from 'react';

/**
 * The one accent of the terminal UI (teal, from the logo): pointers, selection, focused rows, key hints and badges.
 * Green, yellow and red keep their meaning (create or success, modify or warning, destroy or error).
 */
export const ACCENT = 'cyan';

/** A heading badge, like the apply form's resource headers: ` Plan `, ` Templates ` */
export function Badge(props: { children: string }) {
  return <Text bold color={ACCENT} inverse>{` ${props.children} `}</Text>;
}

/** Key hints: the keys in the accent, what they do dim. `[['space', 'select'], ['enter', 'confirm']]` */
export function KeyHints(props: { hints: Array<[key: string, action: string]> }) {
  return <Text>{props.hints.map(([key, action], idx) => <React.Fragment key={key}>
    {idx > 0 && <Text dimColor> · </Text>}
    <Text color={ACCENT}>{key}</Text>
    <Text dimColor> {action}</Text>
  </React.Fragment>)}</Text>;
}
