import { PlanResponseData, ResourceOperation } from '@codifycli/schemas';
import { Text } from 'ink';
import React from 'react';

import { ResourceOperationSymbol } from './operation-symbol.js';

const OPERATION_VERBS: Record<ResourceOperation, string> = {
  [ResourceOperation.CREATE]: 'create',
  [ResourceOperation.DESTROY]: 'destroy',
  [ResourceOperation.MODIFY]: 'modify',
  [ResourceOperation.NOOP]: 'no change',
  [ResourceOperation.RECREATE]: 'recreate',
};

/** `+ homebrew  create`: the operation's symbol in its color, the resource in bold, the operation dim */
export function ResourceText(props: {
  plan: PlanResponseData
}) {
  const { operation, resourceName, resourceType } = props.plan;
  const fullyQualifiedName = resourceType + (resourceName ? `.${resourceName}` : '');

  return <Text>
    <Text bold><ResourceOperationSymbol resourceOperation={operation}/></Text>
    <Text> </Text>
    <Text bold>{fullyQualifiedName}</Text>
    <Text dimColor>{`  ${OPERATION_VERBS[operation]}`}</Text>
  </Text>
}
