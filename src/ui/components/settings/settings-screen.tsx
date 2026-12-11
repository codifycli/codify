import { Box, Text, useApp, useInput, useStdout } from 'ink';
import React, { useEffect, useState } from 'react';

import { SECTIONS, type SettingDefinition, type SettingKey, Settings } from '../../../settings/settings.js';
import { ACCENT, Badge, KeyHints, MUTED, MUTED_BORDER, STEP, SUCCESS, WARNING } from '../../theme.js';
import { wrapWords } from '../parameter-list/parameter-list.js';
import {
  COMPLETION_ACTIONS,
  type CompletionAction,
  type CompletionControls,
  CompletionPanel,
  completionSectionLines,
  type CompletionState,
  isEnabled,
  runCompletionAction,
  type ScreenLine,
} from './completion-section.js';

/** From this width the focused setting's description and choices are in a panel on the right */
export const SETTINGS_PANEL_MIN_COLUMNS = 100;
const PANEL_WIDTH = 42;
/** Rows around the list: the title and the gap under it, the gap, status line and key hints at the bottom, one spare */
const CHROME_ROWS = 6;
/** The Tab completion panel's height, for the narrow layout where it sits under the list */
const COMPLETION_PANEL_ROWS = 9;

export interface SettingsScreenProps {
  columns?: number;
  /** Where the settings are saved, shown in the header */
  filePath: string;
  /** Saves a value. Defaults to Settings.set. */
  onChange?: (key: SettingKey, value: string) => void;
  /** The Tab completion buttons (install, refresh, uninstall), for the shell the page was opened from */
  completion?: CompletionControls;
  /** The terminal's height. The list scrolls when the page is taller. Defaults to the terminal's, unlimited if unknown. */
  rows?: number;
}

/**
 * `codify settings`: the settings by section, one per row. ↑/↓ move, ←/→ (or enter, space) change the value, which
 * is saved right away; esc or q closes. A setting decided by an environment variable says so in yellow.
 */
export function SettingsScreen(props: SettingsScreenProps) {
  const { exit } = useApp();
  const { stdout } = useStdout();
  const columns = props.columns ?? (stdout as NodeJS.WriteStream | undefined)?.columns ?? 80;
  const rows = useTerminalRows(props.rows);
  const definitions = Settings.definitions;

  const [focused, setFocused] = useState(0);
  const [values, setValues] = useState(() => Object.fromEntries(definitions.map((d) => [d.key, Settings.get(d.key as SettingKey)])));
  const [saved, setSaved] = useState<string | undefined>();
  const [error, setError] = useState<string | undefined>();

  // Tab completion: buttons after the settings, one focus index for both
  const controls = props.completion;
  const actions: CompletionAction[] = controls ? (controls.supported ? COMPLETION_ACTIONS : ['install']) : [];
  const [completion, setCompletion] = useState<CompletionState>(() => ({ installed: controls?.installed() ?? false, lists: undefined }));
  useEffect(() => {
    controls?.lists().then((lists) => setCompletion((current) => ({ ...current, lists }))).catch(() => {});
  }, []);
  const focusedAction: CompletionAction | undefined = focused >= definitions.length ? actions[focused - definitions.length] : undefined;

  const runAction = (action: CompletionAction) => {
    if (!controls || completion.running || !isEnabled(action, completion, controls)) return;
    setCompletion({ ...completion, done: undefined, error: undefined, running: action });
    runCompletionAction(action, controls, completion).then(setCompletion);
  };

  const change = (direction: -1 | 1, wrap: boolean) => {
    if (focusedAction) return;
    const definition = definitions[focused];
    const index = definition.options.findIndex((o) => o.value === values[definition.key]);
    let next = index + direction;
    if (wrap) next = (next + definition.options.length) % definition.options.length;
    if (next < 0 || next >= definition.options.length || next === index) return;

    const { value } = definition.options[next];
    try {
      (props.onChange ?? Settings.set)(definition.key as SettingKey, value);
      setValues({ ...values, [definition.key]: value });
      setSaved(`${definition.label}: ${definition.options[next].label}${definition.key === 'channel' ? '. Run codify update to switch now.' : ''}`);
      setError(undefined);
    } catch (error_) {
      setError((error_ as Error).message);
    }
  };

  useInput((input, key) => {
    if (key.escape || input === 'q' || (key.ctrl && input === 'c')) {
      exit();
    } else if (key.upArrow || input === 'k') {
      setFocused(Math.max(0, focused - 1));
    } else if (key.downArrow || input === 'j') {
      setFocused(Math.min(definitions.length + actions.length - 1, focused + 1));
    } else if (key.leftArrow || input === 'h') {
      change(-1, false);
    } else if (key.rightArrow || input === 'l') {
      change(1, false);
    } else if (key.return || input === ' ') {
      if (focusedAction) runAction(focusedAction);
      else change(1, true);
    }
  });

  const labelWidth = Math.max(...definitions.map((d) => d.label.length)) + 3;
  const withPanel = columns >= SETTINGS_PANEL_MIN_COLUMNS;
  const focusedDefinition = definitions[Math.min(focused, definitions.length - 1)];
  const panel = (width: number) => (focusedAction && controls
    ? <CompletionPanel action={focusedAction} controls={controls} state={completion} width={width} />
    : <SettingPanel definition={focusedDefinition} value={values[focusedDefinition.key]} width={width} />);

  const lines: ScreenLine[] = SECTIONS.flatMap((section, sectionIdx) => [
    ...(sectionIdx === 0 ? [] : [gap(section)]),
    { key: section, node: <Badge>{section}</Badge>, section: true },
    ...definitions.filter((d) => d.section === section).map((definition) => ({
      key: definition.key,
      node: <SettingRow
        definition={definition}
        focused={!focusedAction && definition === focusedDefinition}
        labelWidth={labelWidth}
        value={values[definition.key]}
      />,
    })),
  ]);
  if (controls) {
    lines.push(gap('completion'), ...completionSectionLines({ controls, focused: focusedAction, state: completion }));
  }

  // The list gets what the title, the key hints and (when narrow) the panel under it leave
  const panelRows = withPanel ? 0 : 1 + (focusedAction ? COMPLETION_PANEL_ROWS : settingPanelRows(focusedDefinition, Math.max(20, columns - 2)));
  const available = Math.max(5, rows - CHROME_ROWS - panelRows);
  const focusedKey = focusedAction ? `completion-${focusedAction}` : focusedDefinition.key;
  const { end, start } = settingsWindow(lines, lines.findIndex((l) => l.key === focusedKey), available);
  const scrolls = start > 0 || end < lines.length;

  return <Box flexDirection="column">
    <Text><Text color={ACCENT}>{STEP}</Text>{'  '}<Text bold>Settings</Text>{'  '}<Text {...MUTED}>{props.filePath}</Text></Text>
    <Box flexDirection="row" height={scrolls ? available : undefined} marginTop={1} overflow="hidden">
      <Box flexDirection="column" flexGrow={1}>
        {start > 0 && <Text {...MUTED}>  ↑ {start} more</Text>}
        {lines.slice(start, end).map((line) => <Box key={line.key}>{line.node}</Box>)}
        {end < lines.length && <Text {...MUTED}>  ↓ {lines.length - end} more</Text>}
      </Box>
      {withPanel && <Box flexShrink={0} borderBottom={false} {...MUTED_BORDER} borderRight={false} borderStyle="single" borderTop={false} flexDirection="column" overflow="hidden" paddingLeft={2} width={PANEL_WIDTH + 3}>
        {/* Doesn't shrink, so a panel taller than the list is cut at the bottom instead of losing lines */}
        <Box flexDirection="column" flexShrink={0}>{panel(PANEL_WIDTH)}</Box>
      </Box>}
    </Box>
    {!withPanel && <Box flexDirection="column" marginTop={1}>
      {panel(Math.max(20, columns - 2))}
    </Box>}
    <Box flexDirection="column" marginTop={1}>
      {error && <Text color="red">✖ {error}</Text>}
      {!error && saved && <Text><Text color={SUCCESS}>✔</Text> <Text {...MUTED}>Saved</Text> {saved}</Text>}
      <KeyHints hints={focusedAction ? [['↑↓', 'move'], ['⏎', 'run'], ['esc', 'close']] : [['↑↓', 'move'], ['←→', 'change'], ['esc', 'close']]} />
    </Box>
  </Box>;
}

function gap(key: string): ScreenLine {
  return { key: `gap-${key}`, node: <Text> </Text> };
}

/** The terminal's height, updated when it's resized. Unlimited when unknown (tests, pipes). */
function useTerminalRows(fixed: number | undefined): number {
  const { stdout } = useStdout();
  const stream = stdout as NodeJS.WriteStream | undefined;
  const [rows, setRows] = useState(() => stream?.rows);
  useEffect(() => {
    if (fixed !== undefined || !stream?.on) return;
    const resized = () => setRows(stream.rows);
    stream.on('resize', resized);
    return () => {
      stream.off('resize', resized);
    };
  }, [fixed, stream]);
  return fixed ?? rows ?? Number.POSITIVE_INFINITY;
}

/**
 * The rows to show when the list is taller than `available`: the focused row with its whole section when it fits,
 * else from the section's badge down to it, else centered on it. Two rows go to the "↑ N more" and "↓ N more" lines.
 */
export function settingsWindow(lines: ScreenLine[], focused: number, available: number): { end: number; start: number } {
  const total = lines.length;
  if (total <= available) return { end: total, start: 0 };

  const size = Math.max(1, available - 2);
  let section = Math.max(0, focused);
  while (section > 0 && !lines[section].section) section--;
  const next = lines.findIndex((l, idx) => idx > focused && l.section);
  // The blank row before the next section's badge isn't part of this one
  const sectionEnd = next === -1 ? total : next - 1;

  let start: number;
  if (sectionEnd - section <= size || focused - section < size) {
    start = section;
    // Show as much as possible above when the section ends early: don't leave the bottom empty
    if (sectionEnd - section <= size) start = Math.min(section, Math.max(0, sectionEnd - size));
  } else {
    start = focused - Math.floor(size / 2);
  }

  start = Math.min(Math.max(0, start), total - size);
  // At the top or the bottom there is no "more" line on that side: its row shows one more line
  if (start === 0) return { end: size + 1, start };
  if (start + size === total) return { end: total, start: start - 1 };
  return { end: start + size, start };
}

/** How tall the setting's panel is, for the narrow layout where it sits under the list */
function settingPanelRows(definition: SettingDefinition, width: number): number {
  const options = definition.options.reduce((sum, o) => sum + 1 + (o.description ? wrapWords(o.description, width - 2).length : 0), 0);
  const override = definition.overriddenBy?.() ? 1 + wrapWords(`${definition.overriddenBy?.()} is set in your environment, so it decides this setting. Unset it to use the value here.`, width).length : 0;
  return 1 + wrapWords(definition.description, width).length + 1 + options + override;
}

function SettingRow(props: { definition: SettingDefinition; focused: boolean; labelWidth: number; value: string }) {
  const { definition, focused, value } = props;
  const label = definition.options.find((o) => o.value === value)?.label ?? value;
  const override = definition.overriddenBy?.();
  const overrideNote = override && definition.overrideValue !== undefined && definition.overrideValue !== value
    ? `${Settings.label(definition.key as SettingKey, definition.overrideValue).toLowerCase()}: ${override}`
    : (override ? `set by ${override}` : undefined);

  return <Text>
    {focused ? <Text color={ACCENT}>❯ </Text> : '  '}
    <Text bold={focused}>{definition.label.padEnd(props.labelWidth)}</Text>
    {focused ? <Text color={ACCENT}>{`‹ ${label} ›`}</Text> : label}
    {overrideNote && <Text color={WARNING}>{focused ? '  ' : '      '}{overrideNote}</Text>}
  </Text>;
}

function SettingPanel(props: { definition: SettingDefinition; value: string; width: number }) {
  const { definition, value, width } = props;
  const override = definition.overriddenBy?.();
  const hasDescriptions = definition.options.some((o) => o.description);

  return <Box flexDirection="column">
    <Text bold>{definition.label}</Text>
    {wrapWords(definition.description, width).map((line, idx) => <Text {...MUTED} key={idx}>{line}</Text>)}
    <Box flexDirection="column" marginTop={1}>
      {definition.options.map((option) => <Box flexDirection="column" key={option.value}>
        <Text>
          {option.value === value ? <Text color={ACCENT}>●</Text> : <Text {...MUTED}>○</Text>}
          {' '}{option.label}
          {option.value === definition.default && hasDescriptions && <Text {...MUTED}> (default)</Text>}
        </Text>
        {option.description && wrapWords(option.description, width - 2).map((line, idx) => <Text {...MUTED} key={idx}>{'  '}{line}</Text>)}
      </Box>)}
    </Box>
    {override && <Box flexDirection="column" marginTop={1}>
      {wrapWords(`${override} is set in your environment, so it decides this setting. Unset it to use the value here.`, width)
        .map((line, idx) => <Text color={WARNING} key={idx}>{line}</Text>)}
    </Box>}
  </Box>;
}
