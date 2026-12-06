import { ResourceOperation } from '@codifycli/schemas';
import { Box, Text } from 'ink';
import React from 'react';

import { Plan } from '../../../entities/plan.js';
import { prettyFormatResourcePlan } from '../../plan-pretty-printer.js';
import { AUTO_ADDED_COLOR, AUTO_ADDED_HINT, formatRequiredBy, requiredByOf } from '../../required-by.js';
import { templateOriginLabel } from '../../template-origin.js';
import { Badge } from '../../theme.js';
import { NoticeList } from '../widgets/NoticeList.js';
import { AutoAddedBadge } from './auto-added-badge.js';
import { ResourceText } from './resource-text.js';

export function PlanComponent(props: {
  plan: Plan,
}) {
  const filteredPlan = props.plan.filterNoopResources();
  const hasAutoAdded = filteredPlan.resources.some((p) => requiredByOf(props.plan, p).length > 0);

  const count = (...operations: ResourceOperation[]) =>
    filteredPlan.resources.filter((p) => operations.includes(p.operation)).length;
  const changes = filteredPlan.resources.length;
  const created = count(ResourceOperation.CREATE);
  const modified = count(ResourceOperation.MODIFY, ResourceOperation.RECREATE);
  const destroyed = count(ResourceOperation.DESTROY);
  const templateName = props.plan.project.templateName;
  // "2 to create, 1 to modify, 1 to destroy", each in its operation's color
  const summary = ([[created, 'create', 'green'], [modified, 'modify', 'yellow'], [destroyed, 'destroy', 'red']] as const)
    .filter(([n]) => n > 0);

  return <Box flexDirection="column">
    {/* Separates the plan from the steps before it */}
    <Text dimColor>{'─'.repeat(Math.min(80, Math.max(20, (process.stdout.columns ?? 80) - 1)))}</Text>
    <Box marginBottom={1} marginTop={1}>
      <Text>
        <Badge>Plan</Badge>
        {templateName && <Text bold>{`  ${templateName}`}</Text>}
        <Text bold>{`  ${changes} ${changes === 1 ? 'change' : 'changes'}:`}</Text>
        {summary.map(([n, text, color], idx) => <Text key={text}>
          {idx > 0 && ','}
          <Text color={color}>{` ${n} to ${text}`}</Text>
        </Text>)}
      </Text>
    </Box>
    <Box flexDirection="column">{
        filteredPlan.resources.map((p, idx) =>
          <Box flexDirection="column" key={idx} marginBottom={1}>
            <Box gap={1}>
              <ResourceText plan={p}/>
              {requiredByOf(props.plan, p).length > 0 && <AutoAddedBadge/>}
            </Box>
            {requiredByOf(props.plan, p).length > 0 && <Text>
              <Text color={AUTO_ADDED_COLOR}>{'  ↳ '}</Text>
              <Text dimColor>{formatRequiredBy(requiredByOf(props.plan, p))}</Text>
            </Text>}
            {templateOriginLabel(props.plan, p) && <Text dimColor>{templateOriginLabel(props.plan, p)}</Text>}
            {!(requiredByOf(props.plan, p).length > 0 && p.parameters.length === 0) && <Text>{prettyFormatResourcePlan(p)}</Text>}
          </Box>
        )
    }</Box>
    {hasAutoAdded && <Box marginBottom={1}>
      <Text><Text color={AUTO_ADDED_COLOR}>*</Text><Text dimColor> {AUTO_ADDED_HINT}</Text></Text>
    </Box>}
    {props.plan.warnings.length > 0 && <Box flexDirection="column">
      <Text bold color="yellow">Warnings</Text>
      {props.plan.warnings.map((w, idx) => <Text color="yellow" key={idx}>- {w}</Text>)}
    </Box>}
    <NoticeList notices={props.plan.notices} />
  </Box>
}
