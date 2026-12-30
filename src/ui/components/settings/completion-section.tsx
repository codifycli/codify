import { Box, Text } from 'ink';
import React from 'react';

import type { InstallResult } from '../../../completion/setup.js';

import { describeAge, type ListsStatus } from '../../../completion/lists.js';
import { BUTTON, BUTTON_FOCUSED } from '../../palette.js';
import { ACCENT, Badge, MUTED, SUCCESS } from '../../theme.js';
import { wrapWords } from '../parameter-list/parameter-list.js';

/** What the settings page can do with Tab completion, for the shell it was opened from */
export type CompletionControls = {
  install(): Promise<InstallResult>;
  installed(): boolean;
  lists(): Promise<ListsStatus>;
  refresh(): Promise<ListsStatus>;
  /** The shell's name (zsh, nu...); undefined when unknown */
  shell: string | undefined;
  /** Codify can complete in it (zsh, bash, fish, PowerShell) */
  supported: boolean;
  uninstall(): Promise<string[]>;
}

export type CompletionAction = 'install' | 'refresh' | 'uninstall';
export const COMPLETION_ACTIONS: CompletionAction[] = ['install', 'refresh', 'uninstall'];

export type CompletionState = {
  /** Result lines of the last action, shown in the panel */
  done?: { action: CompletionAction; lines: string[] };
  error?: string;
  installed: boolean;
  lists: ListsStatus | undefined;
  running?: CompletionAction;
}

const BUTTON_WIDTH = 13;

function buttonLabel(action: CompletionAction, installed: boolean): string {
  if (action === 'install') return installed ? 'Reinstall' : 'Install';
  return action === 'refresh' ? 'Refresh' : 'Uninstall';
}

export function isEnabled(action: CompletionAction, state: CompletionState, controls: CompletionControls): boolean {
  if (!controls.supported) return false;
  return action === 'install' || state.installed;
}

function statusText(action: CompletionAction, state: CompletionState, controls: CompletionControls): string {
  if (!controls.supported) return action === 'install' ? `Not available in ${controls.shell ?? 'this shell'}` : '';
  if (action === 'install') return state.installed ? 'Installed' : 'Not installed';
  if (action === 'refresh') return state.installed ? `Lists updated ${describeAge(state.lists?.updatedAt)}` : 'Install first';
  return state.installed ? '' : 'Nothing to remove';
}

/** One row of the settings page, which scrolls by rows. `section` marks a section's badge. */
export type ScreenLine = { key: string; node: React.ReactNode; section?: boolean };

/** The Tab completion section of codify settings, by row: the badge, then three buttons (the focused one on the accent) */
export function completionSectionLines(props: { controls: CompletionControls; focused: CompletionAction | undefined; state: CompletionState }): ScreenLine[] {
  const { controls, focused, state } = props;
  const actions = controls.supported ? COMPLETION_ACTIONS : (['install'] as CompletionAction[]);
  const status = controls.supported ? (state.installed ? 'on' : 'off') : 'not available';

  return [
    {
      key: 'completion',
      node: <Text><Badge>{`Tab completion · ${controls.shell ?? 'unknown shell'}`}</Badge>{'  '}<Text color={state.installed ? SUCCESS : undefined} {...(state.installed ? {} : MUTED)}>{status}</Text></Text>,
      section: true,
    },
    ...actions.map((action) => {
      const isFocused = action === focused;
      const enabled = isEnabled(action, state, controls);
      const label = state.running === action ? '…' : buttonLabel(action, state.installed);
      const padded = label.padStart(Math.floor((BUTTON_WIDTH + label.length) / 2)).padEnd(BUTTON_WIDTH);
      return {
        key: `completion-${action}`,
        node: <Text>
          {isFocused ? <Text color={ACCENT}>❯ </Text> : '  '}
          {enabled
            ? <Text bold={isFocused} {...(isFocused ? BUTTON_FOCUSED : BUTTON)}>{padded}</Text>
            : <Text {...MUTED}>{padded}</Text>}
          {'  '}<Text {...MUTED}>{statusText(action, state, controls)}</Text>
        </Text>,
      };
    }),
  ];
}

/** The panel for the focused button: what it does, or what the last run did */
export function CompletionPanel(props: { action: CompletionAction; controls: CompletionControls; state: CompletionState; width: number }) {
  const { action, controls, state, width } = props;
  const shell = controls.shell ?? 'this shell';
  const muted = (text: string, key?: number | string) => wrapWords(text, width).map((line, idx) => <Text {...MUTED} key={`${key}-${idx}`}>{line}</Text>);
  const plain = (text: string, key?: number | string) => wrapWords(text, width).map((line, idx) => <Text key={`${key}-${idx}`}>{line}</Text>);
  const title = controls.supported ? buttonLabel(action, state.installed) : 'Tab completion';

  let body: React.ReactNode;
  if (!controls.supported) {
    body = muted('Codify can add Tab completion to zsh, bash, fish and PowerShell. Run codify settings from one of them to set it up there.');
  } else if (state.running === action) {
    body = <Text {...MUTED}>{action === 'install' ? 'Installing…' : action === 'refresh' ? 'Fetching the lists…' : 'Removing…'}</Text>;
  } else if (state.error && state.done?.action === action) {
    body = wrapWords(state.error, width).map((line, idx) => <Text color="red" key={idx}>{line}</Text>);
  } else if (state.done?.action === action) {
    body = <>
      {state.done.lines.map((line, idx) => line.startsWith(' '.repeat(4))
        ? <Text {...MUTED} key={idx}>{line}</Text>
        : <Text key={idx}>{line.startsWith('!') ? <Text color="yellow">{line.slice(1)}</Text> : <><Text color={SUCCESS}>✔</Text> {line}</>}</Text>)}
      {action === 'install' && <Box marginTop={1}><Text {...MUTED}>Open a new terminal to use it.</Text></Box>}
    </>;
  } else if (action === 'install' && !state.installed) {
    body = <>
      {muted(`Turn on Tab completion for codify in ${shell}: commands, flags, and resource types and template names after install, uninstall and run.`, 'd')}
      <Box flexDirection="column" marginTop={1}>{plain(`Codify will write a completion script${shell === 'zsh' ? ', add 2 lines to ~/.zshrc' : (shell === 'powershell' ? ', add a line to your PowerShell profile' : '')} and save the lists of resources and templates in ~/.cache/codify.`, 'w')}</Box>
    </>;
  } else if (action === 'install') {
    body = <>
      <Text>Tab completion is on in {shell}.</Text>
      <Box flexDirection="column" marginTop={1}>{muted('Reinstall writes the script and the shell config lines again, for when one was deleted or edited.', 'r')}</Box>
    </>;
  } else if (!state.installed) {
    body = <Text {...MUTED}>{action === 'refresh' ? 'Install Tab completion first.' : 'Nothing to remove: Tab completion isn\'t installed.'}</Text>;
  } else if (action === 'refresh') {
    body = <>
      {muted('Fetch the latest resource types and template names now. Codify also does this in the background once a day.', 'f')}
      <Box marginTop={1}><Text>Last updated {describeAge(state.lists?.updatedAt)}</Text></Box>
      <Text {...MUTED}>{state.lists?.resources ?? 0} resources · {state.lists?.templates ?? 0} templates</Text>
    </>;
  } else {
    body = <>
      {muted(`Turn off Tab completion for codify in ${shell}. Codify removes its completion script, the lines it added to your shell config, and the saved lists.`, 'u')}
      <Box flexDirection="column" marginTop={1}>{muted('Your other completions aren\'t touched.', 'o')}</Box>
    </>;
  }

  return <Box flexDirection="column">
    <Text bold>{title}</Text>
    {body}
  </Box>;
}

/** Runs a button. The new state, with the result lines for the panel. */
export async function runCompletionAction(action: CompletionAction, controls: CompletionControls, state: CompletionState): Promise<CompletionState> {
  try {
    if (action === 'install') {
      const result = await controls.install();
      const lines = result.changes.flatMap((change) => change.startsWith('Added to') && result.rcLines
        ? [change, ...result.rcLines.map((line) => `    ${line}`)]
        : [change]);
      lines.push(result.lists
        ? `Saved ${result.lists.resources} resources and ${result.lists.templates} templates`
        : `!Couldn't fetch the lists (${result.listsError}). Commands complete now, the rest after the next refresh.`);
      return { done: { action, lines }, installed: true, lists: result.lists ?? state.lists };
    }

    if (action === 'refresh') {
      const before = state.lists?.resources ?? 0;
      const lists = await controls.refresh();
      const added = lists.resources - before;
      return { ...state, done: { action, lines: [`${lists.resources} resources${added > 0 ? ` (+${added})` : ''} · ${lists.templates} templates`] }, lists };
    }

    const removed = await controls.uninstall();
    return { done: { action, lines: removed.length > 0 ? removed : ['Nothing to remove'] }, installed: false, lists: undefined };
  } catch (error) {
    return { ...state, done: { action, lines: [] }, error: (error as Error).message };
  }
}
