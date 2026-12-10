import { Box, Text, useApp, useInput, useStdout } from 'ink';
import React, { useState } from 'react';

import { SECTIONS, type SettingDefinition, type SettingKey, Settings } from '../../../settings/settings.js';
import { ACCENT, Badge, KeyHints, MUTED, MUTED_BORDER, STEP, SUCCESS, WARNING } from '../../theme.js';
import { wrapWords } from '../parameter-list/parameter-list.js';

/** From this width the focused setting's description and choices are in a panel on the right */
export const SETTINGS_PANEL_MIN_COLUMNS = 100;
const PANEL_WIDTH = 42;

export interface SettingsScreenProps {
  columns?: number;
  /** Where the settings are saved, shown in the header */
  filePath: string;
  /** Saves a value. Defaults to Settings.set. */
  onChange?: (key: SettingKey, value: string) => void;
}

/**
 * `codify settings`: the settings by section, one per row. ↑/↓ move, ←/→ (or enter, space) change the value, which
 * is saved right away; esc or q closes. A setting decided by an environment variable says so in yellow.
 */
export function SettingsScreen(props: SettingsScreenProps) {
  const { exit } = useApp();
  const { stdout } = useStdout();
  const columns = props.columns ?? (stdout as NodeJS.WriteStream | undefined)?.columns ?? 80;
  const definitions = Settings.definitions;

  const [focused, setFocused] = useState(0);
  const [values, setValues] = useState(() => Object.fromEntries(definitions.map((d) => [d.key, Settings.get(d.key as SettingKey)])));
  const [saved, setSaved] = useState<string | undefined>();
  const [error, setError] = useState<string | undefined>();

  const change = (direction: -1 | 1, wrap: boolean) => {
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
      setFocused(Math.min(definitions.length - 1, focused + 1));
    } else if (key.leftArrow || input === 'h') {
      change(-1, false);
    } else if (key.rightArrow || input === 'l') {
      change(1, false);
    } else if (key.return || input === ' ') {
      change(1, true);
    }
  });

  const labelWidth = Math.max(...definitions.map((d) => d.label.length)) + 3;
  const withPanel = columns >= SETTINGS_PANEL_MIN_COLUMNS;
  const focusedDefinition = definitions[focused];

  return <Box flexDirection="column">
    <Text><Text color={ACCENT}>{STEP}</Text>{'  '}<Text bold>Settings</Text>{'  '}<Text {...MUTED}>{props.filePath}</Text></Text>
    <Box flexDirection="row" marginTop={1}>
      <Box flexDirection="column" flexGrow={1}>
        {SECTIONS.map((section, sectionIdx) => <Box flexDirection="column" key={section} marginTop={sectionIdx === 0 ? 0 : 1}>
          <Badge>{section}</Badge>
          {definitions.filter((d) => d.section === section).map((definition) => <SettingRow
            definition={definition}
            focused={definition === focusedDefinition}
            key={definition.key}
            labelWidth={labelWidth}
            value={values[definition.key]}
          />)}
        </Box>)}
      </Box>
      {withPanel && <Box flexShrink={0} borderBottom={false} {...MUTED_BORDER} borderRight={false} borderStyle="single" borderTop={false} flexDirection="column" paddingLeft={2} width={PANEL_WIDTH + 3}>
        <SettingPanel definition={focusedDefinition} value={values[focusedDefinition.key]} width={PANEL_WIDTH} />
      </Box>}
    </Box>
    {!withPanel && <Box flexDirection="column" marginTop={1}>
      <SettingPanel definition={focusedDefinition} value={values[focusedDefinition.key]} width={Math.max(20, columns - 2)} />
    </Box>}
    <Box flexDirection="column" marginTop={1}>
      {error && <Text color="red">✖ {error}</Text>}
      {!error && saved && <Text><Text color={SUCCESS}>✔</Text> <Text {...MUTED}>Saved</Text> {saved}</Text>}
      <KeyHints hints={[['↑↓', 'move'], ['←→', 'change'], ['esc', 'close']]} />
    </Box>
  </Box>;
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
