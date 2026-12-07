import { Box, Text, useInput } from 'ink';
import { StaticOutput } from '../static-output.js';
import EventEmitter from 'node:events';
import React from 'react';

import { RenderEvent } from '../../reporters/reporter.js';
import { KeyHints } from '../../theme.js';

// "Codify" in the cfonts `tiny` font, colored left to right with the logo's gradient (codify-mark.svg: deep blue,
// sky blue, teal, mint).
const LOGO_LINES = [
  ' █▀▀ █▀█ █▀▄ █ █▀▀ █▄█',
  ' █▄▄ █▄█ █▄▀ █ █▀   █ ',
];

const LOGO_COLORS = [
  '#2b668b', '#33739b', '#3a7faa', '#428cba', '#4998c9', '#51a5d9', '#59b1e8', '#58bcee', '#55c5ee', '#51ceef', '#4ed8f0',
  '#4ae1f1', '#4ce7ee', '#55e8e8', '#5ee9e2', '#67eadc', '#70ecd6', '#79edd0', '#82eec9', '#8befc3', '#94f1bd', '#9df2b7',
];

function Logo() {
  // cfonts surrounds the text with two empty lines
  return <Text>{'\n\n'}{LOGO_LINES.map((line, lineIdx) => (
    <React.Fragment key={lineIdx}>
      {[...line].map((char, idx) => <Text color={LOGO_COLORS[idx]} key={idx}>{char}</Text>)}
      {'\n'}
    </React.Fragment>
  ))}{'\n'}</Text>;
}

export function InitBanner(props: { emitter: EventEmitter }) {
  useInput((_, key) => {
    if (key.return) {
      props.emitter.emit(RenderEvent.PROMPT_RESULT);
    }
  });

  return <Box flexDirection='column'>
    <StaticOutput items={[{}]} style={{ width: '100%' }}>{
      () => <Box flexDirection='column' key='0'>
        <Logo/>
        <Text>Codify is a configuration-as-code tool that helps you setup and manage your system.</Text>
        <Text>Use this init flow to get started quickly with Codify.</Text>
        <Text> </Text>
        <Text bold>Codify will scan your system for any supported programs or settings and automatically generate configs for you.</Text>
      </Box>
    }</StaticOutput>
    <KeyHints hints={[['enter', 'continue']]} />
  </Box>
}
