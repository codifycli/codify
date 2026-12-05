import type { TargetKind } from '../parser/resolver.js';

import { ApplyOrchestrator } from '../orchestrators/apply.js';
import { isAutoApproveAll } from './approval-flags.js';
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

/** Commands that end with an apply: `codify apply` and `codify template` (applies the template the user picks). */
export abstract class ApplyCommand extends BaseCommand {
  /**
   * Applies the targets and exits.
   */
  protected async apply(args: {
    flags: ApplyFlags;
    raw: Array<{ input: string; type: string }>;
    targetKind?: TargetKind;
    targets: string[];
  }): Promise<void> {
    const { flags, raw, targetKind, targets } = args;
    const outcome = await ApplyOrchestrator.run({
      path: flags.path,
      targets,
      targetKind,
      // A name that isn't found (or no codify file here) opens the template browser (interactive only)
      offerTemplateBrowser: true,
      verbosityLevel: flags.debug || flags.verbose ? 3 : 0,
      autoApprove: flags.yes,
      autoApproveAll: isAutoApproveAll(flags, raw),
      allowSleep: flags['allow-sleep'],
      presetParameterValues: await MissingParametersResolver.loadPresetValues(),
      // Values of variables, and the document and approved secrets of runs started from the dashboard
      ...(await loadRunValues(flags)),
      rememberAnswers: true,
      // secure: flags.secure,
    }, this.reporter);

    if (outcome.status === 'no-changes') {
      console.log('No changes necessary. Exiting');
      if (outcome.notices.length > 0) {
        await this.reporter.displayNotices(outcome.notices);
      }
    }

    const isFailed = outcome.status === 'applied' && outcome.result.isPartialFailure();
    await this.trackCompleted(
      isFailed ? 'failed' : outcome.status === 'declined' ? 'cancelled' : outcome.status === 'no-changes' ? 'no_changes' : 'success'
    );
    process.exit(isFailed ? 1 : 0);
  }
}
