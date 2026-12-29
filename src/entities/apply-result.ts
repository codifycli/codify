import { ResourceOperation, type ResourceTarget } from '@codifycli/schemas';

import { PluginError } from '../common/errors.js';
import { type Notice } from '../notices/notice-evaluator.js';
import { ApplyNote } from './apply-note.js';
import { ResourcePlan } from './plan.js';

export interface ApplyResultEntry {
  // The resource's key: its id, prefixed with its target on Windows (windows:git)
  id: string;
  // Where it was applied (Windows hosts only)
  target?: ResourceTarget;
  operation: ResourceOperation;
  status: 'success' | 'failed' | 'skipped';
  error?: PluginError;
  /** How long the apply of the resource took (not set for skipped resources) */
  durationMs?: number;
}

export interface ApplyResult {
  entries: ApplyResultEntry[];
  errors: PluginError[];
  notes: ApplyNote[];
  // Notices of the config to show after the apply (see NoticeEvaluator). Set by the ApplyOrchestrator.
  notices: Notice[];
  /** How long the whole apply took */
  durationMs?: number;
  /** A resource asked for a restart: the apply stopped after it (PluginManager.apply) */
  reboot?: { notApplied: string[]; reason?: string; resourceKey: string; resourceType?: string };

  isPartialFailure(): boolean;
}

export function createApplyResult(
  succeededPlans: ResourcePlan[],
  failedErrors: PluginError[],
  skippedIds: Set<string>,
  notes: ApplyNote[] = [],
  timing: { durations?: Map<string, number>; totalMs?: number } = {},
): ApplyResult {
  const { durations, totalMs } = timing;
  const entries: ApplyResultEntry[] = [
    ...succeededPlans.map((p) => ({
      id: p.key,
      ...(p.target && { target: p.target }),
      operation: p.operation,
      status: 'success' as const,
      durationMs: durations?.get(p.key),
    })),
    ...failedErrors.map((e) => ({
      id: e.resourceType,
      operation: ResourceOperation.NOOP,
      status: 'failed' as const,
      error: e,
      durationMs: durations?.get(e.resourceType),
    })),
    ...[...skippedIds].map((id) => ({
      id,
      operation: ResourceOperation.NOOP,
      status: 'skipped' as const,
    })),
  ];

  return {
    entries,
    errors: failedErrors,
    notes,
    notices: [],
    durationMs: totalMs,
    isPartialFailure() {
      return failedErrors.length > 0;
    },
  };
}
