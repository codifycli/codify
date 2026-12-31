import { ResolvedParameter } from '../common/resolve-missing-parameters.js';
import { ApplyResult } from '../entities/apply-result.js';
import { Plan } from '../entities/plan.js';
import { ProcessName, ctx } from '../events/context.js';
import { type Notice, NoticeEvaluator } from '../notices/notice-evaluator.js';
import { PluginManager } from '../plugins/plugin-manager.js';
import { Reporter } from '../ui/reporters/reporter.js';
import { SleepInhibitor } from '../utils/sleep-inhibitor.js';
import { VerbosityLevel } from '../utils/verbosity-level.js';
import { PlanOrchestrator, type PlanOrchestratorResponse } from './plan.js';
import { RunStats } from '../telemetry/run-stats.js';
import { type DeferredTemplate, displayPath, findLocalTemplateFile } from '../templates/local-template.js';
import { templateUsage } from '../templates/template-usage.js';
import type { CodifySource, TargetKind } from '../parser/resolver.js';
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
  // Where the config comes from, already resolved (the next round of an apply). Used instead of path, targets and browse.
  source?: CodifySource;
}

export type ApplyOutcome =
  | { pluginManager: PluginManager; plan: Plan; result: ApplyResult; status: 'applied'; }
  // Notices with show: always. Shown by the caller (after its own "no changes" message).
  | { notices: Notice[]; pluginManager: PluginManager; plan: Plan; status: 'no-changes'; }
  | { pluginManager: PluginManager; plan: Plan; status: 'declined'; };

// A local include can point into a repository cloned by its own round, whose file includes another one, and so on
const MAX_ROUNDS = 5;

export const ApplyOrchestrator = {
  /**
   * Plan, ask for confirmation, then apply. Returns instead of exiting so that long-lived callers (`codify prompt`)
   * can continue; the `apply` command maps the outcome to exit codes. Plugin processes are left running: callers
   * that don't exit should call `outcome.pluginManager.dispose()`.
   *
   * Local includes (`{ "type": "template", "source": "./api" }`) whose file doesn't exist yet are applied in another
   * round: once the apply succeeded and the files are there (ex: the repository holding them was cloned), the whole
   * config is planned again, now with them, and confirmed again. What was asked in a round isn't asked again.
   */
  async run(args: ApplyArgs, reporter: Reporter): Promise<ApplyOutcome> {
    // Run by hand: the terminal scheduled for after a restart (a reboot request of the last run) isn't needed anymore
    if (OsUtils.isWindows()) RebootResume.cancel();

    // A clock that is behind makes package installs fail: say so (and offer time sync) before planning
    await checkClock(reporter, { autoApprove: args.autoApprove || args.autoApproveAll });

    let roundArgs = args;
    for (let round = 1; ; round++) {
      const { outcome, planResult } = await ApplyOrchestrator.runRound(roundArgs, reporter);
      const { deferredTemplates } = planResult.project;
      if (outcome.status !== 'applied' || outcome.result.errors.length > 0 || outcome.result.reboot || deferredTemplates.length === 0) {
        return outcome;
      }

      const ready = await readyIncludes(deferredTemplates);
      const missing = deferredTemplates.filter((d) => !ready.includes(d));
      if (missing.length > 0) {
        await reporter.displayMessage(missingIncludesMessage(missing));
      }

      if (ready.length === 0) {
        return outcome;
      }

      if (round === MAX_ROUNDS) {
        await reporter.displayMessage(`Stopped after ${MAX_ROUNDS} rounds of local files that weren't there yet. Run codify apply again to apply ${ready.map((d) => d.source).join(', ')}.`);
        return outcome;
      }

      await reporter.displayMessage(`${ready.map((d) => d.source).join(', ')} ${ready.length === 1 ? 'is' : 'are'} there now. Planning ${ready.length === 1 ? 'it' : 'them'} with the rest of the config.`);
      outcome.pluginManager.dispose();
      roundArgs = {
        ...args,
        source: planResult.project.source ?? undefined,
        // Asked in the previous rounds: not asked again
        variableValues: [...(args.variableValues ?? []), ...planResult.resolvedVariables],
        presetParameterValues: [...(args.presetParameterValues ?? []), ...planResult.resolvedParameters],
      };
    }
  },

  /** One round: plan, confirm and apply */
  async runRound(args: ApplyArgs, reporter: Reporter): Promise<{ outcome: ApplyOutcome; planResult: PlanOrchestratorResponse }> {
    // Registry templates loaded while planning are recorded here; their apply result is reported at the end.
    templateUsage.reset();
    const planResult = await PlanOrchestrator.run({
      ...args,
      autoApproveTemplateCommands: args.autoApproveAll,
    }, reporter);
    const outcome = await ApplyOrchestrator.applyPlan(args, reporter, planResult);
    return { outcome, planResult };
  },

  async applyPlan(args: ApplyArgs, reporter: Reporter, planResult: PlanOrchestratorResponse): Promise<ApplyOutcome> {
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
    if (inhibitor) {
      reporter.setSleepPrevented?.(true);
    }

    let succeeded = false;
    try {
      if (!args.noProgress) ctx.processStarted(ProcessName.APPLY);
      if (!args.noProgress) await reporter.displayProgress();

      args.recorder?.started(args.documentId);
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

/** The local includes whose codify file exists now */
async function readyIncludes(deferred: DeferredTemplate[]): Promise<DeferredTemplate[]> {
  const found = await Promise.all(deferred.map((d) => findLocalTemplateFile(d.source, d.path)));
  return deferred.filter((_, idx) => found[idx] !== undefined);
}

/** Local includes that are still missing after the apply: nothing in the config created them */
function missingIncludesMessage(missing: DeferredTemplate[]): string {
  const list = missing.map((d) => `${d.source} (${displayPath(d.path)})`).join(', ');
  const verb = missing.length === 1 ? 'is' : 'are';
  return `${list} ${verb} still not there after the apply, so ${missing.length === 1 ? 'it was' : 'they were'} skipped. Check the path, or that a resource of the config creates ${missing.length === 1 ? 'it' : 'them'} (ex: a git-repository that clones the folder).`;
}

/** Tells the registry how applying its templates went (see TemplateUsage). Nothing is sent without templates. */
async function reportTemplateResult(succeeded: boolean): Promise<void> {
  const templates = templateUsage.list();
  if (templates.length === 0) return;
  await templateUsage.report('apply_started', templates);
  await templateUsage.report(succeeded ? 'apply_succeeded' : 'apply_failed', templates);
}
