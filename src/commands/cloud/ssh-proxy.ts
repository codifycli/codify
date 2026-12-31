import { Args, Command } from '@oclif/core';
import { WebSocket } from 'undici';

import { SSH_TOKEN_ENV, sshWebsocketUrl } from '../../cloud/ssh.js';

// ssh's ProxyCommand for `codify cloud ssh`: carries the SSH connection over the machine's /ssh websocket. stdout is the
// connection, so nothing else may be printed there (not a plain Command for that reason: no telemetry, no notices).
export default class CloudSshProxy extends Command {
  static hidden = true;

  static summary = 'Carry an SSH connection over a cloud test machine\'s URL (ssh\'s ProxyCommand).';

  static args = {
    url: Args.string({ description: 'The machine\'s https URL.', required: true }),
  };

  public async run(): Promise<void> {
    const { args } = await this.parse(CloudSshProxy);
    const token = process.env[SSH_TOKEN_ENV];
    if (!token) {
      process.stderr.write(`codify cloud ssh-proxy: ${SSH_TOKEN_ENV} isn't set. Use \`codify cloud ssh <test id>\`.\n`);
      process.exit(1);
    }

    // undici's WebSocket takes headers and goes through HTTP(S)_PROXY like the CLI's fetch
    const ws = new WebSocket(sshWebsocketUrl(args.url), { headers: { Authorization: `Bearer ${token}` } });
    ws.binaryType = 'arraybuffer';

    await new Promise<void>((resolve) => {
      ws.addEventListener('open', () => {
        process.stdin.on('data', (chunk: Buffer) => { ws.send(chunk); });
        process.stdin.on('end', () => { ws.close(); });
      });
      ws.addEventListener('message', (event) => {
        const data = event.data as ArrayBuffer | string;
        process.stdout.write(typeof data === 'string' ? data : Buffer.from(data));
      });
      ws.addEventListener('error', () => {
        process.stderr.write('codify cloud ssh-proxy: couldn\'t reach the machine. It may have been deleted.\n');
      });
      ws.addEventListener('close', () => { resolve(); });
    });

    process.exit(0);
  }
}
