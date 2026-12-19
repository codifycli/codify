import type { ValueRules } from '../utils/value-rules.js';
import { ResourceConfig } from './resource-config.js';

/**
 * The placeholder value the Codify dashboard writes into configs for values the user still needs to fill in.
 */
export const PLACEHOLDER_VALUE = '<Replace me here!>';

/** Location of a value inside a resource's parameters. Strings are object keys, numbers are array indices. */
export type ParameterPath = Array<number | string>;

/**
 * A single value that must be supplied by the user before the resource can be planned.
 */
export interface MissingParameter {
  /** Path from the root of the resource's parameters. Ex: ['hosts', 0, 'HostName'] */
  path: ParameterPath;
  /**
   * 'missing' if the key is absent but required by the schema. 'placeholder' if the value is {@link PLACEHOLDER_VALUE}.
   * 'optional' for the optional parameters asked when a resource is applied by name (primaryParameters): the
   * user can leave them empty.
   */
  reason: 'missing' | 'optional' | 'placeholder';
  /** JSON schema type of the value (if known). Used to convert the user's input. */
  type?: string;
  /** JSON schema type of the array items (if type is 'array'). */
  itemsType?: string;
  description?: string;
  /** The schema's title, if any. Used for the label instead of the name. */
  title?: string;
  /** Set when the value is known without asking the user (a schema const, ex: a discriminator). It is filled automatically. */
  knownValue?: unknown;
  /** The values allowed by the schema (enum). Offered as suggestions. */
  enum?: string[];
  /** The schema's pattern, length and range. The form checks them before the value is accepted. */
  rules?: ValueRules;
  /** How an object or a list of objects is asked (see {@link ParameterForm}). Otherwise the value is typed on one line. */
  form?: ParameterForm;
  /**
   * An optional parameter that is neither required nor primary. Asked under "More options" (collapsed) when a
   * resource is applied by name, so the user can customize it without being asked every value.
   */
  more?: boolean;
  /** The schema's default, shown in place of an empty value */
  default?: unknown;
}

/** A value inside an object (or inside each item of a list of objects) that the user can type on one line */
export interface SubParameter {
  key: string;
  label: string;
  type?: string;
  itemsType?: string;
  description?: string;
  enum?: string[];
  rules?: ValueRules;
  required: boolean;
}

/**
 * How a value that can't be typed on one line is asked:
 * - object: an object with known keys, shown as a group of fields (collapsed until opened)
 * - list: a list of objects, each item a group of fields, with a row to add one
 * - keyValue: an object of free keys with text, number or boolean values, typed as `KEY=value KEY2=value`
 * Keys that can't be typed on one line (nested objects) are left out.
 */
export type ParameterForm =
  | { fields: SubParameter[]; kind: 'list'; itemLabel: string }
  | { fields: SubParameter[]; kind: 'object' }
  | { kind: 'keyValue'; valueType?: string };

/**
 * Raised when a schema contains a oneOf / anyOf where multiple branches are equally valid. Ex: git-repository
 * requires either 'directory' or 'parentDirectory'. The user must pick one of the options before values can be prompted.
 */
export interface MissingParameterChoice {
  /** Path to the object the choice applies to */
  path: ParameterPath;
  options: Array<{ label: string; result: MissingParametersResult }>;
}

export interface MissingParametersResult {
  parameters: MissingParameter[];
  choices: MissingParameterChoice[];
}

/**
 * A missing parameter that is ready to be shown to the user.
 */
/**
 * Where suggestions for a top level parameter come from: the stored completions of the parameter, and `local`, which
 * asks the plugin (versions installed on this machine, paths, the other values being entered).
 */
export interface ParameterCompletions {
  parameter: string;
  resourceType: string;
  /** Suggestions from the plugin, given what's typed and the other values of the resource entered so far */
  local?: (query: string, parameters: Record<string, unknown>) => Promise<string[]>;
}

export interface MissingParameterPrompt extends MissingParameter {
  /** Readable label. Ex: Node versions, Hosts › #1 › Host name */
  label: string;
  /** Where to look up suggestions for the value (top level parameters of resources with completions) */
  completions?: ParameterCompletions;
  /** Input should be masked */
  sensitive: boolean;
}

/**
 * All of the values that need to be prompted for a single resource. Passed to {@link Reporter.promptMissingParameters}.
 */
export interface ResourceMissingParameters {
  resource: ResourceConfig;
  parameters: MissingParameterPrompt[];
  /** Sensitive parameters of the resource type. Their existing values are masked when the resource is shown. */
  sensitiveParameters?: string[];
}
