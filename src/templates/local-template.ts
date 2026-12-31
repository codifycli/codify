import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { TemplateError } from '../common/errors.js';
import { CODIFY_FILE_REGEX } from '../parser/index.js';

/** File types the parser reads (see FileReader) */
const SUPPORTED_EXTENSIONS = new Set(['.json', '.jsonc', '.json5', '.yaml']);

/**
 * Where the declarations of a file may include codify files of this machine from. Local files and the config that is
 * run can (relative paths start at `dir`). Registry templates and dashboard documents included as templates can't:
 * a template someone else published must not reach into the files of the machine it runs on.
 */
export type IncludeBase =
  | { dir: string; local: true }
  | { local: false };

/** A local include whose file doesn't exist yet (ex: in a repository the same apply clones). Planned in a later round. */
export type DeferredTemplate = {
  // As declared (ex: ./api/codify.jsonc)
  source: string;
  // The absolute file or folder it points to
  path: string;
};

/** `./api/codify.jsonc`, `../shared`, `~/code/app`, `/abs/codify.jsonc` */
export function isLocalTemplateSource(source: string): boolean {
  return /^(?:\.{1,2}|~)?\//u.test(source);
}

/** The absolute path a local source points to. `~/` is the home folder, relative paths start at `baseDir`. */
export function resolveLocalTemplatePath(source: string, baseDir: string, homeDir = os.homedir()): string {
  if (source.startsWith('~/')) {
    return path.resolve(homeDir, source.slice(2));
  }

  return path.resolve(baseDir, source);
}

/**
 * The codify file a local source points to: the file itself, or the codify file in a folder (`codify.jsonc`,
 * `setup.codify.json`, ...). Undefined when there is none yet. Throws when a folder holds more than one.
 */
export async function findLocalTemplateFile(source: string, resolved: string): Promise<string | undefined> {
  const stat = await fs.stat(resolved).catch(() => undefined);
  if (!stat) {
    return undefined;
  }

  if (!stat.isDirectory()) {
    if (!SUPPORTED_EXTENSIONS.has(path.extname(resolved))) {
      throw new TemplateError(source, `${resolved} isn't a codify file. Use a .jsonc, .json, .json5 or .yaml file.`);
    }

    return resolved;
  }

  const files = (await fs.readdir(resolved)).filter((name) => CODIFY_FILE_REGEX.test(name)).sort();
  if (files.length > 1) {
    throw new TemplateError(source, `${resolved} has more than one codify file (${files.join(', ')}). Point to one of them, ex: "${path.posix.join(source, files[0])}".`);
  }

  return files.length === 1 ? path.join(resolved, files[0]) : undefined;
}

/**
 * The label of a local include, used to name its variables (ex: api.port). The folder name for a codify file
 * (`./api/codify.jsonc` -> api), else the last part of the path (`~/code/web` -> web).
 */
export function localTemplateLabel(source: string): string {
  const parts = source.split('/').filter((p) => p !== '' && p !== '.' && p !== '..' && p !== '~');
  const last = parts.at(-1) ?? 'local';
  const isCodifyFile = CODIFY_FILE_REGEX.test(last) && parts.length > 1;
  return isCodifyFile ? parts.at(-2)! : last;
}

/** `~/code/api` instead of `/Users/me/code/api` */
export function displayPath(absolutePath: string, homeDir = os.homedir()): string {
  return absolutePath === homeDir || absolutePath.startsWith(homeDir + path.sep)
    ? '~' + absolutePath.slice(homeDir.length)
    : absolutePath;
}
