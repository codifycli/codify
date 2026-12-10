import { ResourceOperation } from '@codifycli/schemas';
import { Box, Text } from 'ink';
import React from 'react';

import { ApplyResult } from '../../../entities/apply-result.js';
import { ResourcePlan } from '../../../entities/plan.js';
import { formatDuration } from '../../../utils/duration.js';
import { applyEntryLabel } from '../../apply-result-formatter.js';
import { prettyFormatResourcePlan } from '../../plan-pretty-printer.js';
import { NoticeList } from './NoticeList.js';
import { MUTED, SUCCESS, WARNING, muted } from '../../theme.js';

export function ApplyComplete({ result }: { result: ApplyResult }) {
  const isPartial = result.isPartialFailure();

  const validationErrors = isPartial
    ? result.errors
      .filter((e) => e.errorData.errorType === 'apply_validation')
      .map((e) => ({
        plan: new ResourcePlan((e.errorData.data as any).plan),
        logs: e.logs,
      }))
    : [];

  const genericErrors = isPartial
    ? result.errors
      .filter((e) => e.errorData.errorType !== 'apply_validation')
    : [];

  // Same symbols and order as the plan
  const entries = result.entries.filter((e) => !(e.status === 'success' && e.operation === ResourceOperation.NOOP));
  const nameWidth = Math.max(0, ...entries.map((e) => e.id.length));
  const labelWidth = Math.max(0, ...entries.map((e) => applyEntryLabel(e).length)) + 1;

  return (
    <Box flexDirection="column" marginTop={1}>

      {validationErrors.map((entry) => (
        <Box key={entry.plan.id} flexDirection="column" marginBottom={1}>
          <Box>
            <Text color="red" bold>{'● FAILED  '}</Text>
            <Text bold>{entry.plan.id}</Text>
          </Box>
          <Box flexDirection="column" borderStyle="single" borderColor="red" borderRight={false} borderTop={false} borderBottom={false} paddingLeft={1} marginLeft={1} marginTop={1}>
            <Text {...MUTED}>Resource did not reach its desired state after apply.</Text>
            <Box flexDirection="column" marginTop={1}>
              <Text bold>Changes still needed:</Text>
              <Text>{prettyFormatResourcePlan(entry.plan)}</Text>
            </Box>
            {entry.logs.length > 0 && (
              <Box flexDirection="column" marginTop={1}>
                <Text bold>Apply output:</Text>
                <Text {...MUTED}>{entry.logs.join('\n')}</Text>
              </Box>
            )}
          </Box>
        </Box>
      ))}

      {genericErrors.length > 0 && (
        <Box flexDirection="column" marginBottom={1}>
          {genericErrors.map((error, i) => (
            <Box key={i} flexDirection="column">
              <Box>
                <Text color="red" bold>{'● ERROR  '}</Text>
                <Text>{error.message}</Text>
              </Box>
              {error.logs.length > 0 && (
                <Box flexDirection="column" borderStyle="single" borderColor="red" borderRight={false} borderTop={false} borderBottom={false} paddingLeft={1} marginLeft={1} marginTop={1}>
                  <Text bold>Apply output:</Text>
                  <Text {...MUTED}>{error.logs.join('\n')}</Text>
                </Box>
              )}
            </Box>
          ))}
        </Box>
      )}

      {isPartial && (
        <Box flexDirection="column" marginBottom={1}>
          <Text color="red" bold>Potential fixes:</Text>
          <Text color="red">{'  1. Run again with --verbose to see all the output'}</Text>
          <Text color="red">{'  2. Manually install the failed resource and retry'}</Text>
          <Text color="red">{'  3. Reach out to support at https://github.com/codifycli/default-plugin/issues'}</Text>
        </Box>
      )}

      <Box>
        <Text bold color={isPartial ? 'red' : SUCCESS}>
          {isPartial ? '⚠ Apply completed with errors' : `✔ Applied ${changeCount(entries)}`}
        </Text>
        {result.durationMs !== undefined && <Text {...MUTED}>{`  in ${formatDuration(result.durationMs)}`}</Text>}
      </Box>

      {entries.length > 0 && (
        <Box flexDirection="column" marginTop={1}>
          {entries.map((entry) => {
            const label = applyEntryLabel(entry);
            return (
              <Text key={entry.id}>
                <Text>{'  '}</Text>
                <EntrySymbol entry={entry} />
                <Text {...muted(entry.status === 'skipped')}>{` ${entry.id.padEnd(nameWidth)}  `}</Text>
                <Text color={entry.status === 'failed' ? 'red' : undefined} {...muted(entry.status === 'skipped')}>{label.padEnd(labelWidth)}</Text>
                {entry.durationMs !== undefined && <Text {...MUTED}>{formatDuration(entry.durationMs).padStart(6)}</Text>}
              </Text>
            );
          })}
        </Box>
      )}

      {result.notes.length > 0 && (
        <Box flexDirection="column" marginTop={1}>
          {groupNotesByMessage(result.notes).map(({ message, resourceTypes }) => (
            <Box key={message}>
              <Text color={WARNING} bold>{'⚠ '}</Text>
              {resourceTypes.length > 0 && <Text bold>{resourceTypes.join(', ')}: </Text>}
              <Text>{message}</Text>
            </Box>
          ))}
        </Box>
      )}

      <NoticeList notices={result.notices} />

    </Box>
  );
}

function changeCount(entries: ApplyResult['entries']): string {
  return `${entries.length} ${entries.length === 1 ? 'change' : 'changes'}`;
}

/** The plan's symbol (+ ~ -) for applied resources, ✘ for failed ones, · for skipped ones */
function EntrySymbol({ entry }: { entry: ApplyResult['entries'][number] }) {
  if (entry.status === 'failed') return <Text bold color="red">✘</Text>;
  if (entry.status === 'skipped') return <Text {...MUTED}>·</Text>;
  switch (entry.operation) {
    case ResourceOperation.CREATE: return <Text bold color={SUCCESS}>+</Text>;
    case ResourceOperation.DESTROY: return <Text bold color="red">-</Text>;
    case ResourceOperation.MODIFY:
    case ResourceOperation.RECREATE: return <Text bold color={WARNING}>~</Text>;
    default: return <Text bold color={SUCCESS}>✔</Text>;
  }
}

function groupNotesByMessage(notes: ApplyResult['notes']): { message: string; resourceTypes: string[] }[] {
  const map = new Map<string, string[]>();
  for (const note of notes) {
    const existing = map.get(note.message);
    if (existing) {
      if (note.resourceType && !existing.includes(note.resourceType)) {
        existing.push(note.resourceType);
      }
    } else {
      map.set(note.message, note.resourceType ? [note.resourceType] : []);
    }
  }
  return [...map.entries()].map(([message, resourceTypes]) => ({ message, resourceTypes }));
}
