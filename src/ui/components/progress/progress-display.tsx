import { Box, Text, useInput, useStdout } from 'ink';
import { EventEmitter } from 'node:events';
import React, { useEffect, useState } from 'react';

import { ProcessName } from '../../../events/context.js';
import { formatElapsed, RECENT_LINES, type SlowResourceState } from '../../../plugins/command-output-monitor.js';
import { VerbosityLevel } from '../../../utils/verbosity-level.js';
import { RenderEvent } from '../../reporters/reporter.js';
import { store, useAtomValue } from '../../store/index.js';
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
  }> | null;
}

export function ProgressDisplay(props: { emitter: EventEmitter }) {
  const { emitter } = props;
  const progress = useAtomValue(store.progressState);
  const [isVerbose, setIsVerbose] = useState(() => VerbosityLevel.get() > 0);
  const passwordSaved = useAtomValue(store.isSudoPasswordCached);
  const sleepPrevented = useAtomValue(store.isSleepPrevented);
  const slowResource = useAtomValue(store.slowResource);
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

  return <Box flexDirection="column">
    {
      status === ProgressStatus.IN_PROGRESS
        ? <Spinner label={label} type="dots" />
        : <Text><Text color='greenBright'>✔</Text> {label}</Text>
    }
    <Box flexDirection="column" marginLeft={2}>
      <SubProgressDisplay subProgresses={subProgresses}/>
      {isApplyOrDestroy && slowResource && <SlowResourceWindow showLines={!isVerbose} state={slowResource} />}
    </Box>
    {isApplyOrDestroy && (
      <Box flexDirection="row" gap={2}>
        <Text dimColor>{isVerbose ? '[v] Hide verbose logs' : '[v] Show verbose logs'}</Text>
        {passwordSaved
          ? <Text color="green">✓ sudo password</Text>
          : <Text dimColor>[p] Enter sudo password</Text>
        }
        {sleepPrevented && <Text color="green">✓ sleep prevented</Text>}
      </Box>
    )}
    {isApplyOrDestroy && (canAttach || canStop) && (
      <Box flexDirection="row" gap={2}>
        {canAttach && <Text color="yellow">[i] Type into the command</Text>}
        {canStop && <Text color="yellow">[x] Stop the command</Text>}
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

  if (!subProgresses) return <></>;

  const MAX_VISIBLE = 5;
  const hiddenCount = Math.max(0, subProgresses.length - MAX_VISIBLE);

  // Take the last (MAX_VISIBLE - 1) chronologically, leaving room for the "and N others" row
  const visibleSlice = subProgresses.slice(Math.max(0, subProgresses.length - (MAX_VISIBLE - 1)));
  // Sort within the visible slice so in-progress items appear at the bottom
  const sorted = [...visibleSlice].sort((a, b) => a.status === ProgressStatus.IN_PROGRESS ? 1 : -1);

  return <>
    {hiddenCount > 0 && (
      <Text><Text color="greenBright">✔</Text><Text dimColor> and {hiddenCount} other{hiddenCount !== 1 ? 's' : ''}...</Text></Text>
    )}
    {sorted.map((s, idx) => {
      if (s.status === ProgressStatus.IN_PROGRESS) return <Spinner key={idx} label={s.label} type="dots" />;
      if (s.status === ProgressStatus.FAILED) return <Text key={idx}><Text color="red">✘</Text> {s.label}</Text>;
      if (s.status === ProgressStatus.SKIPPED) return <Text key={idx} dimColor>~ {s.label}</Text>;
      return <Text key={idx}><Text color='greenBright'>✔</Text> {s.label}</Text>;
    })}
  </>
}

/**
 * Live window of a resource apply that is taking a while: what it runs, for how long, and its last lines. It is
 * redrawn in place (not <Static>), so noisy commands don't fill the scrollback. Kept smaller than the terminal so Ink
 * doesn't redraw the whole screen.
 */
export function SlowResourceWindow(props: { showLines: boolean; state: SlowResourceState }) {
  const { showLines, state } = props;
  const { stdout } = useStdout();
  const [, setTick] = useState(0);

  // Elapsed time
  useEffect(() => {
    const timer = setInterval(() => setTick((tick) => tick + 1), 1000);
    return () => clearInterval(timer);
  }, []);

  const maxLines = Math.max(3, Math.min(RECENT_LINES, ((stdout as NodeJS.WriteStream | undefined)?.rows ?? 24) - 14));
  const lines = showLines ? state.lines.slice(-maxLines) : [];
  const header = [
    state.waitingForInput ? 'may be waiting for input' : undefined,
    state.command?.command,
    formatElapsed(Date.now() - state.startedAt),
  ].filter(Boolean).join(' · ');

  return <Box flexDirection="column">
    <Text color={state.waitingForInput ? 'yellow' : undefined} dimColor={!state.waitingForInput} wrap="truncate-end">╭ {header}</Text>
    {lines.map((line, idx) => <Text dimColor key={idx} wrap="truncate-end">│ {line}</Text>)}
  </Box>
}
