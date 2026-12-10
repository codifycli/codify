import { chalk } from '../ui/palette.js';

import type { ShellValidationError } from '../common/errors.js';
import type { ApplyResult } from '../entities/apply-result.js';
import type { Plan } from '../entities/plan.js';
import type { PluginManager } from '../plugins/plugin-manager.js';
import type { Reporter } from '../ui/reporters/reporter.js';

import { config } from '../config.js';
import { PromptOrchestrator } from '../orchestrators/prompt.js';
import { AgentApi, type UsageAllowance } from '../prompt/agent-api.js';
import { PromptAuth } from '../prompt/auth.js';
import { ToolHost } from '../prompt/tool-host.js';
import { telemetry } from '../telemetry/telemetry.js';
import { CODIFY_SHELL_ENV } from '../utils/shell-env.js';
import {
  buildDiagnoseMessage,
  buildShellDiagnoseMessage,
  type DiagnoseOperation,
  diagnoseSummary,
  shellDiagnoseSummary,
} from './diagnose-context.js';
import type { DiagnoseKind } from './diagnose-request.js';
import { DiagnoseSettings } from './diagnose-settings.js';

export interface DiagnoseOfferArgs {
  operation: DiagnoseOperation;
  plan?: Plan;
  pluginManager?: PluginManager;
  reporter: Reporter;
  result: ApplyResult;
}

interface Offer {
  failed: string[];
  kind: DiagnoseKind;
  /** Built only when the user says yes */
  message: () => string;
  operation: string;
  pluginManager?: PluginManager;
  reporter: Reporter;
  summary: string;
}

/**
 * Offers to diagnose a failure with the Codify agent (`codify prompt` in diagnose mode, with what failed as the first
 * message): after an apply or destroy with failures, and when the shell check stops a command. Only in a terminal with
 * the Default reporter. Resolves true when a diagnosis ran.
 */
export const DiagnoseOffer = {
  async run(args: DiagnoseOfferArgs): Promise<boolean> {
    const { operation, plan, pluginManager, reporter, result } = args;
    const { errors } = result;
    if (errors.length === 0) return false;

    return offer({
      failed: errors.map((e) => e.resourceType),
      kind: 'resources',
      message: () => buildDiagnoseMessage({ errors, operation, plan }),
      operation,
      pluginManager,
      reporter,
      summary: diagnoseSummary(errors, operation),
    });
  },

  /** The shell check (ShellUtils.validateShell) failed before `codify <command>` could start */
  async runForShellError(error: ShellValidationError, command: string, reporter: Reporter): Promise<boolean> {
    return offer({
      failed: [],
      kind: 'shell',
      message: () => buildShellDiagnoseMessage({ command, error, shellEnv: CODIFY_SHELL_ENV }),
      operation: command,
      reporter,
      summary: shellDiagnoseSummary(command),
    });
  },
};

async function offer(args: Offer): Promise<boolean> {
  const { failed, kind, operation, pluginManager, reporter } = args;
  if (!reporter.promptDiagnose || !reporter.release) return false;
  if (!process.stdin.isTTY || !process.stdout.isTTY || process.env.CI) return false;
  if (await DiagnoseSettings.isDisabled()) return false;

  const auth = await PromptAuth.existing().catch(() => undefined);
  const allowance = auth ? await fetchAllowance(new AgentApi(auth)) : undefined;
  const track = (answer: 'limit' | 'never' | 'no' | 'yes') =>
    telemetry.track('diagnose_offered', { answer, failed: failed.length, kind, operation });

  if (allowance?.remaining === 0) {
    track('limit');
    await reporter.hide();
    console.log(chalk.dim(limitHint(allowance, auth?.isAnonymous ?? true)));
    return false;
  }

  const answer = await reporter.promptDiagnose({ allowance, failed, kind, operation });
  if (answer === null) return false;
  track(answer);

  if (answer === 'never') {
    await DiagnoseSettings.disable();
    console.log(chalk.dim('AI diagnoses turned off. To turn them back on, delete ~/.codify/diagnose.json.'));
    return false;
  }

  if (answer === 'no') return false;

  // The chat takes over the terminal: stop the plugins and the command's UI first
  pluginManager?.dispose();
  await reporter.release();

  const host = new ToolHost();
  const startedAt = performance.now();
  try {
    await PromptOrchestrator.run({
      auth: auth ?? await PromptAuth.get(),
      mode: 'diagnose',
      prompt: args.message(),
      promptSummary: args.summary,
    }, host);
  } finally {
    host.reporter.dispose();
    const { stats } = host;
    telemetry.track('prompt_session_completed', {
      applies: stats.applies,
      applies_failed: stats.appliesFailed,
      diagnose: true,
      duration_ms: Math.round(performance.now() - startedAt),
      plans: stats.plans,
      turns: stats.turns,
    });
  }

  return true;
}

async function fetchAllowance(api: AgentApi): Promise<undefined | UsageAllowance> {
  try {
    return (await api.getUsage()).diagnoses;
  } catch {
    // Offline or the server is busy: offer it anyway, the server checks the allowance
    return undefined;
  }
}

export function limitHint(allowance: UsageAllowance, isAnonymous: boolean): string {
  if (isAnonymous) {
    return `You've used your ${allowance.limit} free AI diagnoses. Run \`codify login\` for ${allowance.limit} more every month.`;
  }

  return allowance.period === 'month'
    ? `You've used this month's ${allowance.limit} free AI diagnoses. Upgrade your plan at ${config.dashboardUrl} for more.`
    : `You've used your ${allowance.limit} free AI diagnoses.`;
}
