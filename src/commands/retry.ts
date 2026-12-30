import { Command } from '@oclif/core';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';

import { MissingParametersResolver, PARAMETER_VALUES_FILE_ENV } from '../common/resolve-missing-parameters.js';
import { type LastRun, LastRunStore, RETRY_FLAGS_ENV } from '../runs/last-run.js';
import { chalk } from '../ui/palette.js';
import { formatDuration } from '../utils/duration.js';

export default class Retry extends Command {
  // Flags after `retry` are added to the run (ex: codify retry -y)
  static strict = false;
  static aliases = ['resume'];
  static summary = 'Run the last apply, install, uninstall or destroy again.';
  static description = `Runs the last apply, install, uninstall or destroy again, in the folder it ran in. Use it when resources failed, after a restart a resource asked for (installing WSL on Windows), or when the run was stopped before the end. Codify plans everything again: what was already applied is left alone, and what failed, was skipped or wasn't reached yet is applied. You approve the plan as usual.

Flags after retry are added to the command, for that retry only (ex: codify retry -y). A sudo password passed with -S isn't saved, so you're asked for it again. Variables are asked again, with your last answers filled in when you gave them in the terminal. A run started from the dashboard works too: it uses the setup as it was then.

For more information, visit: https://codifycli.com/docs/commands/retry`;

  static examples = [
    '<%= config.bin %> <%= command.id %>',
    '<%= config.bin %> resume',
    '<%= config.bin %> <%= command.id %> -y',
  ];

  public async run(): Promise<void> {
    // Not parsed: the flags are the ones of the command that is run again (oclif refuses flags it doesn't know)
    const extra = this.argv;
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
    // The document of a run from the dashboard: its secrets.file.* are resolved again (and approved here)
    const values = run.documentId
      ? await MissingParametersResolver.writeValuesToTempDir([], [], { documentId: run.documentId })
      : undefined;
    // The same node and entry script as this process: works for installed CLIs, the launcher on Windows and from source
    const child = spawn(process.execPath, [...process.execArgv, process.argv[1], ...run.argv, ...extra], {
      cwd: run.cwd,
      env: {
        ...process.env, ...run.env, [RETRY_FLAGS_ENV]: String(extra.length),
        ...(values && { [PARAMETER_VALUES_FILE_ENV]: values.file }),
      },
      stdio: 'inherit',
    });
    const code = await new Promise<number>((resolve) => {
      child.on('exit', (exitCode, signal) => resolve(exitCode ?? (signal ? 1 : 0)));
      child.on('error', () => resolve(1));
    });
    if (values) await rm(values.dir, { force: true, recursive: true });
    process.exit(code);
  }
}

/** One line on what is run again: the command, when, and what is left */
export function describe(run: LastRun, now = Date.now()): string {
  const isDashboardSetup = run.argv.includes(LastRunStore.setupFile() ?? '');
  // The path of the copy says nothing to the user
  const command = isDashboardSetup ? `codify ${run.argv[0]}` : `codify ${run.argv.join(' ')}`.trim();
  const ago = formatAgo(now - Date.parse(run.finishedAt ?? run.startedAt));
  const left = run.status === 'reboot'
    ? `${run.reboot?.resourceType ?? 'a resource'} asked for a restart, ${count(run.notApplied.length, 'resource')} not applied yet`
    : run.status === 'failed'
      ? `${count(run.failed.length, 'resource')} failed (${run.failed.join(', ')})${run.notApplied.length > 0 ? `, ${run.notApplied.length} skipped` : ''}`
      : run.status === 'running'
        ? 'it stopped before the end'
        : 'it succeeded';
  const verb = run.status === 'reboot' || run.status === 'running' ? 'Resuming' : 'Retrying';
  return `${verb} ${chalk.bold(command)}${isDashboardSetup ? ' of the setup you ran from the dashboard' : ''}${run.env.CODIFY_BETA ? ' with the beta plugins' : ''}, run ${ago}: ${left}.`;
}

function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

function formatAgo(ms: number): string {
  if (!Number.isFinite(ms) || ms < 60_000) return 'less than a minute ago';
  return `${formatDuration(ms)} ago`;
}
