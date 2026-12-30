import { Flags } from '@oclif/core';

import type { BrowseKind } from '../browse/browser.js';
import { Settings } from '../settings/settings.js';
import type { TargetKind } from '../parser/resolver.js';

import { ApplyOrchestrator } from '../orchestrators/apply.js';
import { autoApproveAllFlag, isAutoApproveAll } from './approval-flags.js';
import { NothingSelectedError } from './errors.js';
import { BaseCommand } from './base-command.js';
import { MissingParametersResolver } from './resolve-missing-parameters.js';
import { loadRunValues, varFlag } from './variable-flags.js';
import { RunRecorder } from '../runs/last-run.js';

/** The flags of every command that ends with an apply (`apply`, `install`, `browse`) */
export const applyFlags = {
  'var': varFlag,
  'sudoPassword': Flags.string({
    optional: true,
    description: 'Use this sudo password for commands that need root, instead of asking.',
    char: 'S'
  }),
  'yes': Flags.boolean({
    description: 'Approve the plan without asking. Commands from templates still ask (see --auto-approve-all).',
    char: 'y',
    default: false,
  }),
  'auto-approve-all': autoApproveAllFlag,
  'verbose': Flags.boolean({
    char: 'v',
    description: 'Show all the output of the commands Codify runs, not only the last lines.',
  }),
  'allow-sleep': Flags.boolean({
    description: 'Let the computer sleep while Codify runs. It stays awake by default (see the keep-awake setting).',
    default: false,
  }),
};

/** The flags `apply`, `install` and `browse` read */
export type ApplyFlags = {
  'allow-sleep': boolean;
  'auto-approve-all'?: boolean;
  debug?: boolean;
  var?: string[];
  verbose?: boolean;
  yes: boolean;
}

/**
 * Commands that end with an apply: `codify apply` (a codify file), `codify install` (resource types and templates) and
 * `codify browse` (install what the user picks in the browser).
 */
export abstract class ApplyCommand extends BaseCommand {
  /**
   * Applies the targets and exits.
   */
  protected async apply(args: {
    // Open the browser first and apply what the user picks (instead of targets)
    browse?: { kinds: BrowseKind[]; query?: string };
    flags: ApplyFlags;
    // codify apply: the codify file, directory or document id (the current directory when not given)
    path?: string;
    raw: Array<{ input: string; type: string }>;
    targetKind?: TargetKind;
    // codify install: the resource types and templates
    targets?: string[];
  }): Promise<void> {
    const { browse, flags, path, raw, targetKind, targets } = args;
    const outcome = await ApplyOrchestrator.run({
      path,
      targets,
      targetKind,
      browse,
      // Interactive only: an install target that isn't found opens the browser, no codify file here lets the user pick
      // one of their setups
      offerBrowser: true,
      verbosityLevel: flags.debug || flags.verbose ? 3 : 0,
      autoApprove: flags.yes,
      autoApproveAll: isAutoApproveAll(flags, raw),
      allowSleep: flags['allow-sleep'] || Settings.get('keep-awake') === 'off',
      presetParameterValues: await MissingParametersResolver.loadPresetValues(),
      // Values of variables, and the document and approved secrets of runs started from the dashboard
      ...(await loadRunValues(flags)),
      rememberAnswers: true,
      // secure: flags.secure,
      recorder: new RunRecorder(),
    }, this.reporter).catch(async (error: unknown) => {
      if (!(error instanceof NothingSelectedError)) throw error;

      await this.reporter.hide();
      console.log(error.message);
      await this.trackCompleted('cancelled');
      process.exit(0);
    });

    if (outcome.status === 'no-changes') {
      console.log('No changes necessary. Exiting');
      if (outcome.notices.length > 0) {
        await this.reporter.displayNotices(outcome.notices);
      }
    }

    const isFailed = outcome.status === 'applied' && outcome.result.isPartialFailure();
    if (isFailed) {
      const { DiagnoseOffer } = await import('../diagnose/diagnose-offer.js');
      await DiagnoseOffer.run({
        operation: 'apply', plan: outcome.plan, pluginManager: outcome.pluginManager, reporter: this.reporter, result: outcome.result,
      });
    }

    await this.trackCompleted(
      isFailed ? 'failed' : outcome.status === 'declined' ? 'cancelled' : outcome.status === 'no-changes' ? 'no_changes' : 'success'
    );
    process.exit(isFailed ? 1 : 0);
  }
}
