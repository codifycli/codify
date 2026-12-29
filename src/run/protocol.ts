// Copy of src/run/types.ts and run-message-schema.json of @codifycli/schemas 2.8. Import them from the package (and
// delete this file) once 2.8 is published and package.json asks for it.
import type { NoticeLevel, ParameterOperation, ResourceOperation, VariableValue, VariableValueType } from '@codifycli/schemas';

/**
 * The run protocol: how a CLI run (apply, plan, ...) started from the dashboard or the desktop app talks to the page
 * that shows it, instead of drawing in a terminal. One JSON object per websocket text frame. Binary frames are the
 * bytes of the run's terminal, used while a command needs one (see the `terminal` event).
 *
 * - RunEvent: CLI to page. RunMessage: page to CLI.
 * - Version 1 only grows: new event types, request kinds and fields may be added. Pages ignore events and fields they
 *   don't know, and answer a request kind they don't know with `unsupported`.
 * - Values of secrets and sensitive parameters are never in an event.
 */
export const RUN_PROTOCOL_VERSION = 1;

export type RunOutcome = 'cancelled' | 'failed' | 'no_changes' | 'success';

export type RunStepStatus = 'failed' | 'finished' | 'running' | 'skipped';

export interface RunStep {
  /** Unique in the progress */
  id: string;
  label: string;
  status: RunStepStatus;
  /** Set for the apply of a resource: the `key` of the resource in the plan */
  resourceKey?: string;
  /** Milliseconds since the epoch */
  startedAt?: number;
  durationMs?: number;
}

/** What the CLI is doing now. Every `progress` event has the whole state. */
export interface RunProgress {
  /** Ex: plan, apply */
  name: string;
  label: string;
  status: 'finished' | 'running';
  steps: RunStep[];
}

export interface RunPlanParameter {
  name: string;
  label: string;
  operation: ParameterOperation;
  /** Both values are left out (null) when the parameter is sensitive */
  previousValue: unknown;
  newValue: unknown;
  isSensitive: boolean;
}

export interface RunPlanResource {
  /** Unique in the plan: the id, prefixed with the target when there is one */
  key: string;
  /** `type` or `type.name` */
  id: string;
  type: string;
  name?: string;
  operation: ResourceOperation;
  /** Where it goes on a Windows machine, as a label (ex: Windows, Ubuntu) */
  target?: string;
  parameters: RunPlanParameter[];
  /** Ids of the resources that made the CLI add this one. Empty when it was declared. */
  requiredBy: string[];
  /** The virtual resources (ex: node) it was picked for, and why */
  resolvedFor: Array<{ id: string; reason?: string }>;
}

export interface RunNotice {
  title?: string;
  message: string;
  level: NoticeLevel;
  /** The template it comes from */
  template?: string;
}

export interface RunPlan {
  resources: RunPlanResource[];
  warnings: string[];
  notices: RunNotice[];
  /** Virtual resources that need nothing */
  alreadyInstalled: Array<{ id: string; item: string; by: string }>;
}

export interface RunError {
  message: string;
  /** Ex: apply_validation, sudo_error, unknown, or the name of the error */
  errorType?: string;
  pluginName?: string;
  /** The resource that failed, when there is one */
  resource?: string;
  /** The last lines of the resource's output */
  logs: string[];
  /** apply_validation: the changes that are still needed */
  remaining?: RunPlanResource;
}

export interface RunResultEntry {
  id: string;
  operation: ResourceOperation;
  status: 'failed' | 'skipped' | 'success';
  durationMs?: number;
}

export interface RunResult {
  entries: RunResultEntry[];
  errors: RunError[];
  notes: Array<{ message: string; resourceType?: string }>;
  notices: RunNotice[];
  durationMs?: number;
}

/** The resource being applied and the command it runs */
export interface RunPreview {
  resourceKey: string;
  startedAt: number;
  command?: { command: string; startedAt: number; acceptsInput: boolean; canStop: boolean };
  /** The last lines of output */
  lines: string[];
  slow: boolean;
  waitingForInput: boolean;
}

export interface RunValueRules {
  pattern?: string;
  hint?: string;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  exclusiveMaximum?: number;
  items?: RunValueRules;
}

export interface RunSubField {
  key: string;
  label: string;
  type?: string;
  itemsType?: string;
  description?: string;
  enum?: string[];
  rules?: RunValueRules;
  required: boolean;
}

/** How a value that isn't a single input is asked */
export type RunFieldForm =
  | { kind: 'keyValue'; valueType?: string }
  | { kind: 'list'; itemLabel: string; fields: RunSubField[] }
  | { kind: 'object'; fields: RunSubField[] };

/** A parameter of a resource that needs a value */
export interface RunValueField {
  /** Unique in the request. The key of its answer, of its error and of its suggestions. */
  id: string;
  label: string;
  type?: string;
  itemsType?: string;
  description?: string;
  enum?: string[];
  rules?: RunValueRules;
  form?: RunFieldForm;
  required: boolean;
  sensitive: boolean;
  /** Belongs under a collapsed "More options" */
  more: boolean;
  default?: unknown;
  /** What the field starts with */
  value?: unknown;
  /** The `suggest` query answers for it */
  hasSuggestions: boolean;
}

export interface RunVariableField {
  name: string;
  scope: string[];
  valueType: VariableValueType;
  label?: string;
  description?: string;
  options?: string[];
  /** Left out for sensitive variables */
  default?: VariableValue;
  hasDefault: boolean;
  /** The answer of a previous run */
  remembered?: VariableValue;
  sensitive: boolean;
}

/** What a run asks the user. Each kind says what its `answer` is. */
export type RunRequest =
  /** boolean. `about` says what is on screen: the plan, the files to write, or nothing in particular */
  | { kind: 'confirm'; message: string; about: 'files' | 'general' | 'plan' }
  /** The index of the picked option */
  | { kind: 'options'; message: string; options: string[] }
  /** string */
  | { kind: 'input'; message: string; error?: string; placeholder?: string }
  /** Any value: the user did what the message asks */
  | { kind: 'continue'; message?: string }
  /** { password: string, save?: boolean }. Rejected until the password is right. */
  | { kind: 'sudo'; plugin: string; command: string; canSave: boolean }
  /** boolean. Never answered without the user. */
  | {
      kind: 'approve-commands';
      items: Array<{
        id: string;
        templates: string[];
        /** Why it needs approval. Undefined: it runs a command. */
        reason?: string;
        parameters: Array<{ name: string; label: string; value: unknown }>;
      }>;
    }
  /** boolean. Never answered without the user. */
  | { kind: 'approve-secrets'; items: Array<{ key: string; description: string; usedBy: string[] }> }
  /** The answers by field id. Optional fields can be left out. */
  | {
      kind: 'values';
      /** missing: values the config needs. identify-*: which instance of a resource to use. */
      reason: 'identify-destroy' | 'identify-import' | 'missing';
      resources: Array<{
        id: string;
        type: string;
        requiredBy: string[];
        /** What the config already sets (sensitive values masked) */
        config: Record<string, unknown>;
        fields: RunValueField[];
      }>;
    }
  /** The answers by variable name. Left out: the default is used. */
  | {
      kind: 'variables';
      scope: string[];
      location?: string;
      fields: RunVariableField[];
      /** What the form starts with */
      answers: Record<string, unknown>;
      errors?: Record<string, string>;
    }
  /** string[]: the picked types */
  | { kind: 'select-types'; types: string[] }
  /** Any value: the user read it */
  | { kind: 'import-warning'; needValues: string[]; ready: string[] }
  /** { destroyResource: boolean, items: number[] } (indexes) */
  | {
      kind: 'destroy-items';
      resourceId: string;
      type: string;
      items: Array<{ label: string; parameter: string; declared: boolean; description?: string }>;
      canDestroyResource: boolean;
      otherItemCount: null | number;
      notes: string[];
    };

/** CLI to page */
export type RunEvent =
  /** The first event */
  | { type: 'start'; protocol: number; command: string; version: string }
  | { type: 'progress'; progress: null | RunProgress }
  | { type: 'plan'; plan: RunPlan }
  /** The checks of a plan that ran last. null when the plan finished. */
  | { type: 'commands'; commands: null | string[] }
  | { type: 'preview'; preview: null | RunPreview }
  /** Lines for the log. `resourceKey`: output of the resource being applied. */
  | { type: 'log'; text: string; resourceKey?: string }
  | { type: 'request'; id: string; request: RunRequest }
  /** The answer wasn't accepted: the request is still open. `errors` by field id or variable name. */
  | { type: 'rejected'; id: string; message?: string; errors?: Record<string, string> }
  /** The request was answered */
  | { type: 'closed'; id: string }
  | { type: 'result'; id: string; result?: unknown; error?: string }
  /**
   * A command has the run's terminal: show it. Bytes sent just before this event can belong to it. `canLeave`: the user
   * asked for it (`interact`) and can go back while the command runs.
   */
  | { type: 'terminal'; active: boolean; command?: string; canLeave?: boolean }
  /** Whether the sudo password is kept for the rest of the run, and whether it can be */
  | { type: 'sudo'; saved: boolean; canSave: boolean; error?: string }
  /** The computer is kept awake during the run */
  | { type: 'awake'; active: boolean }
  | { type: 'applied'; result: RunResult }
  | { type: 'notices'; notices: RunNotice[] }
  | { type: 'message'; text: string }
  | { type: 'imported'; resources: Array<Record<string, unknown>>; errors: string[] }
  /**
   * The files the run wants to write, asked about next (`confirm`). They are shown as they will be written: values
   * the user imports are in them. `previousFile` is left out for a file that doesn't exist yet.
   */
  | { type: 'files'; files: Array<{ file: string; previousFile?: string; newFile: string; diff: string }> }
  | { type: 'error'; error: RunError }
  /** The run is over. Followed by `exit`. */
  | { type: 'end'; outcome: RunOutcome; message?: string }
  /** Sent by the connect server when the process ended, also when it crashed and there was no `end` */
  | { type: 'exit'; exitCode: number };

/** What a page can look up while a request is open. Answered with a `result` event with the same id. */
export type RunQuery =
  /** string[] */
  | { kind: 'suggest'; field: string; text: string; answers: Record<string, unknown> }
  /** { fields: RunVariableField[], errors: Record<string, string> }: a variables form with these answers */
  | { kind: 'variables'; answers: Record<string, unknown> };

/** Page to CLI */
export type RunMessage =
  | { type: 'answer'; id: string; answer?: unknown }
  /** The page can't show this kind of request: the run fails with a message instead of waiting */
  | { type: 'unsupported'; id: string }
  /** `request`: the id of the open request the query is about */
  | { type: 'query'; id: string; request: string; query: RunQuery }
  /** Keep the sudo password for the run before it is asked. Answered with a `sudo` event. */
  | { type: 'save-password'; password: string }
  /** Take the terminal of the running command, or give it back */
  | { type: 'interact'; active: boolean }
  /** Stop the running command. Its resource fails. */
  | { type: 'stop-command' }
  /** End the run now */
  | { type: 'cancel' };

export const RunMessageSchema = {
  "$schema": "http://json-schema.org/draft-07/schema",
  "$id": "https://www.codifycli.com/run-message.json",
  "title": "Run message",
  "description": "Sent by the page showing a run to the CLI (see src/run/types.ts). The CLI ignores anything else.",
  "oneOf": [
    {
      "type": "object",
      "properties": {
        "type": {
          "type": "string",
          "const": "answer"
        },
        "id": {
          "type": "string",
          "minLength": 1,
          "maxLength": 100
        },
        "answer": {}
      },
      "required": [
        "type",
        "id"
      ],
      "additionalProperties": false
    },
    {
      "type": "object",
      "properties": {
        "type": {
          "type": "string",
          "const": "unsupported"
        },
        "id": {
          "type": "string",
          "minLength": 1,
          "maxLength": 100
        }
      },
      "required": [
        "type",
        "id"
      ],
      "additionalProperties": false
    },
    {
      "type": "object",
      "properties": {
        "type": {
          "type": "string",
          "const": "query"
        },
        "id": {
          "type": "string",
          "minLength": 1,
          "maxLength": 100
        },
        "request": {
          "type": "string",
          "minLength": 1,
          "maxLength": 100
        },
        "query": {
          "oneOf": [
            {
              "type": "object",
              "properties": {
                "kind": {
                  "type": "string",
                  "const": "suggest"
                },
                "field": {
                  "type": "string"
                },
                "text": {
                  "type": "string",
                  "maxLength": 4096
                },
                "answers": {
                  "type": "object"
                }
              },
              "required": [
                "kind",
                "field",
                "text",
                "answers"
              ],
              "additionalProperties": false
            },
            {
              "type": "object",
              "properties": {
                "kind": {
                  "type": "string",
                  "const": "variables"
                },
                "answers": {
                  "type": "object"
                }
              },
              "required": [
                "kind",
                "answers"
              ],
              "additionalProperties": false
            }
          ]
        }
      },
      "required": [
        "type",
        "id",
        "request",
        "query"
      ],
      "additionalProperties": false
    },
    {
      "type": "object",
      "properties": {
        "type": {
          "type": "string",
          "const": "save-password"
        },
        "password": {
          "type": "string",
          "maxLength": 4096
        }
      },
      "required": [
        "type",
        "password"
      ],
      "additionalProperties": false
    },
    {
      "type": "object",
      "properties": {
        "type": {
          "type": "string",
          "const": "interact"
        },
        "active": {
          "type": "boolean"
        }
      },
      "required": [
        "type",
        "active"
      ],
      "additionalProperties": false
    },
    {
      "type": "object",
      "properties": {
        "type": {
          "type": "string",
          "const": "stop-command"
        }
      },
      "required": [
        "type"
      ],
      "additionalProperties": false
    },
    {
      "type": "object",
      "properties": {
        "type": {
          "type": "string",
          "const": "cancel"
        }
      },
      "required": [
        "type"
      ],
      "additionalProperties": false
    }
  ]
} as const;
