import { Box, Text, useInput } from 'ink';
import { EventEmitter } from 'node:events';
import React, { useEffect, useState } from 'react';

import { ProcessName } from '../../../events/context.js';
import { PREVIEW_LINES, type SlowResourceState } from '../../../plugins/command-output-monitor.js';
import { formatDuration } from '../../../utils/duration.js';
import { VerbosityLevel } from '../../../utils/verbosity-level.js';
import { RenderEvent } from '../../reporters/reporter.js';
import { store, useAtomValue } from '../../store/index.js';
import { useTerminalSize } from '../../hooks/use-terminal-size.js';
import { ACCENT, HEADING, KeyHints, MUTED, MUTED_BORDER, STEP_QUESTION, SUCCESS, WARNING } from '../../theme.js';
import Spinner from './spinner.js';

export enum ProgressStatus {
  IN_PROGRESS,
  FINISHED,
  FAILED,
  SKIPPED,
}

export interface ProgressState {
  name: string,
  label: string;
  status: ProgressStatus;
  subProgresses: Array<{
    name: string,
    label: string;
    status: ProgressStatus;
    /** Set for sub progresses that show how long they take (resource applies) */
    startedAt?: number;
    durationMs?: number;
    /** The environment of a resource row when the resources go to several (Windows hosts): "Windows", "WSL" */
    group?: string;
  }> | null;
}

/** Resource rows shown at most (the latest ones, the others are counted on one row) */
const MAX_VISIBLE_RESOURCES = 5;
/** Rows besides the resources and the preview: the top margin, the title, the gap and key hints, the caption, one spare */
const PROGRESS_CHROME_ROWS = 6;

export function ProgressDisplay(props: { emitter: EventEmitter }) {
  const { emitter } = props;
  const progress = useAtomValue(store.progressState);
  // Verbose runs print everything: no previews
  const isVerbose = VerbosityLevel.get() > 0;
  const passwordSaved = useAtomValue(store.isSudoPasswordCached);
  const sleepPrevented = useAtomValue(store.isSleepPrevented);
  const slowResource = useAtomValue(store.slowResource);
  const commandPreview = useAtomValue(store.commandPreview);
  const planChanges = useAtomValue(store.planChanges);
  const pressKeyPrompt = useAtomValue(store.pressKeyPrompt);
  const canAttach = Boolean(slowResource?.command?.acceptsInput);
  const canStop = Boolean(slowResource?.command?.canStop);

  const isApplyOrDestroy = progress?.name === ProcessName.APPLY || progress?.name === ProcessName.DESTROY;
  const { rows } = useTerminalSize();

  useInput((input, key) => {
    // Ctrl+C cancels the run (DefaultComponent), it doesn't answer the prompt
    if (pressKeyPrompt && !(key.ctrl && input === 'c')) {
      emitter.emit(RenderEvent.PROMPT_RESULT);
      return;
    }

    if (!isApplyOrDestroy || pressKeyPrompt) return;
    if (input === 'p' && !passwordSaved) {
      emitter.emit(RenderEvent.SUDO_PASSWORD_TOGGLE);
    }

    if (input === 'i' && canAttach) {
      emitter.emit(RenderEvent.ATTACH_COMMAND);
    }

    if (input === 'x' && canStop) {
      emitter.emit(RenderEvent.STOP_COMMAND);
    }
  });

  if (!progress) {
    return;
  }

  const { label, status, subProgresses } = progress;
  // Resources applied so far, out of the plan's changes
  const done = subProgresses?.filter((s) => s.startedAt !== undefined && s.status !== ProgressStatus.IN_PROGRESS).length ?? 0;
  // Short terminals get fewer resource rows and preview lines, so the display never outgrows the screen (its top would
  // scroll into the history and be copied there on every redraw)
  const room = rows - PROGRESS_CHROME_ROWS;
  const maxResources = Math.min(MAX_VISIBLE_RESOURCES, Math.max(2, room - 3));
  const resourceRows = Math.min(maxResources, subProgresses?.length ?? 0);
  const previewLines = Math.min(PREVIEW_LINES, Math.max(1, room - resourceRows - 1));
  const count = isApplyOrDestroy && planChanges > 0 ? <Text {...MUTED}>{`  ${Math.min(done, planChanges)} of ${planChanges}`}</Text> : null;

  return <Box flexDirection="column">
    {
      status === ProgressStatus.IN_PROGRESS
        ? <Box><Spinner bold label={label} type="dots" />{count}</Box>
        : <Text><Text color={SUCCESS}>✔</Text> <Text bold>{label}</Text>{count}</Text>
    }
    <Box flexDirection="column" marginLeft={2}>
      <SubProgressDisplay maxVisible={maxResources} subProgresses={subProgresses}/>
      {pressKeyPrompt && <WaitingForUser message={pressKeyPrompt.message} />}
      {isApplyOrDestroy && slowResource && !isVerbose && !pressKeyPrompt && <SlowResourcePreview maxLines={previewLines} state={slowResource} />}
      {commandPreview && !isVerbose && <CommandPreview commands={commandPreview} maxLines={previewLines} />}
    </Box>
    {pressKeyPrompt && (
      <Box marginTop={1}><KeyHints hints={[['any key', 'continue'], ['ctrl+c', 'cancel']]} /></Box>
    )}
    {isApplyOrDestroy && !pressKeyPrompt && (
      <Box flexDirection="row" gap={2} marginTop={1}>
        <KeyHints hints={[
          ...(passwordSaved ? [] : [['p', 'enter sudo password'] as [string, string]]),
          ...(canAttach ? [['i', 'interact'] as [string, string]] : []),
          ...(canStop ? [['x', 'stop'] as [string, string]] : []),
        ]} />
        {passwordSaved && <Text color={SUCCESS}>✓ sudo password</Text>}
        {sleepPrevented && <Text color={SUCCESS}>✓ sleep prevented</Text>}
      </Box>
    )}
  </Box>
}

export function SubProgressDisplay(
  props: {
    /** Rows at most, the "and N others" row included */
    maxVisible?: number;
    subProgresses: ProgressState['subProgresses'],
  }
) {
  const { subProgresses } = props;
  const isTiming = Boolean(subProgresses?.some((s) => s.status === ProgressStatus.IN_PROGRESS && s.startedAt !== undefined));
  const [, setTick] = useState(0);

  // Live timer of the resource being applied
  useEffect(() => {
    if (!isTiming) return;
    const timer = setInterval(() => setTick((tick) => tick + 1), 1000);
    return () => clearInterval(timer);
  }, [isTiming]);

  if (!subProgresses) return <></>;

  const MAX_VISIBLE = props.maxVisible ?? MAX_VISIBLE_RESOURCES;
  // When they don't all fit, the last (MAX_VISIBLE - 1) chronologically, and one row counting the others
  const visibleCount = subProgresses.length > MAX_VISIBLE ? MAX_VISIBLE - 1 : subProgresses.length;
  const hiddenCount = subProgresses.length - visibleCount;
  const visibleSlice = subProgresses.slice(subProgresses.length - visibleCount);
  // Sort within the visible slice so in-progress items appear at the bottom
  const sorted = [...visibleSlice].sort((a, b) => a.status === ProgressStatus.IN_PROGRESS ? 1 : -1);
  // Durations are aligned in a column
  const labelWidth = Math.max(...sorted.map((s) => s.label.length));

  return <>
    {hiddenCount > 0 && (
      <Text><Text color={SUCCESS}>✔</Text><Text {...MUTED}> and {hiddenCount} other{hiddenCount !== 1 ? 's' : ''}...</Text></Text>
    )}
    {sorted.map((s, idx) => {
      // A heading where the environment changes (Windows hosts: rows of Windows and WSL resources)
      const heading = s.group && s.group !== sorted[idx - 1]?.group
        ? <Text bold color={HEADING}>{s.group}</Text>
        : null;
      return <React.Fragment key={idx}>{heading}{subProgressRow(s, idx)}</React.Fragment>;
    })}
  </>

  function subProgressRow(s: NonNullable<ProgressState['subProgresses']>[number], idx: number) {
      const duration = s.durationMs ?? (s.status === ProgressStatus.IN_PROGRESS && s.startedAt !== undefined ? Date.now() - s.startedAt : undefined);
      const label = duration === undefined ? s.label : s.label.padEnd(labelWidth + 2);
      const time = duration === undefined ? null : <Text {...MUTED}>{formatDuration(duration)}</Text>;

      if (s.status === ProgressStatus.IN_PROGRESS) {
        const runningTime = duration === undefined ? null : <Text color={ACCENT}>{formatDuration(duration)}</Text>;
        return <Box key={idx}><Spinner bold label={label} type="dots" />{runningTime}</Box>;
      }
      if (s.status === ProgressStatus.FAILED) return <Text key={idx}><Text color="red">✘</Text> {label}{time}</Text>;
      if (s.status === ProgressStatus.SKIPPED) return <Text key={idx} {...MUTED}>~ {s.label}</Text>;
      return <Text key={idx}><Text color={SUCCESS}>✔</Text> {label}{time}</Text>;
  }
}

/**
 * Preview of the resource being applied, under its row: the last lines of its output, then the command it runs, from
 * the moment it starts. Turns yellow when the command seems to wait for input. Redrawn in place (not <Static>), so
 * noisy commands don't fill the scrollback.
 */
export function SlowResourcePreview(props: { maxLines?: number; state: SlowResourceState }) {
  const { state } = props;
  const lines = state.lines.slice(-(props.maxLines ?? PREVIEW_LINES));
  const command = state.command?.command;

  let caption: React.ReactNode = null;
  if (state.waitingForInput) {
    const action = state.command?.acceptsInput ? ', press [i] to interact' : '';
    caption = <Text color={WARNING} wrap="truncate-end">╰ Looks like it's waiting for input{action}{command ? ` · ${command}` : ''}</Text>;
  } else if (command) {
    caption = <Text wrap="truncate-end"><Text {...MUTED}>╰ </Text>$ {command}</Text>;
  }

  return <Box flexDirection="column" marginLeft={2}>
    {lines.map((line, idx) => <Text {...MUTED} key={idx} wrap="truncate-end">{line}</Text>)}
    {caption}
  </Box>
}

/**
 * A resource waits for the user (a press-key-to-continue request): what to do, under the resource's row, in yellow so
 * it stands out from the dim command preview it replaces. The message comes from the plugin as written.
 */
export function WaitingForUser(props: { message?: string }) {
  return <Box flexDirection="column" marginLeft={2} marginTop={1}>
    <Text><Text color={WARNING}>{STEP_QUESTION}</Text>{'  '}<Text bold color={WARNING}>Waiting for you</Text></Text>
    {props.message && <Box
      borderBottom={false}
      {...MUTED_BORDER}
      borderRight={false}
      borderStyle="single"
      borderTop={false}
      paddingLeft={2}
    ><Text wrap="wrap">{props.message}</Text></Box>}
  </Box>
}

/** The last commands a plan started (its checks run in parallel, so only the commands are shown, not their output) */
export function CommandPreview(props: { commands: string[]; maxLines?: number }) {
  return <Box flexDirection="column" marginLeft={2}>
    {props.commands.slice(-(props.maxLines ?? PREVIEW_LINES)).map((command, idx) => <Text {...MUTED} key={idx} wrap="truncate-end">{command}</Text>)}
  </Box>
}
