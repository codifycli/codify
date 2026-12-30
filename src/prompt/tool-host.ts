import type { CommandRequestData } from '@codifycli/schemas';
import type { ReactNode } from 'react';

import { DefaultReporter } from '../ui/reporters/default-reporter.js';
import { codifyApplyTool, codifyPlanTool } from './tools/codify-tools.js';
import { type ChangeRequest, DocumentTools, type SaveDocumentArgs } from './tools/document-tools.js';
import { InspectTool } from './tools/inspect-tool.js';
import { listDirectoryTool, readFileTool, searchFilesTool } from './tools/fs-tools.js';
import { scanProjectTool } from './tools/project-scan.js';
import { runCommandTool } from './tools/run-command.js';
import { changePreview } from './ui/change-preview.js';

/** Minimal observable value for useSyncExternalStore */
export class Store<T> {
  private listeners = new Set<() => void>();

  constructor(private value: T) {}

  get = (): T => this.value;

  set(value: T): void {
    this.value = value;
    for (const listener of this.listeners) listener();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
}

interface CommandApproval {
  kind: 'command';
  command: string;
  reason: string;
  asRoot: boolean;
}

/** A change to a dashboard document or a codify file */
interface ChangeApproval extends ChangeRequest {
  kind: 'change';
}

export type ApprovalRequest = (ChangeApproval | CommandApproval) & { resolve: (approved: boolean) => void };

/**
 * Everything the chat's client tools need from the CLI: the embedded reporter (plan/apply UI, sudo prompts), the
 * current thread, and UI state the tools wait on (approvals). It also collects the reporter's permanent
 * output (the plan and apply results) per codify_apply call so the chat can show it inside that tool's card.
 */
export class ToolHost {
  readonly approval = new Store<ApprovalRequest | null>(null);
  /** True while a tool that takes over the screen (codify_apply) is running */
  readonly busy = new Store(false);
  /** Reporter output per tool call id. `null` key: output not tied to a tool call. */
  readonly artifacts = new Store<ReadonlyMap<null | string, readonly ReactNode[]>>(new Map());

  threadId: null | string = null;
  /** Counts for the session's telemetry (prompt_session_completed): never the prompts or configs */
  readonly stats = { applies: 0, appliesFailed: 0, plans: 0, turns: 0 };
  private artifactTarget: null | string = null;
  /** The last approval asked for: the calls of one step run in parallel, and only one question shows at a time */
  private lastApproval: Promise<unknown> = Promise.resolve();

  readonly reporter: DefaultReporter;
  private readonly inspectTool = new InspectTool();
  private readonly documents = new DocumentTools({
    requestApproval: (request) => this.askApproval({ kind: 'change', ...request }),
  });

  constructor(reporter?: DefaultReporter) {
    this.reporter = reporter ?? new DefaultReporter({
      embedded: true,
      onStaticOutput: (node) => this.addArtifact(node),
    });
  }

  private requireThread(): string {
    if (!this.threadId) throw new Error('No active conversation');
    return this.threadId;
  }

  addArtifact(node: ReactNode): void {
    const next = new Map(this.artifacts.get());
    next.set(this.artifactTarget, [...(next.get(this.artifactTarget) ?? []), node]);
    this.artifacts.set(next);
  }

  private askApproval(request: ChangeApproval | CommandApproval): Promise<boolean> {
    const answer = this.lastApproval.then(() => new Promise<boolean>((resolve) => {
      if (request.kind === 'change' && request.preview) {
        this.addArtifact(changePreview(request.preview));
      }

      this.approval.set({
        ...request,
        resolve: (approved) => {
          this.approval.set(null);
          resolve(approved);
        },
      });
    }));
    this.lastApproval = answer;
    return answer;
  }

  readFile = (args: { limit?: number; offset?: number; path: string; }) => readFileTool(args);
  listDirectory = (args: { path: string }) => listDirectoryTool(args);
  searchFiles = (args: { glob?: string; path: string; pattern: string; }) => searchFilesTool(args);

  scanProject = (args: { project: string }) => scanProjectTool(args);
  listDocuments = (args: { query?: string }) => this.documents.list(args);
  readDocument = (args: { document_id?: string; path?: string }) => this.documents.read(args);
  saveDocument = (args: SaveDocumentArgs) => this.documents.save(args);
  deleteDocument = (args: { document_id: string }) => this.documents.delete(args);

  runCommand = (args: { command: string; reason?: string }) => runCommandTool(args, {
    requestApproval: (request) => this.askApproval({ kind: 'command', ...request }),
    getSudoPassword: (command) => this.reporter.promptSudo('codify agent', {
      command,
      options: { requiresRoot: true },
    } as unknown as CommandRequestData),
    setReporterSilent: (silent) => { this.reporter.silent = silent; },
  });

  codifyInspect = async (args: { types?: string[] }) => {
    this.reporter.silent = true;
    try {
      return await this.inspectTool.run(args);
    } finally {
      this.reporter.silent = false;
    }
  };

  // The reporter's step-by-step log lines ("Codify plan started", ...) duplicate the progress UI and would print
  // above the chat transcript, so they are muted while the agent plans and applies.
  codifyPlan = async (args: { config: string }) => {
    this.reporter.silent = true;
    try {
      this.stats.plans++;
      return await codifyPlanTool(args, { threadId: this.requireThread() });
    } finally {
      this.reporter.silent = false;
    }
  };

  codifyApply = async (args: { config: string }, toolCallId: string) => {
    this.busy.set(true);
    this.artifactTarget = toolCallId;
    this.reporter.silent = true;
    try {
      this.stats.applies++;
      const result = await codifyApplyTool(args, { reporter: this.reporter, threadId: this.requireThread() });
      if (result.status === 'error' || result.resources?.some((r) => r.error)) {
        this.stats.appliesFailed++;
      }

      return result;
    } finally {
      // The machine may have changed
      this.inspectTool.invalidate();
      this.reporter.silent = false;
      this.artifactTarget = null;
      this.busy.set(false);
    }
  };
}
