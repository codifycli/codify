import { PluginError } from '../common/errors.js';
import { ResourcePlan } from '../entities/plan.js';
import { cleanCommandLog } from '../utils/command-log.js';
import { prettyFormatResourcePlan } from './plan-pretty-printer.js';

export function formatApplyValidationError(error: PluginError): string {
  const plan = new ResourcePlan((error.errorData.data as any).plan);
  const logs = cleanCommandLog((error.errorData.data as any).logs ?? []);
  return [
    `Apply validation failed: resource "${plan.id}" did not reach its desired state.`,
    'Changes still needed:',
    prettyFormatResourcePlan(plan),
    ...(logs.length > 0 ? ['', 'Apply output:', logs.join('\n')] : []),
  ].join('\n');
}
