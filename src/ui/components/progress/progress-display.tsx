import { Box, Text, useInput } from 'ink';
import { EventEmitter } from 'node:events';
import React, { useEffect, useState } from 'react';

import { ProcessName } from '../../../events/context.js';
import { PREVIEW_LINES, type SlowResourceState } from '../../../plugins/command-output-monitor.js';
import { formatDuration } from '../../../utils/duration.js';
import { VerbosityLevel } from '../../../utils/verbosity-level.js';
import { RenderEvent } from '../../reporters/reporter.js';
import { store, useAtomValue } from '../../store/index.js';
import { ACCENT, KeyHints } from '../../theme.js';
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
  }> | null;
}

export function ProgressDisplay(props: { emitter: EventEmitter }) {
  const { emitter } = props;
  const progress = useAtomValue(store.progressState);
  const [isVerbose, setIsVerbose] = useState(() => VerbosityLevel.get() > 0);
  const passwordSaved = useAtomValue(store.isSudoPasswordCached);
  const sleepPrevented = useAtomValue(store.isSleepPrevented);
  const slowResource = useAtomValue(store.slowResource);
  const commandPreview = useAtomValue(store.commandPreview);
  const planChanges = useAtomValue(store.planChanges);
  const canAttach = Boolean(slowResource?.command?.acceptsInput);
  const canStop = Boolean(slowResource?.command?.canStop);

  const isApplyOrDestroy = progress?.name === ProcessName.APPLY || progress?.name === ProcessName.DESTROY;

  useInput((input) => {
    if (!isApplyOrDestroy) return;
    if (input === 'v') {
      setIsVerbose((prev) => !prev);
      emitter.emit(RenderEvent.TOGGLE_VERBOSITY);
    }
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
  const count = isApplyOrDestroy && planChanges > 0 ? <Text dimColor>{`  ${Math.min(done, planChanges)} of ${planChanges}`}</Text> : null;

  return <Box flexDirection="column">
    {
      status === ProgressStatus.IN_PROGRESS
        ? <Box><Spinner bold label={label} type="dots" />{count}</Box>
        : <Text><Text color="green">✔</Text> <Text bold>{label}</Text>{count}</Text>
    }
    <Box flexDirection="column" marginLeft={2}>
      <SubProgressDisplay subProgresses={subProgresses}/>
      {isApplyOrDestroy && slowResource && !isVerbose && <SlowResourcePreview state={slowResource} />}
      {commandPreview && !isVerbose && <CommandPreview commands={commandPreview} />}
    </Box>
    {isApplyOrDestroy && (
      <Box flexDirection="row" gap={2} marginTop={1}>
        <KeyHints hints={[
          ['v', isVerbose ? 'hide logs' : 'show logs'],
          ...(passwordSaved ? [] : [['p', 'enter sudo password'] as [string, string]]),
          ...(canAttach ? [['i', 'interact'] as [string, string]] : []),
          ...(canStop ? [['x', 'stop'] as [string, string]] : []),
        ]} />
        {passwordSaved && <Text color="green">✓ sudo password</Text>}
        {sleepPrevented && <Text color="green">✓ sleep prevented</Text>}
      </Box>
    )}
  </Box>
}

export function SubProgressDisplay(
  props: {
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

  const MAX_VISIBLE = 5;
  const hiddenCount = Math.max(0, subProgresses.length - MAX_VISIBLE);

  // Take the last (MAX_VISIBLE - 1) chronologically, leaving room for the "and N others" row
  const visibleSlice = subProgresses.slice(Math.max(0, subProgresses.length - (MAX_VISIBLE - 1)));
  // Sort within the visible slice so in-progress items appear at the bottom
  const sorted = [...visibleSlice].sort((a, b) => a.status === ProgressStatus.IN_PROGRESS ? 1 : -1);
  // Durations are aligned in a column
  const labelWidth = Math.max(...sorted.map((s) => s.label.length));

  return <>
    {hiddenCount > 0 && (
      <Text><Text color="green">✔</Text><Text dimColor> and {hiddenCount} other{hiddenCount !== 1 ? 's' : ''}...</Text></Text>
    )}
    {sorted.map((s, idx) => {
      const duration = s.durationMs ?? (s.status === ProgressStatus.IN_PROGRESS && s.startedAt !== undefined ? Date.now() - s.startedAt : undefined);
      const label = duration === undefined ? s.label : s.label.padEnd(labelWidth + 2);
      const time = duration === undefined ? null : <Text dimColor>{formatDuration(duration)}</Text>;

      if (s.status === ProgressStatus.IN_PROGRESS) {
        const runningTime = duration === undefined ? null : <Text color={ACCENT}>{formatDuration(duration)}</Text>;
        return <Box key={idx}><Spinner bold label={label} type="dots" />{runningTime}</Box>;
      }
      if (s.status === ProgressStatus.FAILED) return <Text key={idx}><Text color="red">✘</Text> {label}{time}</Text>;
      if (s.status === ProgressStatus.SKIPPED) return <Text key={idx} dimColor>~ {s.label}</Text>;
      return <Text key={idx}><Text color="green">✔</Text> {label}{time}</Text>;
    })}
  </>
}

/**
 * Preview of the resource being applied, under its row: the last lines of its output and the command it runs. Says
 * when the resource is taking a while, and turns yellow when the command seems to wait for input. Redrawn in place
 * (not <Static>), so noisy commands don't fill the scrollback.
 */
export function SlowResourcePreview(props: { state: SlowResourceState }) {
  const { state } = props;
  const lines = state.lines.slice(-PREVIEW_LINES);
  const command = state.command?.command;

  let caption: React.ReactNode = null;
  if (state.waitingForInput) {
    const action = state.command?.acceptsInput ? ', press [i] to interact' : '';
    caption = <Text color="yellow" wrap="truncate-end">╰ Looks like it's waiting for input{action}{command ? ` · ${command}` : ''}</Text>;
  } else if (state.slow) {
    // The command comes last: long commands are cut, not the message
    // The message is the line to read (normal text); the connector and the command are details (dim)
    caption = <Text wrap="truncate-end"><Text dimColor>╰ </Text>Taking a while, here's what it's doing<Text dimColor>{command ? ` · ${command}` : ''}</Text></Text>;
  } else if (command) {
    caption = <Text dimColor wrap="truncate-end">╰ {command}</Text>;
  }

  return <Box flexDirection="column" marginLeft={2}>
    {lines.map((line, idx) => <Text dimColor key={idx} wrap="truncate-end">{line}</Text>)}
    {caption}
  </Box>
}

/** The last commands a plan started (its checks run in parallel, so only the commands are shown, not their output) */
export function CommandPreview(props: { commands: string[] }) {
  return <Box flexDirection="column" marginLeft={2}>
    {props.commands.slice(-PREVIEW_LINES).map((command, idx) => <Text dimColor key={idx} wrap="truncate-end">{command}</Text>)}
  </Box>
}
