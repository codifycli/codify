import fs from 'node:fs/promises';

import type { ResolvedVariable } from '../variables/variable-resolver.js';

import { MissingParametersResolver, PARAMETER_VALUES_FILE_ENV, type RunContext } from '../common/resolve-missing-parameters.js';
import { DASHBOARD_RUN_ENV } from '../runs/last-run.js';
import { isSavedKey } from '../variables/saved-references.js';
import { type Session } from './socket-server.js';
import { terminalEnv } from './terminal.js';

const NAME_REGEX = /^[\w\-]+$/u;
const UUID_REGEX = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/iu;
const JWT_REGEX = /^[\w-]+\.[\w-]+\.[\w-]+$/u;

/** The values of the variables sent by the dashboard with a command (`variables` in the request body). */
export function parseVariableValues(body: Record<string, unknown>): ResolvedVariable[] {
  const { variables } = body;
  if (!variables || typeof variables !== 'object' || Array.isArray(variables)) {
    return [];
  }

  const isValue = (value: unknown) => ['boolean', 'number', 'string'].includes(typeof value)
    || (Array.isArray(value) && value.every((v) => ['boolean', 'number', 'string'].includes(typeof v)));

  return Object.entries(variables)
    .filter(([name, value]) => NAME_REGEX.test(name) && value !== '' && isValue(value))
    .map(([name, value]) => ({ scope: [], name, value: value as ResolvedVariable['value'] }));
}

/**
 * The document being run (for secrets.file.*), the saved secrets the user approved on the dashboard for this run
 * (they are not asked again in the terminal) and the token of the person signed in to the dashboard (saved variables
 * and secrets resolve as them, see LoginHelper.useRunLogin). Anything malformed is ignored.
 */
export function parseRunContext(body: Record<string, unknown>): RunContext {
  const documentId = typeof body?.documentId === 'string' && UUID_REGEX.test(body.documentId) ? body.documentId : undefined;
  const approvedSecrets = Array.isArray(body?.approvedSecrets)
    ? body.approvedSecrets.filter((key): key is string => typeof key === 'string' && isSavedKey(key))
    : undefined;
  const accessToken = typeof body?.accessToken === 'string' && body.accessToken.length < 8192 && JWT_REGEX.test(body.accessToken)
    ? body.accessToken
    : undefined;

  return {
    ...(documentId ? { documentId } : {}),
    ...(approvedSecrets && approvedSecrets.length > 0 ? { approvedSecrets } : {}),
    ...(accessToken ? { accessToken } : {}),
  };
}

/**
 * The environment of a command started from the dashboard. Values of variables are passed through a private values
 * file (never on the command line, they can be sensitive). Values that are not sent are asked in the terminal.
 */
export async function commandEnv(body: Record<string, unknown>, session: Session): Promise<NodeJS.ProcessEnv> {
  const variables = parseVariableValues(body);
  const context = parseRunContext(body);
  const env = { ...process.env, ...runEnv(session), [DASHBOARD_RUN_ENV]: '1' };
  if (variables.length === 0 && !context.documentId && !context.approvedSecrets && !context.accessToken) {
    return terminalEnv(env);
  }

  const { dir, file } = await MissingParametersResolver.writeValuesToTempDir([], variables, context);
  session.additionalData.valuesDir = dir;
  return terminalEnv({ ...env, [PARAMETER_VALUES_FILE_ENV]: file });
}

/** The page shows the run itself: where the run connects to. Nothing is drawn, so there is no theme to detect or notice to print. */
function runEnv(session: Session): NodeJS.ProcessEnv {
  return session.run ? { ...session.run.env(), CODIFY_DISABLE_UPDATE_NOTIFIER: '1', CODIFY_THEME: 'light' } : {};
}

export async function removeVariableValues(session: Session): Promise<void> {
  if (!session.additionalData.valuesDir) {
    return;
  }

  await fs.rm(session.additionalData.valuesDir as string, { recursive: true, force: true });
  delete session.additionalData.valuesDir;
}

/** The request body without the values of the variables and the dashboard's token (for logging) */
export function withoutVariableValues(body: Record<string, unknown>): Record<string, unknown> {
  const { accessToken, variables, ...rest } = body ?? {};
  return {
    ...rest,
    ...(variables ? { variables: Object.keys(variables) } : {}),
    ...(accessToken === undefined ? {} : { accessToken: '[hidden]' }),
  };
}
