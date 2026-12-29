import { Command, Flags } from '@oclif/core';

import { runElevationHelper } from '../utils/elevation-protocol.js';
import { powerShellHelperRunner } from '../utils/elevated-commands.js';

/**
 * Runs commands as administrator for the CLI on Windows (src/utils/windows-elevation.ts). Started by the CLI with
 * `Start-Process -Verb RunAs` (the UAC prompt), it connects back over the named pipe it is given, proves itself with
 * the secret, runs the commands it is sent and exits when the CLI closes the pipe.
 */
export default class ElevatedHelper extends Command {
  static hidden = true;

  static summary = 'Run administrator commands for Codify on Windows (internal).';

  static description = 'Started by Codify on Windows with one UAC prompt per run. Exits when Codify exits.';

  static flags = {
    pipe: Flags.string({ required: true }),
    secret: Flags.string({ required: true }),
  };

  async run(): Promise<void> {
    const { flags } = await this.parse(ElevatedHelper);
    await runElevationHelper(flags.pipe, flags.secret, powerShellHelperRunner);
    process.exit(0);
  }
}
