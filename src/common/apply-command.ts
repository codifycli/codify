import type { BrowseKind } from '../browse/browser.js';
import type { TargetKind } from '../parser/resolver.js';

import { ApplyOrchestrator } from '../orchestrators/apply.js';
import { isAutoApproveAll } from './approval-flags.js';
import { NothingSelectedError } from './errors.js';
import { BaseCommand } from './base-command.js';
import { MissingParametersResolver } from './resolve-missing-parameters.js';
import { loadRunValues } from './variable-flags.js';

/** The flags `apply` reads (`codify template` has the same ones, without --resource / --template) */
export type ApplyFlags = {
  'allow-sleep': boolean;
  'auto-approve-all'?: boolean;
  debug?: boolean;
  path?: string;
  var?: string[];
  verbose?: boolean;
  yes: boolean;
}

/**
 * Commands that end with an apply: `codify apply`, and `codify template` / `codify resource` (apply what the user picks
 * in the browser).
 */
export abstract class ApplyCommand extends BaseCommand {
  /**
   * Applies the targets and exits.
   */
  protected async apply(args: {
    // Open the browser first and apply what the user picks (instead of targets)
    browse?: { kinds: BrowseKind[]; query?: string };
    flags: ApplyFlags;
    raw: Array<{ input: string; type: string }>;
    targetKind?: TargetKind;
    targets: string[];
  }): Promise<void> {
    const { browse, flags, raw, targetKind, targets } = args;
    const outcome = await ApplyOrchestrator.run({
      path: flags.path,
      targets,
      targetKind,
      browse,
      // A name that isn't found (or no codify file here) opens the browser (interactive only)
      offerBrowser: true,
      verbosityLevel: flags.debug || flags.verbose ? 3 : 0,
      autoApprove: flags.yes,
      autoApproveAll: isAutoApproveAll(flags, raw),
      allowSleep: flags['allow-sleep'],
      presetParameterValues: await MissingParametersResolver.loadPresetValues(),
      // Values of variables, and the document and approved secrets of runs started from the dashboard
      ...(await loadRunValues(flags)),
      rememberAnswers: true,
      // secure: flags.secure,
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
