import { Args, Flags } from '@oclif/core'
import { OS } from '@codifycli/schemas';
import os from 'node:os';

import { BaseCommand, pathFlag } from '../common/base-command.js';
import { ctx } from '../events/context.js';
import { TestOrchestrator } from '../orchestrators/test.js';
import { loadRunValues, varFlag } from '../common/variable-flags.js';

export default class Test extends BaseCommand {
  static summary = 'Try a codify file in a fresh virtual machine.';

  static description = `Codify starts a fresh Tart virtual machine, opens a terminal in it and runs codify apply there with your file, so you can see what it does without touching this machine. Changes you save to the file are copied to the virtual machine, and it is deleted when you close it.

Values you enter for variables are passed to the virtual machine, so you are only asked once. Testing needs a Mac. The first time, Codify asks before it installs Tart and the virtual machine image (about 25 GB).

For more information, visit: https://codifycli.com/docs/commands/test`;

  static flags = {
    'var': varFlag,
    path: pathFlag(),
    'sudoPassword': Flags.string({
      optional: true,
      description: 'Use this sudo password for commands that need root, instead of asking.',
      char: 'S'
    }),
    'operatingSystem': Flags.string({
      options: ['macOS', 'linux'],
      optional: true,
      description: 'The OS of the virtual machine. Defaults to the OS of this machine.',
    }),
  }

  static args = {
    file: Args.string({ description: 'A codify file or folder' }),
  }

  static examples = [
    '<%= config.bin %> <%= command.id %>',
    '<%= config.bin %> <%= command.id %> ./my-setup.codify.jsonc',
    '<%= config.bin %> <%= command.id %> --operatingSystem linux',
    '<%= config.bin %> <%= command.id %> -S <sudo password>',
  ]

  async init(): Promise<void> {
    console.log('Running Codify test...')
    return super.init();
  }

  public async run(): Promise<void> {
    const { flags, args } = await this.parse(Test)

    if (flags.path && args.file) {
      throw new Error('Cannot specify both --path and path argument');
    }

    const hostSystem = os.platform() === 'darwin' ? OS.Darwin : OS.Linux;
    const osFlag = flags.operatingSystem === 'macOS' ? OS.Darwin :
      flags.operatingSystem === 'linux' ? OS.Linux : hostSystem;

    await TestOrchestrator.run({
      // Values of variables, and the document and approved secrets of runs started from the dashboard
      ...(await loadRunValues(flags)),
      path: flags.path ?? args.file,
      verbosityLevel: flags.debug ? 3 : 0,
      vmOs: osFlag,
      // secure: flags.secure,
    }, this.reporter);

    await this.trackCompleted('success');
    process.exit(0);
  }
}
