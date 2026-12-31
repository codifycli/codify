import { Flags } from '@oclif/core';

import { BaseCommand } from '../common/base-command.js';
import { DEFAULT_PORT } from '../connect/headless.js';
import { ConnectOrchestrator } from '../orchestrators/connect.js';

export default class Connect extends BaseCommand {
  static summary = 'Let the Codify dashboard run commands on this machine.';

  static description = `Starts a local server and opens the Codify dashboard in your browser, connected to it. The dashboard can then run commands such as apply and destroy on this machine. Keep it running while you use the dashboard.

For more information, visit: https://codifycli.com/docs/commands/connect`;

  static flags = {
    headless: Flags.boolean({
      description: 'Run without a browser or prompts, for another program (the Codify desktop app). The secret comes from CODIFY_CONNECT_SECRET, and a JSON line on stdout says when it is ready ({"event":"ready","port":...}).',
      hidden: true,
    }),
    port: Flags.integer({
      description: 'Port to listen on with --headless. 0 picks a free one.',
      dependsOn: ['headless'],
      hidden: true,
      min: 0,
    }),
    detached: Flags.boolean({
      description: 'With --headless, keep running when stdin closes, for a service manager (cloud test machines).',
      dependsOn: ['headless'],
      exclusive: ['parent-pid'],
      hidden: true,
    }),
    'parent-pid': Flags.integer({
      description: 'With --headless, exit when this process exits. Closing stdin also stops the server.',
      dependsOn: ['headless'],
      hidden: true,
    }),
  }

  static examples = [
    '<%= config.bin %> <%= command.id %>',
  ]

  public async run(): Promise<void> {
    const { flags } = await this.parse(Connect)
    const rootCommand = this.config.options.root;

    const headless = flags.headless
      ? { detached: flags.detached, port: flags.port ?? DEFAULT_PORT, parentPid: flags['parent-pid'] }
      : undefined;

    await ConnectOrchestrator.run(rootCommand, this.reporter, true, undefined, headless);
  }
}
