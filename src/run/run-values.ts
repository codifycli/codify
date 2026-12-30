import type { MissingParameterPrompt, SubParameter } from '../entities/missing-parameter.js';

import { coerceParameterValue } from '../utils/missing-parameters.js';
import { checkValue } from '../utils/value-rules.js';

type Field = Pick<MissingParameterPrompt, 'enum' | 'form' | 'itemsType' | 'rules' | 'type'> & { required: boolean };

export type CheckedAnswer = { error: string } | { value: unknown };

const isEmpty = (value: unknown): boolean => value === undefined || value === null
  || (typeof value === 'string' && value.trim() === '')
  || (Array.isArray(value) && value.length === 0)
  || (isObject(value) && Object.keys(value).length === 0);

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Checks an answer of the page (JSON values, or text as typed in a terminal) against what the schema says about the
 * parameter, and converts it to its type. `undefined` is an optional value left empty.
 */
export function checkAnswer(field: Field, answer: unknown): CheckedAnswer {
  if (isEmpty(answer)) {
    return field.required ? { error: 'A value is required' } : { value: undefined };
  }

  const { form } = field;
  const value = coerceParameterValue(answer, field.type, form?.kind === 'keyValue' ? form.valueType : field.itemsType);

  if (form?.kind === 'object') {
    return isObject(value) ? checkFields(form.fields, value, field.required) : { error: 'Must be an object' };
  }

  if (form?.kind === 'list') {
    return Array.isArray(value) ? checkList(form.fields, value, field.required) : { error: 'Must be a list' };
  }

  const error = typeError(field.type, value) ?? itemsError(field, value) ?? enumError(field, value) ?? checkValue(value, field.rules);
  return error ? { error } : { value };
}

function checkList(fields: SubParameter[], items: unknown[], required: boolean): CheckedAnswer {
  const values: unknown[] = [];
  for (const [idx, item] of items.entries()) {
    const checked = isObject(item) ? checkFields(fields, item, false) : { error: 'Must be an object' };
    if ('error' in checked) {
      return { error: items.length > 1 ? `#${idx + 1} ${checked.error}` : checked.error };
    }

    if (checked.value !== undefined) values.push(checked.value);
  }

  if (values.length === 0) {
    return required ? { error: 'Add at least one' } : { value: undefined };
  }

  return { value: values };
}

/** Required keys only matter once the object has a value */
function checkFields(fields: SubParameter[], object: Record<string, unknown>, required: boolean): CheckedAnswer {
  const isFilled = Object.values(object).some((value) => !isEmpty(value));
  if (!isFilled && !required) {
    return { value: undefined };
  }

  const value: Record<string, unknown> = {};
  for (const field of fields) {
    const checked = checkAnswer(field, object[field.key]);
    if ('error' in checked) {
      return { error: `${field.label}: ${checked.error}` };
    }

    if (checked.value !== undefined) value[field.key] = checked.value;
  }

  return { value };
}

function typeError(type: string | undefined, value: unknown): string | undefined {
  switch (type) {
    case 'array': {
      return Array.isArray(value) ? undefined : 'Must be a list';
    }

    case 'boolean': {
      return typeof value === 'boolean' ? undefined : 'Must be yes or no';
    }

    case 'integer': {
      return Number.isInteger(value) ? undefined : 'Must be a whole number';
    }

    case 'number': {
      return typeof value === 'number' && Number.isFinite(value) ? undefined : 'Must be a number';
    }

    case 'object': {
      return isObject(value) ? undefined : 'Must be an object';
    }

    case 'string': {
      return typeof value === 'string' ? undefined : 'Must be text';
    }

    default: {
      return undefined;
    }
  }
}

function itemsError({ itemsType }: Field, value: unknown): string | undefined {
  if (!Array.isArray(value) || !itemsType) return undefined;

  for (const item of value) {
    const error = typeError(itemsType, item);
    if (error) return `"${String(item)}": ${error}`;
  }

  return undefined;
}

function enumError({ enum: allowed, type }: Field, value: unknown): string | undefined {
  if (!allowed || type === 'boolean') return undefined;

  const unknown = (Array.isArray(value) ? value : [value])
    .find((item) => typeof item !== 'boolean' && !allowed.includes(String(item)));
  return unknown === undefined ? undefined : `"${String(unknown)}" isn't allowed. Pick from: ${allowed.join(', ')}`;
}
