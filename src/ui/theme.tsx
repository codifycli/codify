import { Box, Text } from 'ink';
import React from 'react';

import { ACCENT, BADGE, MUTED, MUTED_BORDER } from './palette.js';

/**
 * The colors are in palette.ts (darker shades on light backgrounds). ACCENT (teal, from the logo): pointers,
 * selection, focused rows and badges. SUCCESS, WARNING and red keep their meaning (create or success, modify or
 * warning, destroy or error).
 *
 * Hierarchy: bold for titles, HEADING for section headings, normal text for names, labels and values, MUTED only for
 * metadata (descriptions, sources, durations, what a key does). Muting content makes everything look alike.
 */
export { ACCENT, BADGE, BADGE_MUTED, BOX_BORDER, BUTTON, BUTTON_FOCUSED, HEADING, MUTED, muted, MUTED_BORDER, SUCCESS, WARNING } from './palette.js';

/** A heading badge, like the apply form's resource headers: ` Plan `, ` Templates ` */
export function Badge(props: { children: string }) {
  return <Text bold {...BADGE}>{` ${props.children} `}</Text>;
}

/** Key hints: the keys in normal text, what they do dim. `[['space', 'select'], ['enter', 'confirm']]` */
export function KeyHints(props: { hints: Array<[key: string, action: string]> }) {
  return <Text>{props.hints.map(([key, action], idx) => <React.Fragment key={key}>
    {idx > 0 && <Text {...MUTED}> · </Text>}
    <Text>{key}</Text>
    <Text {...MUTED}> {action}</Text>
  </React.Fragment>)}</Text>;
}

const UNICODE = process.platform !== 'win32' && process.env.TERM !== 'linux';
/** Marks a step (the plan, the question after it): the diamonds of the step gutter */
export const STEP = UNICODE ? '◆' : '*';
export const STEP_QUESTION = UNICODE ? '◇' : 'o';
/** Columns the step gutter takes from its content (`│` and two spaces) */
export const STEP_GUTTER_WIDTH = 3;

/**
 * A step: a teal diamond and its title, then the content behind a dim line down the left, like the steps of
 * create-astro or clack. `end` closes the line (`└`) after the last step.
 */
export function Step(props: { children?: React.ReactNode; end?: boolean; symbol?: string; title: React.ReactNode }) {
  return <Box flexDirection="column">
    <Text><Text color={ACCENT}>{props.symbol ?? STEP}</Text>{'  '}{props.title}</Text>
    {props.children && <Box
      borderBottom={false}
      {...MUTED_BORDER}
      borderRight={false}
      borderStyle="single"
      borderTop={false}
      flexDirection="column"
      paddingLeft={2}
    >{props.children}</Box>}
    {props.end && <Text {...MUTED}>└</Text>}
  </Box>;
}
