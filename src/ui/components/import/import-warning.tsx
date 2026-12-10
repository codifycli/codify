import { Box, Text } from 'ink';
import { StaticOutput } from '../static-output.js';
import React from 'react';
import { RenderEvent } from '../../reporters/reporter.js';
import SelectInput from '../widgets/SelectInput.js';
import EventEmitter from 'node:events';
import { SUCCESS, WARNING } from '../../theme.js';


export function ImportWarning({
  renderData,
  emitter,
}: {
  renderData: { noParametersRequired: string[], requiresParameters: string[] };
  emitter: EventEmitter
}) {
  return <Box flexDirection="column">
    <StaticOutput items={[renderData]} style={{ width: '100%' }}>{
      (data, idx) => <Box flexDirection='column' key={idx}>
        <Text> </Text>
        <Text bold>Additional information is required to continue import</Text>
        <Text>Some of the resources specified in the import support multiple instances. Additional information is required to identify the specific instance to import. If importing multiple instances is desired (for ex: multiple git clones) additional imports can be added in the prompt.</Text>
        {
          data.noParametersRequired.length > 0 && (<Box flexDirection='column'>
            <Text> </Text>
            <Text bold color={SUCCESS}>Resources that can be imported automatically:</Text>
            <Text color={SUCCESS}>{data.noParametersRequired.join(', ')}</Text>
          </Box>)
        }
        <Text> </Text>
        <Text bold color={WARNING}>Resources that require additional information:</Text>
        <Text color={WARNING}>{data.requiresParameters.join(', ')}</Text>
      </Box>
    }</StaticOutput>
    <Box marginTop={1}>
      <SelectInput items={[
        { label: 'Continue to prompt', value: '' },
      ]} onSelect={() => emitter.emit(RenderEvent.PROMPT_RESULT, true)}/>
    </Box>
  </Box>
  
}
