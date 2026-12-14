import { Args, Flags } from '@oclif/core';

import { BaseCommand } from '../common/base-command.js';
import { PromptOrchestrator } from '../orchestrators/prompt.js';
import { ToolHost } from '../prompt/tool-host.js';
import { telemetry } from '../telemetry/telemetry.js';
import { Reporter } from '../ui/reporters/reporter.js';

export default class Prompt extends BaseCommand {
  static summary = 'Chat with the Codify agent in your terminal.';

  static description = `Describe what you want ("upgrade node to the latest LTS", "set up a python data science environment") and the agent writes a Codify config for it, plans it on this machine and asks you before applying anything. It can also run read-only commands to look into a problem. Anything that could change your system, and every command that needs sudo, waits for your approval.

The agent's configurations are stored in ~/.codify/sessions, and your project files are not modified. Running codify without a command starts the chat.

For more information, visit: https://codifycli.com/docs/commands/prompt`;

  static strict = false;

  static args = {
    prompt: Args.string({ description: 'Start the conversation with this message' }),
  }

  static flags = {
    resume: Flags.boolean({ char: 'r', description: 'Continue a previous conversation.', default: false }),
  }

  static examples = [
    '<%= config.bin %>',
    '<%= config.bin %> <%= command.id %> "upgrade node to the latest LTS"',
    '<%= config.bin %> <%= command.id %> --resume',
  ]

  private host!: ToolHost;

  protected createReporter(): Reporter {
    this.host = new ToolHost();
    return this.host.reporter;
  }

  public async run(): Promise<void> {
    const { argv, flags } = await this.parse(Prompt);
    const prompt = (argv as string[]).join(' ').trim();

    const startedAt = performance.now();
    await PromptOrchestrator.run({ resume: flags.resume, prompt: prompt || undefined }, this.host);

    const { stats } = this.host;
    telemetry.track('prompt_session_completed', {
      applies: stats.applies,
      applies_failed: stats.appliesFailed,
      duration_ms: Math.round(performance.now() - startedAt),
      plans: stats.plans,
      resumed: flags.resume,
      turns: stats.turns,
    });
    await this.trackCompleted('success');
    process.exit(0);
  }
}
