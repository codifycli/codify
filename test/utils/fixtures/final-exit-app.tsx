// Renders an Ink app that keeps re-rendering, with an exit message registered by onFinalExit (or a plain 'exit'
// listener with `plain`), then ends with process.exit() while mounted, process.exit() after unmounting, or naturally.
import { Box, Text, render } from 'ink';
import React, { useEffect, useState } from 'react';

import { onFinalExit } from '../../../src/utils/on-final-exit.js';

const [mode, ending] = process.argv.slice(2);
const message = () => process.stderr.write('\nEXIT MESSAGE\n');
if (mode === 'plain') {
  process.once('exit', message);
} else {
  onFinalExit(message);
}

function App() {
  const [n, setN] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setN((x) => x + 1), 20);
    return () => clearInterval(timer);
  }, []);
  return (
    <Box flexDirection="column">
      <Text>render {n}</Text>
      <Text>line 2</Text>
      <Text>line 3</Text>
    </Box>
  );
}

const app = render(<App />);
setTimeout(() => {
  if (ending === 'unmount') {
    app.unmount();
    setTimeout(() => process.exit(0), 50);
  } else if (ending === 'natural') {
    app.unmount();
  } else {
    process.exit(0);
  }
}, 210);
