import { VariableValueType } from '@codifycli/schemas';
import { Box, Text, useInput } from 'ink';
import React, { useEffect, useMemo, useState } from 'react';

import { suggestPaths as listPaths } from '../../../common/path-suggestions.js';
import type { VariableForm, VariableFormField } from '../../../variables/variable-resolver.js';
import { formatVariableValue } from '../../../variables/variable-values.js';
import { useTerminalSize } from '../../hooks/use-terminal-size.js';
import { ACCENT, KeyHints, MUTED, SUCCESS } from '../../theme.js';
import { wrapWords } from '../parameter-list/parameter-list.js';
import { SuggestionKeys, SuggestionRow, SuggestionsLoading, Suggestions, shownPage, useSuggestions, withoutTrailingSlash } from '../suggestions/suggestions.js';
import { printable, withEnter } from '../widgets/enter-key.js';

const GUTTER = 'gray';

type Answers = Record<string, unknown>;

/**
 * Asks for all the variables of a file on one screen, in the style of an onboarding wizard:
 *
 *   ╭  Configure  codify.jsonc  * required
 *   │
 *   ◇  siteType  blog
 *   │
 *   ◆  What is the project called? *  projectName
 *   │  Used for the folder of the repository
 *   │  my-site█
 *   │
 *   ○  port  3000
 *   │
 *   ╰  ↑↓ move · enter next · ctrl+c cancel (esc too)
 *
 * Questions show the label of the variable (or its name). The name is shown next to the focused question: it's the
 * identifier used by the config and --var. Variables without a default need an answer (see {@link VariableForm.validate}):
 * their question is followed by a red *, explained in the header, and leaving them empty shows "A value is required". Answered fields collapse to one line and can be edited again at any time. Fields appear and disappear as the answers
 * change their when conditions, and defaults that reference other variables follow the answers.
 *
 * Folder and file variables (valueType directory / file) are typed like text, with the folders (and files) of this
 * machine suggested under the input. They complete with the same keys as the parameter prompts (see
 * {@link useSuggestions}): the first suggestion is marked and Tab takes it, ←/→ move the mark, and once it was moved
 * Enter takes it and stays. A folder taken shows what is in it. Tab with no suggestions shown and Enter without moving
 * the mark move on as for any other question. Their answers are saved without a trailing / (`~/code/` is `~/code`).
 */
export function VariableFormPrompt({ form, onSubmit, onCancel, columns: fixedColumns, rows: fixedRows, suggestPaths = listPaths }: {
  /** The terminal's size, for tests. Defaults to the terminal's; the questions scroll when they don't fit. */
  columns?: number;
  rows?: number;
  form: VariableForm;
  onSubmit: (answers: Answers) => void;
  onCancel: () => void;
  /** Lists the folders (and files) that complete a path. Defaults to this machine's; tests pass their own. */
  suggestPaths?: (query: string, options: { files: boolean }) => Promise<string[]>;
}) {
  // The answers of the previous run are filled in: Enter keeps them, and they can be edited or deleted
  const [answers, setAnswers] = useState<Answers>(() => form.initialAnswers);
  const [focusedName, setFocusedName] = useState<string | undefined>(undefined);
  // The highlighted option of each select field (enum, boolean, multiEnum)
  const [cursors, setCursors] = useState<Record<string, number>>({});
  // Fields that were left once: their errors are shown
  const [visited, setVisited] = useState<Set<string>>(new Set());
  const [submitted, setSubmitted] = useState(false);
  const { columns, rows } = useTerminalSize({ columns: fixedColumns, rows: fixedRows });

  const fields = useMemo(() => form.fields(answers), [form, answers]);
  const focusedIndex = Math.max(0, fields.findIndex((f) => f.name === focusedName));
  const focused = fields[focusedIndex];

  // Folders (and files) for path variables. Asked by the CLI itself: variables come before plugins start.
  const focusedText = focused && answers[focused.name] !== undefined ? String(answers[focused.name]) : '';
  const pathField = focused && isPath(focused) && !focused.sensitive ? focused : undefined;
  const suggestions = useSuggestions(pathField && {
    key: pathField.name,
    value: focusedText,
    // There is no cursor to move: typing goes at the end
    cursor: [...focusedText].length,
    setValue: (value) => setAnswers((prev) => ({ ...prev, [pathField.name]: value })),
    find: (query) => suggestPaths(query, { files: pathField.valueType === VariableValueType.FILE }),
  }, () => ({ before: '', current: focusedText.trim() }));
  // Moving to another question looks up its value
  useEffect(() => {
    suggestions.lookUp(focusedText);
  }, [focused?.name]);

  const errorOf = (field: VariableFormField, current: Answers = answers) => form.validate(field.name, current[field.name], current);
  const showsError = (field: VariableFormField) => (submitted || visited.has(field.name)) && errorOf(field) !== undefined;

  /** Selecting fields without an answer or a default take the highlighted option when they are left */
  const withSelection = (current: Answers): Answers => {
    if (!focused || current[focused.name] !== undefined || focused.default !== undefined) {
      return current;
    }

    const options = selectOptions(focused);
    if (!options || focused.valueType === VariableValueType.MULTI_ENUM) {
      return current;
    }

    return { ...current, [focused.name]: options[cursors[focused.name] ?? 0].value };
  };

  const moveTo = (index: number, answered: Answers) => {
    // The question that is left: a path is saved without a trailing /
    const current = focused ? withTrimmedPath(focused, answered) : answered;
    const next = form.fields(current);
    const target = next[Math.min(Math.max(index, 0), next.length - 1)];
    if (focused) {
      setVisited(new Set([...visited, focused.name]));
    }

    setAnswers(current);
    setFocusedName(target?.name);
  };

  const submit = (answered: Answers) => {
    // Paths are saved without a trailing /
    const current = form.fields(answered).reduce((all, field) => withTrimmedPath(field, all), answered);
    const finalFields = form.fields(current);
    const invalid = finalFields.find((f) => form.validate(f.name, current[f.name], current) !== undefined);
    setSubmitted(true);
    setAnswers(current);

    if (invalid) {
      setFocusedName(invalid.name);
      return;
    }

    // Only the answers of the fields that are still shown
    onSubmit(Object.fromEntries(finalFields.filter((f) => current[f.name] !== undefined).map((f) => [f.name, current[f.name]])));
  };

  useInput((input, rawKey) => {
    const key = withEnter(input, rawKey);
    if (!focused) {
      return;
    }

    if (key.escape || (key.ctrl && input === 'c')) {
      onCancel();
      return;
    }

    // Folder and file questions: Tab, ←/→ and Enter choose and take suggestions while they are shown
    if (suggestions.handleKey(key)) {
      return;
    }

    if (key.upArrow || (key.tab && key.shift)) {
      moveTo(focusedIndex - 1, withSelection(answers));
      return;
    }

    if (key.downArrow || key.tab) {
      moveTo(focusedIndex + 1, withSelection(answers));
      return;
    }

    if (key.return) {
      const current = withSelection(answers);
      if (focusedIndex === fields.length - 1) {
        submit(current);
      } else {
        moveTo(focusedIndex + 1, current);
      }

      return;
    }

    const options = selectOptions(focused);
    if (options) {
      const cursor = cursors[focused.name] ?? defaultCursor(focused, options, answers[focused.name]);
      if (key.leftArrow || key.rightArrow) {
        const next = (cursor + (key.rightArrow ? 1 : -1) + options.length) % options.length;
        setCursors({ ...cursors, [focused.name]: next });
        // Single choice: moving selects. Multiple choice: space toggles.
        if (focused.valueType !== VariableValueType.MULTI_ENUM) {
          setAnswers({ ...answers, [focused.name]: options[next].value });
        }
      } else if (input === ' ' && focused.valueType === VariableValueType.MULTI_ENUM) {
        const selected = multiValue(focused, answers);
        const option = String(options[cursor].value);
        setAnswers({
          ...answers,
          [focused.name]: selected.includes(option) ? selected.filter((s) => s !== option) : [...selected, option],
        });
      }

      return;
    }

    // Text and numbers
    const text = answers[focused.name] === undefined ? '' : String(answers[focused.name]);
    const edit = (value: string) => {
      setAnswers({ ...answers, [focused.name]: value });
      // Looks up the new value's suggestions and marks the first one
      suggestions.edited(value);
    };

    if (key.backspace || key.delete) {
      edit([...text].slice(0, -1).join(''));
    } else if (key.ctrl && input === 'u') {
      // Deletes the whole answer (ex: the one of the previous run)
      edit('');
    } else if (input && !key.ctrl && !key.meta && printable(input)) {
      edit(text + printable(input));
    }
  });

  const isLast = focusedIndex === fields.length - 1;
  const hintList = hints(focused, isLast, suggestions.chosen);

  // The questions scroll between the header and the key hints when they don't fit
  const width = Math.max(10, columns - GUTTER_WIDTH);
  const hintRows = Math.max(1, Math.ceil((GUTTER_WIDTH + hintList.map(([key, action]) => `${key} ${action}`).join(' · ').length) / columns));
  const available = Math.max(4, rows - FORM_CHROME_ROWS - hintRows);
  const layout = (descriptionLimit?: number) => fields.flatMap((field, idx) => fieldLines({
    answers,
    cursor: cursors[field.name],
    descriptionLimit: idx === focusedIndex ? descriptionLimit : undefined,
    error: showsError(field) ? errorOf(field) : undefined,
    field,
    index: idx,
    isFocused: idx === focusedIndex,
    suggestions: idx === focusedIndex ? suggestions : undefined,
    width,
  }));
  let lines = layout();
  // A focused question taller than the window gives up description lines first, so its choices stay in view
  const focusedRows = lines.filter((l) => l.field === focusedIndex).reduce((sum, l) => sum + l.rows, 0);
  const descriptionRows = lines.filter((l) => l.field === focusedIndex && l.key.includes('-description-')).length;
  const room = available - 2;
  if (focusedRows > room && descriptionRows > 0) {
    lines = layout(Math.max(1, descriptionRows - (focusedRows - room)));
  }
  const { end, start } = formWindow(lines, focusedIndex, available);
  // Questions whose title is outside the window
  const hiddenAbove = lines.slice(0, start).filter((l) => l.key.endsWith('-title')).length;
  const hiddenBelow = lines.slice(end).filter((l) => l.key.endsWith('-title')).length;

  return (
    <Box flexDirection='column' paddingTop={1}>
      <Text>
        <Text color={GUTTER}>╭  </Text>
        <Text bold>Configure</Text>
        <Text {...MUTED}>  {form.scope.length > 0 ? `${form.scope.join(' › ')}  ·  ${form.location}` : form.location}</Text>
        {fields.some(isRequired) && <Text {...MUTED}>  * required</Text>}
      </Text>
      <Gutter/>

      {start > 0 && <Text><Text color={GUTTER}>│  </Text><Text {...MUTED}>↑ {moreText(hiddenAbove, start)}</Text></Text>}
      {lines.slice(start, end).map((line) => <Box key={line.key}>{line.node}</Box>)}
      {end < lines.length && <Text><Text color={GUTTER}>│  </Text><Text {...MUTED}>↓ {moreText(hiddenBelow, lines.length - end)}</Text></Text>}

      <Text>
        <Text color={GUTTER}>╰  </Text>
        <KeyHints hints={hintList} />
      </Text>
    </Box>
  );
}

/** The "│  " in front of a field's lines */
const GUTTER_WIDTH = 3;
/** Rows besides the questions: the reporter's top margin, the padding, the header and its gutter line, one spare */
const FORM_CHROME_ROWS = 5;

type FormLine = { field: number; key: string; node: React.ReactNode; rows: number };

function moreText(questions: number, lines: number): string {
  if (questions > 0) return `${questions} more ${questions === 1 ? 'question' : 'questions'}`;
  return `${lines} more ${lines === 1 ? 'line' : 'lines'}`;
}

/**
 * The lines to show when the questions don't fit: the focused question whole (or from its top when it's taller than the
 * window), then as many lines around it as fit, the next question first. Two rows go to the "more" lines.
 */
export function formWindow(lines: Array<{ field: number; rows: number }>, focused: number, available: number): { end: number; start: number } {
  const height = (from: number, to: number) => lines.slice(from, to).reduce((sum, l) => sum + l.rows, 0);
  if (height(0, lines.length) <= available) return { end: lines.length, start: 0 };

  const size = Math.max(1, available - 2);
  let start = Math.max(0, lines.findIndex((l) => l.field === focused));
  let end = start;
  while (end < lines.length && lines[end].field === focused && height(start, end + 1) <= size) end++;
  end = Math.max(end, start + 1);

  // Grow downwards first (the next question), then alternate
  let down = true;
  for (;;) {
    const canDown = end < lines.length && height(start, end + 1) <= size;
    const canUp = start > 0 && height(start - 1, end) <= size;
    if (!canDown && !canUp) break;
    if ((down && canDown) || !canUp) end++;
    else start--;
    down = !down;
  }

  return { end, start };
}

/** A field's lines: the question, and when focused its description and input; an error; the gutter after it */
function fieldLines({ field, answers, isFocused, cursor, descriptionLimit, error, index, suggestions, width }: {
  /** Description lines to show at most; the last one ends with … */
  descriptionLimit?: number;
  field: VariableFormField;
  answers: Answers;
  isFocused: boolean;
  cursor?: number;
  error?: string;
  index: number;
  /** The focused question's suggestions (folder and file questions) */
  suggestions?: { chosen: boolean; isLoading: boolean; shown?: Suggestions };
  width: number;
}): FormLine[] {
  const answer = answers[field.name];
  const hasAnswer = answer !== undefined && answer !== '' && !(Array.isArray(answer) && answer.length === 0 && field.default === undefined);
  const marker = error ? '▲' : isFocused ? '◆' : hasAnswer || field.default !== undefined ? '◇' : '○';
  const markerColor = error ? 'red' : isFocused ? ACCENT : hasAnswer ? SUCCESS : GUTTER;
  const lines: FormLine[] = [];
  const add = (key: string, node: React.ReactNode, rows = 1) => lines.push({ field: index, key: `${field.name}-${key}`, node, rows });
  const gutter = (node: React.ReactNode) => <Text><Text color={GUTTER}>│  </Text>{node}</Text>;

  add('title', <Text wrap="truncate-end">
    <Text color={markerColor}>{marker}  </Text>
    <Text bold={isFocused} color={isFocused ? ACCENT : undefined}>{field.label ?? field.name}</Text>
    {isRequired(field) && <Text color='red'> *</Text>}
    {isFocused && field.label && field.label !== field.name && <Text {...MUTED}>  {field.name}</Text>}
    {!isFocused && <Text>  {summary(field, answer)}</Text>}
    {isFocused && field.valueType !== VariableValueType.TEXT && <Text {...MUTED}>  {typeLabel(field)}</Text>}
  </Text>);

  if (isFocused && (field.description || field.implicit)) {
    let description = wrapWords(field.description ?? 'Used in the config without a variable block', width);
    if (descriptionLimit !== undefined && description.length > descriptionLimit) {
      description = description.slice(0, descriptionLimit);
      description[description.length - 1] = `${[...description.at(-1)!].slice(0, width - 1).join('')}…`;
    }

    for (const [idx, line] of description.entries()) {
      add(`description-${idx}`, gutter(<Text {...MUTED}>{line}</Text>));
    }
  }

  if (isFocused) {
    const options = selectOptions(field);
    if (options) {
      for (const [idx, row] of optionRows(options, width).entries()) {
        add(`options-${idx}`, gutter(<OptionRow answers={answers} cursor={cursor} field={field} options={options} row={row}/>));
      }
    } else {
      const text = answer === undefined ? '' : String(answer);
      add('input', gutter(<TextFieldInput answers={answers} field={field}/>), Math.max(1, Math.ceil((GUTTER_WIDTH + text.length + 12) / (width + GUTTER_WIDTH))));
      if (suggestions?.isLoading) {
        add('suggestions-loading', gutter(<SuggestionsLoading prefix={0}/>));
      } else if (suggestions?.shown) {
        const { shown } = suggestions;
        // ←/→ page through the suggestions: the row shows the page of the marked one
        add('suggestions', gutter(<SuggestionRow chosen={suggestions.chosen} items={shownPage(shown, Math.max(20, width - 2))} prefix={0} selected={shown.index} total={shown.items.length}/>));
        add('suggestion-keys', gutter(<SuggestionKeys chosen={suggestions.chosen} prefix={0}/>));
      }
    }
  }

  if (error) {
    for (const [idx, line] of wrapWords(error, width).entries()) add(`error-${idx}`, gutter(<Text color='red'>{line}</Text>));
  }

  add('gutter', <Gutter/>);
  return lines;
}

/** Splits the options into rows that fit the width, so a row never breaks in the middle of an option */
function optionRows(options: Array<{ label: string }>, width: number): number[][] {
  const rows: number[][] = [[]];
  let used = 0;
  for (const [idx, option] of options.entries()) {
    const size = 2 + [...option.label].length;
    const row = rows.at(-1)!;
    if (row.length > 0 && used + OPTION_GAP + size > width) {
      rows.push([idx]);
      used = size;
    } else {
      used += (row.length > 0 ? OPTION_GAP : 0) + size;
      row.push(idx);
    }
  }

  return rows;
}

const OPTION_GAP = 3;

function OptionRow({ field, answers, cursor, options, row }: {
  field: VariableFormField;
  answers: Answers;
  cursor?: number;
  options: Array<{ label: string; value: unknown }>;
  row: number[];
}) {
  const highlighted = cursor ?? defaultCursor(field, options, answers[field.name]);
  // Single choice: the highlighted option is the one that is picked when the field is left
  const selected = field.valueType === VariableValueType.MULTI_ENUM
    ? multiValue(field, answers)
    : [String(answers[field.name] ?? field.default ?? options[highlighted].value)];

  return (
    <Text>
      {row.map((idx, position) => {
        const option = options[idx];
        const isSelected = selected.includes(String(option.value));
        const isHighlighted = idx === highlighted;
        const symbol = field.valueType === VariableValueType.MULTI_ENUM
          ? (isSelected ? '■' : '□')
          : (isSelected ? '●' : '○');
        return (
          <Text key={option.label}>
            <Text color={isSelected ? ACCENT : GUTTER}>{symbol} </Text>
            <Text bold={isHighlighted} color={isHighlighted ? ACCENT : undefined} underline={isHighlighted && field.valueType === VariableValueType.MULTI_ENUM}>
              {option.label}
            </Text>
            {position < row.length - 1 && <Text>{' '.repeat(OPTION_GAP)}</Text>}
          </Text>
        );
      })}
    </Text>
  );
}

function TextFieldInput({ field, answers }: { field: VariableFormField; answers: Answers }) {
  const text = answers[field.name] === undefined ? '' : String(answers[field.name]);
  if (text === '') {
    return (
      <Text>
        <Text inverse> </Text>
        {field.default !== undefined && <Text {...MUTED}>{displayValue(field, field.default)}</Text>}
      </Text>
    );
  }

  return (
    <Text>
      <Text color={ACCENT}>{field.sensitive ? '•'.repeat(text.length) : text}</Text>
      <Text inverse> </Text>
      {isRemembered(field, answers[field.name]) && <Text {...MUTED}>  last used</Text>}
    </Text>
  );
}

function Gutter() {
  return <Text color={GUTTER}>│</Text>;
}

/** The value of a field that isn't focused: the answer, the default (dimmed) or nothing yet */
function summary(field: VariableFormField, answer: unknown): React.ReactNode {
  const isEmpty = answer === undefined || answer === '' || (Array.isArray(answer) && answer.length === 0);
  if (!isEmpty) {
    return (
      <Text>
        <Text bold>{displayValue(field, answer)}</Text>
        {isRemembered(field, answer) && <Text {...MUTED}>  last used</Text>}
      </Text>
    );
  }

  if (field.default !== undefined) {
    return <Text {...MUTED}>{displayValue(field, field.default)}</Text>;
  }

  return <Text {...MUTED}>—</Text>;
}

function displayValue(field: VariableFormField, value: unknown): string {
  if (field.sensitive) {
    return '••••••••';
  }

  if (field.valueType === VariableValueType.BOOLEAN) {
    return value === true || value === 'true' ? 'Yes' : 'No';
  }

  const text = formatVariableValue(value as never);
  return text === '' ? 'none' : text;
}

function typeLabel(field: VariableFormField): string {
  switch (field.valueType) {
    case VariableValueType.MULTI_ENUM: {
      return 'pick any';
    }

    case VariableValueType.NUMBER: {
      return 'number';
    }

    case VariableValueType.DIRECTORY: {
      return 'folder';
    }

    case VariableValueType.FILE: {
      return 'file';
    }

    default: {
      return '';
    }
  }
}

/** Variables without a default need an answer, as the form validates them: their question is followed by a red * */
function isRequired(field: VariableFormField): boolean {
  return field.default === undefined;
}

/** Folder and file questions: typed like text, with the paths of this machine suggested */
function isPath(field: VariableFormField): boolean {
  return field.valueType === VariableValueType.DIRECTORY || field.valueType === VariableValueType.FILE;
}

/** The answers with the field's answer saved without a trailing / when it is a path */
function withTrimmedPath(field: VariableFormField, answers: Answers): Answers {
  const answer = answers[field.name];
  if (!isPath(field) || typeof answer !== 'string') return answers;
  const trimmed = withoutTrailingSlash(answer);
  return trimmed === answer ? answers : { ...answers, [field.name]: trimmed };
}

function hints(field: VariableFormField | undefined, isLast: boolean, chosen: boolean): Array<[key: string, action: string]> {
  // A suggestion chosen with the arrows is taken and the focus stays
  const next: [string, string] = ['enter', chosen ? 'pick' : isLast ? 'continue' : 'next'];
  const cancel: [string, string] = ['ctrl+c', 'cancel'];
  switch (field?.valueType) {
    case VariableValueType.ENUM:
    case VariableValueType.BOOLEAN: {
      return [['←→', 'choose'], ['↑↓', 'move'], next, cancel];
    }

    case VariableValueType.MULTI_ENUM: {
      return [['←→', 'move'], ['space', 'select'], ['↑↓', 'next field'], next, cancel];
    }

    default: {
      return [['↑↓', 'move'], ['ctrl+u', 'clear'], next, cancel];
    }
  }
}

function selectOptions(field: VariableFormField): Array<{ label: string; value: unknown }> | null {
  if (field.valueType === VariableValueType.BOOLEAN) {
    return [{ label: 'Yes', value: true }, { label: 'No', value: false }];
  }

  if (field.valueType === VariableValueType.ENUM || field.valueType === VariableValueType.MULTI_ENUM) {
    return (field.options ?? []).map((o) => ({ label: o, value: o }));
  }

  return null;
}

/** The answer is still the one of the previous run */
function isRemembered(field: VariableFormField, answer: unknown): boolean {
  return field.remembered !== undefined && JSON.stringify(answer) === JSON.stringify(field.remembered);
}

function defaultCursor(field: VariableFormField, options: Array<{ value: unknown }>, answer?: unknown): number {
  const value = answer ?? field.default;
  const defaultValue = Array.isArray(value) ? value[0] : value;
  return Math.max(0, options.findIndex((o) => String(o.value) === String(defaultValue)));
}

function multiValue(field: VariableFormField, answers: Answers): string[] {
  const answer = answers[field.name];
  if (Array.isArray(answer)) {
    return answer.map(String);
  }

  return Array.isArray(field.default) ? field.default.map(String) : [];
}
