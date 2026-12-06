const MAX_INLINE_LENGTH = 60;

/**
 * A value as a person would write it, without JSON syntax: text as is, lists joined with commas, objects as
 * `key: value` pairs (keys as written: they are often the user's, like settings or env var names). Ex: ['git', 'jq'] => git, jq. Long values are cut with an ellipsis.
 */
export function readableValue(value: unknown, maxLength = MAX_INLINE_LENGTH): string {
  const text = toText(value);
  return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
}

function toText(value: unknown): string {
  if (value === null || value === undefined) {
    return 'none';
  }

  if (typeof value === 'string') {
    return value === '' ? '(empty)' : value.replaceAll('\n', '↵');
  }

  if (typeof value === 'boolean') {
    return value ? 'yes' : 'no';
  }

  if (Array.isArray(value)) {
    return value.length === 0 ? 'none' : value.map((item) => toText(item)).join(', ');
  }

  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>);
    return entries.length === 0
      ? 'none'
      : entries.map(([key, child]) => `${key}: ${toText(child)}`).join(', ');
  }

  return String(value);
}
