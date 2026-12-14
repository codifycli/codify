import { BaseCommand } from '../common/base-command.js';
import { EditOrchestrator } from '../orchestrators/edit.js';

export default class Edit extends BaseCommand {
  static summary = 'Open the Codify desktop app or dashboard.';

  static description = `Opens the Codify desktop app. When it isn't installed, Codify offers to download it, or opens the Codify dashboard in your browser instead, connected to this machine and at your default setup when you are logged in.

For more information, visit: https://codifycli.com/docs/commands/edit`;

  static flags = {}

  static examples = [
    '<%= config.bin %> <%= command.id %>',
  ]

  public async run(): Promise<void> {
    const { flags } = await this.parse(Edit);
    const rootCommand = this.config.options.root;

    await EditOrchestrator.run(rootCommand, this.reporter);

    await this.trackCompleted('success');
    process.exit(0);
  }
}
