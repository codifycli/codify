import type { UsageAllowance } from '../prompt/agent-api.js';

/** What failed: resources of an apply or destroy, or the shell check before any command */
export type DiagnoseKind = 'resources' | 'shell';

/** What `Reporter.promptDiagnose` asks about */
export interface DiagnoseRequest {
  kind: DiagnoseKind;
  /** The command that failed (apply, destroy, plan, ...) */
  operation: string;
  /** Ids of the resources that failed (kind resources) */
  failed: string[];
  /** The user's diagnoses, when known (unknown: offline, or no session yet) */
  allowance?: UsageAllowance;
}

export type DiagnoseAnswer = 'never' | 'no' | 'yes';

export function diagnosePrivacyNote(request: DiagnoseRequest): string {
  return request.kind === 'shell'
    ? 'Sends the error and what your shell printed on startup to the Codify agent'
    : 'Sends the errors and the last lines of output to the Codify agent (secrets hidden)';
}

export function diagnoseQuestion(request: DiagnoseRequest): string {
  if (request.kind === 'shell') return 'Diagnose the shell error with AI?';

  const count = request.failed.length;
  return count === 1
    ? `Diagnose ${request.failed[0]} with AI?`
    : `Diagnose the ${count} failed resources with AI?`;
}

/** "4 of 5 free diagnoses left this month", or undefined when unlimited or unknown */
export function allowanceText(allowance?: UsageAllowance): string | undefined {
  if (!allowance || allowance.limit === null || allowance.remaining === null) return undefined;
  const period = allowance.period === 'month' ? ' this month' : allowance.period === 'week' ? ' this week' : '';
  return `${allowance.remaining} of ${allowance.limit} free ${allowance.limit === 1 ? 'diagnosis' : 'diagnoses'} left${period}`;
}
