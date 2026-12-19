/**
 * The rules of a parameter's JSON schema that a form can check while the value is typed: a pattern, a length, a
 * range. Resources state them in their schema (a Zod `.regex()` becomes `pattern`), and the plugin rejects a value
 * that breaks one when the config is validated, after the form is gone. Forms check them first so the value can be
 * fixed where it was typed.
 */
export type ValueRules = {
  pattern?: string;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  exclusiveMaximum?: number;
  /** The sentence of the schema's description that says what is allowed (ex: "Lowercase letters, numbers and dashes.") */
  hint?: string;
  /** The rules of each item, for arrays */
  items?: ValueRules;
};

type Schema = Record<string, any>;

const RULE_KEYS = ['pattern', 'minLength', 'maxLength', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum'] as const;

/** The rules of a schema, or undefined when it has none */
export function valueRules(schema: Schema | undefined): undefined | ValueRules {
  if (!schema || typeof schema !== 'object') {
    return undefined;
  }

  const rules: ValueRules = {};
  for (const key of RULE_KEYS) {
    const value = schema[key];
    if (key === 'pattern' ? typeof value === 'string' : typeof value === 'number') {
      (rules as Record<string, unknown>)[key] = value;
    }
  }

  const items = schema.type === 'array' && schema.items && !Array.isArray(schema.items) ? valueRules(schema.items) : undefined;
  if (items) {
    rules.items = items;
  }

  if (Object.keys(rules).length === 0) {
    return undefined;
  }

  const hint = ruleHint(schema.description ?? schema.items?.description);
  return hint ? { ...rules, hint } : rules;
}

/**
 * The sentence of a description that says what a value may contain, to explain a pattern in words instead of showing
 * the regular expression. Ex: "Lowercase letters, numbers and dashes, up to 63 characters."
 */
export function ruleHint(description: unknown): string | undefined {
  if (typeof description !== 'string') {
    return undefined;
  }

  const sentences = description.match(/[^.!?]+(?:[.!?](?=\s|$)|$)/g) ?? [];
  return sentences
    .map((sentence) => sentence.trim())
    .find((sentence) => /\b(letters|numbers|digits|characters|dashes|hyphens|underscores|lowercase|uppercase)\b/i.test(sentence));
}

/** Why the value breaks a rule, or undefined. Values of other types than the rules expect are left to the schema. */
export function checkValue(value: unknown, rules: undefined | ValueRules): string | undefined {
  if (!rules) {
    return undefined;
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      const error = checkValue(item, rules.items);
      if (error) {
        return typeof item === 'string' ? `"${item}": ${error}` : error;
      }
    }

    return undefined;
  }

  if (typeof value === 'string') {
    const length = [...value].length;
    if (rules.pattern !== undefined && !matches(rules.pattern, value)) {
      return rules.hint ?? `Must match ${rules.pattern}`;
    }

    if (rules.minLength !== undefined && length < rules.minLength) {
      return rules.minLength === 1 ? 'A value is required' : `At least ${rules.minLength} characters`;
    }

    if (rules.maxLength !== undefined && length > rules.maxLength) {
      return `At most ${rules.maxLength} characters`;
    }

    return undefined;
  }

  if (typeof value === 'number') {
    if (rules.minimum !== undefined && value < rules.minimum) return `At least ${rules.minimum}`;
    if (rules.maximum !== undefined && value > rules.maximum) return `At most ${rules.maximum}`;
    if (rules.exclusiveMinimum !== undefined && value <= rules.exclusiveMinimum) return `More than ${rules.exclusiveMinimum}`;
    if (rules.exclusiveMaximum !== undefined && value >= rules.exclusiveMaximum) return `Less than ${rules.exclusiveMaximum}`;
  }

  return undefined;
}

/** JSON schema patterns are ECMAScript regular expressions. One that doesn't compile is never enforced here. */
function matches(pattern: string, value: string): boolean {
  for (const flags of ['u', '']) {
    try {
      return new RegExp(pattern, flags).test(value);
    } catch {
      // Not valid with the u flag (ex: escapes it doesn't allow): try without
    }
  }

  return true;
}
