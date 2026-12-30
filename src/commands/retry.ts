import { Command } from '@oclif/core';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';

import { type LastRun, LastRunStore } from '../runs/last-run.js';
import { chalk } from '../ui/palette.js';
import { formatDuration } from '../utils/duration.js';

export default class Retry extends Command {
  // Flags after `retry` are added to the run (ex: codify retry -y)
  static strict = false;
  static aliases = ['resume'];
  static summary = 'Run the last apply, install, uninstall or destroy again.';
  static description = `Runs the last apply, install, uninstall or destroy again, in the folder it ran in. Use it when resources failed, after a restart a resource asked for (installing WSL on Windows), or when the run was stopped before the end. Codify plans everything again: what was already applied is left alone, and what failed, was skipped or wasn't reached yet is applied. You approve the plan as usual.

Flags after retry are added to the command (ex: codify retry -y). A sudo password passed with -S isn't saved, so you're asked for it again. Variables are asked again, with your last answers filled in.

For more information, visit: https://codifycli.com/docs/commands/retry`;

  static examples = [
    '<%= config.bin %> <%= command.id %>',
    '<%= config.bin %> resume',
    '<%= config.bin %> <%= command.id %> -y',
  ];

  public async run(): Promise<void> {
    const { argv } = await this.parse(Retry);
    const run = LastRunStore.read();
    if (!run) {
      console.log('Nothing to retry: Codify runs apply, install, uninstall and destroy again once one of them has run.');
      process.exit(0);
    }

    if (!existsSync(run.cwd)) {
      console.error(`The folder the last run used is gone: ${run.cwd}`);
      process.exit(1);
    }

    console.log(describe(run));
    if (run.status === 'succeeded') {
      console.log(chalk.dim('It finished without errors: running it again only applies what changed since.'));
    }

    console.log('');
    const extra = argv as string[];
    // The same node and entry script as this process: works for installed CLIs, the launcher on Windows and from source
    const child = spawn(process.execPath, [...process.execArgv, process.argv[1], ...run.argv, ...extra], {
      cwd: run.cwd,
      env: { ...process.env, ...run.env },
      stdio: 'inherit',
    });
    const code = await new Promise<number>((resolve) => {
      child.on('exit', (exitCode, signal) => resolve(exitCode ?? (signal ? 1 : 0)));
      child.on('error', () => resolve(1));
    });
    process.exit(code);
  }
}

/** One line on what is run again: the command, when, and what is left */
export function describe(run: LastRun, now = Date.now()): string {
  const command = `codify ${run.argv.join(' ')}`.trim();
  const ago = formatAgo(now - Date.parse(run.finishedAt ?? run.startedAt));
  const left = run.status === 'reboot'
    ? `${run.reboot?.resourceType ?? 'a resource'} asked for a restart, ${count(run.notApplied.length, 'resource')} not applied yet`
    : run.status === 'failed'
      ? `${count(run.failed.length, 'resource')} failed (${run.failed.join(', ')})${run.notApplied.length > 0 ? `, ${run.notApplied.length} skipped` : ''}`
      : run.status === 'running'
        ? 'it stopped before the end'
        : 'it succeeded';
  const verb = run.status === 'reboot' || run.status === 'running' ? 'Resuming' : 'Retrying';
  return `${verb} ${chalk.bold(command)}${run.env.CODIFY_BETA ? ' with the beta plugins' : ''}, run ${ago}: ${left}.`;
}

function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

function formatAgo(ms: number): string {
  if (!Number.isFinite(ms) || ms < 60_000) return 'less than a minute ago';
  return `${formatDuration(ms)} ago`;
}
