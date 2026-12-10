import { chalk } from './palette.js';

import type { TemplateCommandApprovalRequest } from '../templates/template-command-approval.js';
import type { SecretsApprovalRequest } from '../variables/secrets-approval.js';

import { parameterLabel } from './parameter-label.js';
import { formatEntry } from './plan-pretty-printer.js';
import { highlightShell } from './shell-highlight.js';
// Columns of the step gutter (`│` and two spaces, STEP_GUTTER_WIDTH in theme.tsx)
const STEP_GUTTER_WIDTH = 3;

/**
 * An approval prompt in parts, so the Default reporter can show it as a step (title, lines behind the gutter, then the
 * question) and the Plain reporter as text.
 */
export type ApprovalMessage = {
  title: string;
  lines: string[];
  question: string;
}

// Labels of an action's parameters (the others use parameterLabel)
const ACTION_LABELS: Record<string, string> = {
  action: 'Runs',
  condition: 'Skip if',
  cwd: 'In',
};

// Parameters holding a shell command, shown highlighted and split over lines
const COMMAND_PARAMETERS = new Set(['action', 'condition']);

const INDENT = '  ';

/** Changes (or commands) from templates that need the user's OK. Shared by the reporters. */
export function templateCommandApproval(
  requests: TemplateCommandApprovalRequest[],
  columns = process.stdout.columns ?? 100,
): ApprovalMessage {
  // The lines are shown behind the step gutter
  const width = Math.max(40, columns - STEP_GUTTER_WIDTH);
  const isOnlyCommands = requests.every((r) => !r.reason);
  const count = requests.length;
  const noun = isOnlyCommands ? (count === 1 ? 'command' : 'commands') : (count === 1 ? 'change' : 'changes');

  const lines: string[] = [];
  for (const request of requests) {
    lines.push(`${chalk.bold(request.resourceId)}  ${chalk.dim(request.templates.map((t) => t.replaceAll(' > ', ' › ')).join(', '))}`);

    const isCommand = !request.reason;
    const isSudo = request.parameters.some((p) => p.name === 'requiresRoot' && p.value === true);
    if (isCommand) {
      lines.push(INDENT + (isSudo ? chalk.red('Runs a command with sudo') : chalk.yellow('Runs a command')));
    } else {
      lines.push(INDENT + chalk.yellow(request.reason!));
    }

    // requiresRoot is said by the line above
    const parameters = request.parameters.filter((p) => !(isCommand && p.name === 'requiresRoot'));
    const label = (name: string) => (isCommand ? ACTION_LABELS[name] : undefined) ?? parameterLabel(name);
    const labelWidth = Math.max(0, ...parameters.map((p) => label(p.name).length));

    for (const { name, value } of parameters) {
      if (isCommand && COMMAND_PARAMETERS.has(name) && typeof value === 'string') {
        const prefix = `${INDENT}${label(name).padEnd(labelWidth)}  `;
        const commandLines = highlightShell(value, width - prefix.length);
        lines.push(...commandLines.map((line, idx) => (idx === 0 ? prefix : ' '.repeat(prefix.length)) + line));
      } else {
        lines.push(...formatEntry(label(name), value, labelWidth, INDENT, width));
      }
    }

    lines.push('');
  }

  if (requests.some((r) => !r.reason && r.parameters.some((p) => p.name === 'condition'))) {
    lines.push(chalk.dim('Skip if checks run while planning, before you confirm.'));
  }

  lines.push(chalk.dim('Only approve templates you trust. Remembered until the template or the change is different.'));

  return {
    title: `${chalk.bold('Approve')}  ${chalk.yellow(`${count} ${noun} from templates`)} ${chalk.dim(count === 1 ? 'needs your OK' : 'need your OK')}`,
    lines,
    question: isOnlyCommands
      ? `Allow ${count === 1 ? 'this command' : `these ${count} commands`} to run?`
      : `Allow ${count === 1 ? 'this change' : `these ${count} changes`}?`,
  };
}

/** Saved secrets a run is about to use. Shared by the reporters. */
export function secretsApproval(requests: SecretsApprovalRequest[]): ApprovalMessage {
  const count = requests.length;
  const lines: string[] = [];

  for (const request of requests) {
    lines.push(
      `${chalk.bold(request.key)}  ${chalk.dim(request.description)}`,
      ...formatEntry('Used by', request.usedBy, 7, INDENT, Math.max(40, (process.stdout.columns ?? 100) - STEP_GUTTER_WIDTH)),
      '',
    );
  }

  lines.push(chalk.dim('Their values are only used for this run and are hidden in the output. Remembered for this config.'));

  return {
    title: `${chalk.bold('Approve')}  ${chalk.yellow(count === 1 ? '1 saved secret' : `${count} saved secrets`)} ${chalk.dim('for this config')}`,
    lines,
    question: `Allow this config to use ${count === 1 ? 'this secret' : 'these secrets'}?`,
  };
}

/** The prompt as text, for the Plain reporter and logs */
export function approvalText(message: ApprovalMessage): string {
  return [message.title, '', ...message.lines, '', chalk.bold(message.question)].join('\n');
}

/** The message shown when commands from templates need to be approved, as text */
export function formatTemplateCommandApproval(requests: TemplateCommandApprovalRequest[]): string {
  return approvalText(templateCommandApproval(requests));
}

/** The message shown when a run is about to use saved secrets, as text */
export function formatSecretsApproval(requests: SecretsApprovalRequest[]): string {
  return approvalText(secretsApproval(requests));
}
