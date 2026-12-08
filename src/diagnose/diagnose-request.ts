import type { UsageAllowance } from '../prompt/agent-api.js';
import type { DiagnoseOperation } from './diagnose-context.js';

/** What `Reporter.promptDiagnose` asks about */
export interface DiagnoseRequest {
  operation: DiagnoseOperation;
  /** Ids of the resources that failed */
  failed: string[];
  /** The user's diagnoses, when known (unknown: offline, or no session yet) */
  allowance?: UsageAllowance;
}

export type DiagnoseAnswer = 'never' | 'no' | 'yes';

export const DIAGNOSE_PRIVACY_NOTE = 'Sends the errors and the last lines of output to the Codify agent (secrets hidden)';

export function diagnoseQuestion(request: DiagnoseRequest): string {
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
