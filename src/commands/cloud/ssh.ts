import { Args } from '@oclif/core';
import { spawn } from 'node:child_process';

import { CloudSshError, ensureKey, requestSshAccess, SSH_TOKEN_ENV, sshArgs } from '../../cloud/ssh.js';
import { BaseCommand } from '../../common/base-command.js';

export default class CloudSsh extends BaseCommand {
  static summary = 'Open a shell on a cloud test machine over SSH.';

  static description = `Logs you in as the codify user of a machine started by "Test in the cloud" on the dashboard, while it is still up. The dashboard shows the command with the test's id. Uses your own ssh, with a key Codify keeps in ~/.codify/cloud-ssh.

For more information, visit: https://codifycli.com/docs/commands/cloud`;

  static args = {
    run: Args.string({ description: 'The id of the cloud test, from the dashboard.', required: true }),
  };

  static examples = [
    '<%= config.bin %> <%= command.id %> 6f1c2b9e-8f0a-4d3b-9b7e-2c1d5e4f3a21',
  ];

  public async run(): Promise<void> {
    const { args } = await this.parse(CloudSsh);

    try {
      const { privateKey, publicKey } = await ensureKey();
      const access = await requestSshAccess(args.run, publicKey);
      const ssh = spawn('ssh', sshArgs(args.run, access, privateKey, { node: process.execPath, entry: process.argv[1] }), {
        stdio: 'inherit',
        env: { ...process.env, [SSH_TOKEN_ENV]: access.token },
      });
      const code = await new Promise<number>((resolve, reject) => {
        ssh.on('error', (error) => { reject(new CloudSshError(`ssh isn't installed: ${error.message}`)); });
        ssh.on('exit', (exitCode) => { resolve(exitCode ?? 1); });
      });

      await this.trackCompleted(code === 0 ? 'success' : 'failed');
      process.exit(code);
    } catch (error) {
      if (error instanceof CloudSshError) {
        console.error(error.message);
        await this.trackCompleted('failed', error);
        process.exit(1);
      }

      throw error;
    }
  }
}
