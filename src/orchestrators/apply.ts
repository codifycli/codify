import { ResolvedParameter } from '../common/resolve-missing-parameters.js';
import { ApplyResult } from '../entities/apply-result.js';
import { Plan } from '../entities/plan.js';
import { ProcessName, ctx } from '../events/context.js';
import { type Notice, NoticeEvaluator } from '../notices/notice-evaluator.js';
import { PluginManager } from '../plugins/plugin-manager.js';
import { DefaultReporter } from '../ui/reporters/default-reporter.js';
import { Reporter } from '../ui/reporters/reporter.js';
import { SleepInhibitor } from '../utils/sleep-inhibitor.js';
import { VerbosityLevel } from '../utils/verbosity-level.js';
import { PlanOrchestrator } from './plan.js';
import { RunStats } from '../telemetry/run-stats.js';
import { templateUsage } from '../templates/template-usage.js';
import type { TargetKind } from '../parser/resolver.js';
import type { BrowseKind } from '../browse/browser.js';
import type { ResolvedVariable } from '../variables/variable-resolver.js';
import { checkClock } from '../utils/clock-check.js';
import { OsUtils } from '../utils/os-utils.js';
import type { RunRecorder } from '../runs/last-run.js';
import { RebootResume, rebootMessage } from '../utils/reboot-resume.js';

export interface ApplyArgs {
  path?: string;
  // codify install: resource types and templates. Used instead of path.
  targets?: string[];
  // --resource / --template: how every target is read. Detected otherwise.
  targetKind?: TargetKind;
  secure?: boolean;
  verbosityLevel?: number;
  noProgress?: boolean;
  autoApprove?: boolean;
  // Also approve commands (actions) that come from templates (--auto-approve-all)
  autoApproveAll?: boolean;
  allowSleep?: boolean;
  presetParameterValues?: ResolvedParameter[];
  // Values for variables (--var). Used instead of asking.
  variableValues?: ResolvedVariable[];
  // Offer the answers of previous runs as defaults and remember the answers (interactive only)
  rememberAnswers?: boolean;
  // The dashboard document being run and the saved secrets approved on the dashboard (codify connect)
  documentId?: string;
  approvedSecrets?: string[];
  // False for configs written by the Codify agent: they can't use saved variables or secrets
  allowSavedValues?: boolean;
  // Instead of failing (interactive only): an install target that isn't found opens the browser, no codify file in the
  // current directory lets the user pick one of their setups
  offerBrowser?: boolean;
  // Open the browser right away (codify browse, codify install without arguments)
  browse?: { kinds: BrowseKind[]; query?: string };
  // Saves the run for `codify retry` (the commands, not the chat)
  recorder?: RunRecorder;
}

export type ApplyOutcome =
  | { pluginManager: PluginManager; plan: Plan; result: ApplyResult; status: 'applied'; }
  // Notices with show: always. Shown by the caller (after its own "no changes" message).
  | { notices: Notice[]; pluginManager: PluginManager; plan: Plan; status: 'no-changes'; }
  | { pluginManager: PluginManager; plan: Plan; status: 'declined'; };

export const ApplyOrchestrator = {
  /**
   * Plan, ask for confirmation, then apply. Returns instead of exiting so that long-lived callers (`codify prompt`)
   * can continue; the `apply` command maps the outcome to exit codes. Plugin processes are left running: callers
   * that don't exit should call `outcome.pluginManager.dispose()`.
   */
  async run(args: ApplyArgs, reporter: Reporter): Promise<ApplyOutcome> {
    // Run by hand: the terminal scheduled for after a restart (a reboot request of the last run) isn't needed anymore
    if (OsUtils.isWindows()) RebootResume.cancel();

    // A clock that is behind makes package installs fail: say so (and offer time sync) before planning
    await checkClock(reporter, { autoApprove: args.autoApprove || args.autoApproveAll });

    // Registry templates loaded while planning are recorded here; their apply result is reported at the end.
    templateUsage.reset();
    const planResult = await PlanOrchestrator.run({
      ...args,
      autoApproveTemplateCommands: args.autoApproveAll,
    }, reporter);

    // Short circuit if every change is NOOP
    if (planResult.plan.isEmpty()) {
      // Everything in the templates is already on the machine: that counts as a successful apply
      await reportTemplateResult(true);
      return {
        status: 'no-changes',
        plan: planResult.plan,
        pluginManager: planResult.pluginManager,
        notices: NoticeEvaluator.forApply(planResult.project),
      };
    }

    if (!args.autoApprove && !args.autoApproveAll) {
      const changes = planResult.plan.filterNoopResources().resources.length;
      const confirm = await reporter.promptConfirmation(`Apply ${changes} ${changes === 1 ? 'change' : 'changes'}?`)
      if (!confirm) {
        return { status: 'declined', plan: planResult.plan, pluginManager: planResult.pluginManager };
      }
    }

    const { plan, pluginManager, project } = planResult;
    const filteredPlan = plan.filterNoopResources()

    const inhibitor = args.allowSleep ? null : SleepInhibitor.start();
    if (inhibitor && reporter instanceof DefaultReporter) {
      reporter.setSleepPrevented(true);
    }

    let succeeded = false;
    try {
      if (!args.noProgress) ctx.processStarted(ProcessName.APPLY);
      if (!args.noProgress) await reporter.displayProgress();

      args.recorder?.started();
      const applyResult = await pluginManager.apply(project, filteredPlan, { autoApprove: args.autoApprove || args.autoApproveAll });
      args.recorder?.finished(applyResult);
      succeeded = applyResult.errors.length === 0;
      if (applyResult.reboot) {
        applyResult.notes.push({ message: rebootMessage(applyResult.reboot), resourceType: applyResult.reboot.resourceType });
      }

      if (!args.noProgress) ctx.processFinished(ProcessName.APPLY);

      RunStats.recordApplyResult(filteredPlan, applyResult, pluginManager);
      applyResult.notices = NoticeEvaluator.forApply(project, applyResult);
      await reporter.displayApplyComplete(applyResult);
      if (applyResult.reboot) {
        await offerResumeAfterReboot(reporter, args.autoApprove || args.autoApproveAll);
      }

      return { status: 'applied', plan, result: applyResult, pluginManager };
    } finally {
      await reportTemplateResult(succeeded);
      inhibitor?.stop();
    }

  },
};

/**
 * Windows: a resource asked for a restart (ex: installing WSL). With the user's agreement, a terminal opens at the next
 * login with the same command in the same directory (a RunOnce value, removed when they run it by hand first). The next
 * run plans the rest again: the resource that asked is planned again too (WSL's distro doesn't exist yet).
 */
async function offerResumeAfterReboot(reporter: Reporter, autoApprove?: boolean): Promise<void> {
  if (!OsUtils.isWindows() || autoApprove) {
    return;
  }

  const agreed = await reporter.promptConfirmation('Open Codify here again after the restart to apply the rest?');
  if (agreed && !RebootResume.schedule()) {
    await reporter.displayMessage('Codify couldn\'t schedule it: run codify resume after the restart.');
  }
}

/** Tells the registry how applying its templates went (see TemplateUsage). Nothing is sent without templates. */
async function reportTemplateResult(succeeded: boolean): Promise<void> {
  const templates = templateUsage.list();
  if (templates.length === 0) return;
  await templateUsage.report('apply_started', templates);
  await templateUsage.report(succeeded ? 'apply_succeeded' : 'apply_failed', templates);
}
