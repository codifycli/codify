import { Box, Text } from 'ink';
import React from 'react';

import { Plan, ResourcePlan } from '../../../entities/plan.js';
import { prettyFormatResourcePlan } from '../../plan-pretty-printer.js';
import {
  AUTO_ADDED_COLOR,
  AUTO_ADDED_HINT,
  alreadyInstalledOf,
  formatRequiredBy,
  formatResolvedFor,
  requiredByOf,
  resolvedForOf,
} from '../../required-by.js';
import { operationCounts, planGroups } from '../../target-groups.js';
import { HEADING, MUTED, STEP_GUTTER_WIDTH, SUCCESS, Step, WARNING } from '../../theme.js';
import { NoticeList } from '../widgets/NoticeList.js';
import { AutoAddedBadge } from './auto-added-badge.js';
import { ResourceText } from './resource-text.js';

export function PlanComponent(props: {
  plan: Plan,
}) {
  const filteredPlan = props.plan.filterNoopResources();
  const hasAutoAdded = filteredPlan.resources.some((p) => requiredByOf(props.plan, p).length > 0);

  const templateName = props.plan.project.templateName;
  const summaryOf = (resources: ResourcePlan[]) => {
    const counts = operationCounts(resources);
    // "2 to create, 1 to modify, 1 to destroy", each in its operation's color
    return ([[counts.create, 'create', SUCCESS], [counts.modify, 'modify', WARNING], [counts.destroy, 'destroy', 'red']] as const)
      .filter(([n]) => n > 0);
  };

  const summary = summaryOf(filteredPlan.resources);
  // Windows hosts: the resources by environment (Windows, then each WSL distro), each with its own counts
  const groups = planGroups(filteredPlan);

  const title = <Text>
    <Text bold>Plan</Text>
    {summary.map(([n, text, color], idx) => <Text key={text}>
      {idx > 0 ? <Text {...MUTED}>,</Text> : ' '}
      <Text color={color}>{` ${n} to ${text}`}</Text>
    </Text>)}
    {templateName && <Text {...MUTED}>{`  ${templateName}`}</Text>}
  </Text>;
  const columns = (process.stdout.columns ?? 100) - STEP_GUTTER_WIDTH;

  const resourceList = (resources: ResourcePlan[]) => <Box flexDirection="column">{
    resources.map((p, idx) =>
      <Box flexDirection="column" key={idx} marginBottom={1}>
        <Box gap={1}>
          <ResourceText plan={p}/>
          {requiredByOf(props.plan, p).length > 0 && <AutoAddedBadge/>}
        </Box>
        {requiredByOf(props.plan, p).length > 0 && <Text>
          <Text color={AUTO_ADDED_COLOR}>{'  ↳ '}</Text>
          <Text {...MUTED}>{formatRequiredBy(requiredByOf(props.plan, p))}</Text>
        </Text>}
        {resolvedForOf(props.plan, p).length > 0 && <Text>
          <Text color={AUTO_ADDED_COLOR}>{'  ↳ '}</Text>
          <Text {...MUTED}>{formatResolvedFor(resolvedForOf(props.plan, p))}</Text>
        </Text>}
        {!(requiredByOf(props.plan, p).length > 0 && p.parameters.length === 0) && <Text>{prettyFormatResourcePlan(p, columns)}</Text>}
      </Box>
    )
  }</Box>;

  // The diamond and the line down the left set the plan apart from the steps before it (and join it to the question)
  return <Box flexDirection="column" marginTop={1}><Step title={title}>
    <Box height={1}/>
    {groups
      ? groups.map((group) => <Box flexDirection="column" key={group.target ?? ''}>
          <Box marginBottom={1}>
            <Text>
              <Text bold color={HEADING}>{group.label}</Text>
              {summaryOf(group.resources).map(([n, text, color], idx) => <Text key={text}>
                {idx > 0 ? <Text {...MUTED}>,</Text> : ' '}
                <Text color={color}>{` ${n} to ${text}`}</Text>
              </Text>)}
            </Text>
          </Box>
          {resourceList(group.resources)}
        </Box>)
      : resourceList(filteredPlan.resources)}
    {alreadyInstalledOf(props.plan).length > 0 && <Box flexDirection="column" marginBottom={1}>
      <Text bold>Already installed</Text>
      {alreadyInstalledOf(props.plan).map((s, idx) => <Text key={idx}>
        <Text>{`  ${s.item}`}</Text>
        <Text {...MUTED}>{`  ${s.by}`}</Text>
      </Text>)}
    </Box>}
    {hasAutoAdded && <Box marginBottom={1}>
      <Text><Text color={AUTO_ADDED_COLOR}>*</Text><Text {...MUTED}> {AUTO_ADDED_HINT}</Text></Text>
    </Box>}
    {props.plan.warnings.length > 0 && <Box flexDirection="column">
      <Text bold color={WARNING}>Warnings</Text>
      {props.plan.warnings.map((w, idx) => <Text color={WARNING} key={idx}>- {w}</Text>)}
    </Box>}
    <NoticeList notices={props.plan.notices} />
  </Step></Box>
}
