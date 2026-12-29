// A plugin for the relay test: answers every request with `<cmd>_Response` and the data it got, writes to stdout
process.stdout.write('echo plugin started\n');
process.on('message', (message) => {
  process.send({ cmd: `${message.cmd}_Response`, data: message.data, requestId: message.requestId, status: 'success' });
});
