import * as path from 'node:path';

/**
 * Env files are blocked for the agent (path-guard.ts): their contents never go to the model. It only gets the names of
 * their variables, and save_document stores a whole file as a secret without showing it.
 */

const ENV_FILE = /^\.env(\..+)?$|^\.dev\.vars(\..+)?$|^[\w-]+\.env$/i;
// Committed files that list the variables a project needs
const EXAMPLE = /(example|sample|template|dist|defaults?)$/i;
const ASSIGNMENT = /^\s*(?:export\s+)?([A-Za-z_][\w.-]*)\s*=(.*)$/;

export function isEnvFile(filePath: string): boolean {
  return ENV_FILE.test(path.basename(filePath));
}

export function isExampleEnvFile(filePath: string): boolean {
  return EXAMPLE.test(path.basename(filePath));
}

/** The names of the variables an env file sets, never a value. Lines inside a quoted multi-line value are skipped. */
export function envFileKeys(contents: string): string[] {
  const keys = new Set<string>();
  let openQuote: string | undefined;

  for (const line of contents.split(/\r?\n/)) {
    if (openQuote) {
      if (line.includes(openQuote)) openQuote = undefined;
      continue;
    }

    const match = ASSIGNMENT.exec(line);
    if (!match) continue;
    keys.add(match[1]);

    const value = match[2].trim();
    const quote = value[0];
    if ((quote === '"' || quote === "'" || quote === '`') && !value.slice(1).includes(quote)) openQuote = quote;
  }

  return [...keys];
}
