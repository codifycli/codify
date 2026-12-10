import { PlanResponseData, ResourceOperation } from '@codifycli/schemas';
import { Text } from 'ink';
import React from 'react';
import { SUCCESS, WARNING } from '../../theme.js';

const OPERATIONS: Record<ResourceOperation, { background: string; text: string }> = {
  [ResourceOperation.CREATE]: { background: SUCCESS, text: 'will be created' },
  [ResourceOperation.DESTROY]: { background: 'red', text: 'will be destroyed' },
  [ResourceOperation.MODIFY]: { background: WARNING, text: 'will be modified' },
  [ResourceOperation.NOOP]: { background: '#D3D3D3', text: 'will not be modified' },
  [ResourceOperation.RECREATE]: { background: WARNING, text: 'will be re-created' },
};

/** The resource on a bar in its operation's color (` homebrew will be created `): the color says what happens */
export function ResourceText(props: {
  plan: PlanResponseData
}) {
  const { operation, resourceName, resourceType } = props.plan;
  const fullyQualifiedName = resourceType + (resourceName ? `.${resourceName}` : '');
  const { background, text } = OPERATIONS[operation];

  return <Text backgroundColor={background} color="white">
    <Text bold>{` ${fullyQualifiedName}`}</Text>
    <Text>{` ${text} `}</Text>
  </Text>
}
