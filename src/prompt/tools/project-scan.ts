import type { Dirent } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { envFileKeys, isEnvFile, isExampleEnvFile } from './env-files.js';
import { expandHome, isBlockedPath, resolveAllowedPath } from './path-guard.js';

/*
 * scan_project: everything the agent needs to write a config that sets a project up again, in one call: its git
 * remotes, file tree, the files that say how it is installed (package.json, .nvmrc, docker-compose.yml, README...) and
 * the names of the variables in its env files.
 */

const MAX_TREE_DEPTH = 3;
const MAX_TREE_ENTRIES = 300;
const MAX_DEPTH = 5;
const MAX_DIRECTORIES = 3000;
const MAX_FILE_CHARS = 6000;
const MAX_TOTAL_CHARS = 60_000;
const MAX_SEARCHED_DIRECTORIES = 20_000;
const SEARCH_DEPTH = 4;

const SKIPPED = new Set([
  '.cache', '.git', '.gradle', '.idea', '.mypy_cache', '.next', '.nuxt', '.pytest_cache', '.terraform', '.tox', '.turbo',
  '.venv', '.wrangler', '__pycache__', 'build', 'coverage', 'DerivedData', 'dist', 'node_modules', 'Pods', 'target',
  'vendor', 'venv',
]);

/** The files that say what a project needs, most useful first */
const SETUP_FILES: RegExp[] = [
  /^readme(\.(md|mdx|rst|txt))?$/i,
  /^(package|composer|deno)\.jsonc?$/,
  /^\.(nvmrc|node-version|python-version|ruby-version|java-version|go-version|tool-versions|terraform-version|sdkmanrc)$/,
  /^(\.?mise|rust-toolchain|pyproject|Cargo|wrangler)\.toml$/,
  /^(rust-toolchain|go\.mod|Gemfile|Pipfile|Brewfile|Procfile(\.dev)?|Makefile|[Jj]ustfile|Tiltfile|Podfile)$/,
  /^requirements[\w-]*\.txt$/,
  /^(docker-)?compose[\w.-]*\.ya?ml$/,
  /^(pnpm-workspace\.yaml|turbo\.json|nx\.json|wrangler\.jsonc?|pubspec\.yaml|environment\.ya?ml)$/,
  /^(contributing|development|setup|install)\.md$/i,
  /^.*codify.*\.(jsonc?|json5|ya?ml)$/,
];

export interface GitRepository {
  directory: string;
  /** The URL of `origin` (or of the first remote), without credentials. Missing: it was never pushed anywhere. */
  remote?: string;
  branch?: string;
}

export interface ProjectScan {
  directory: string;
  git: GitRepository[];
  tree: string[];
  files: Array<{ contents: string; path: string; truncated?: boolean }>;
  /** Names only: the values stay on the machine */
  envFiles: Array<{ example?: boolean; path: string; variables: string[] }>;
  truncated?: boolean;
}

export type ScanProjectResult = { error: string } | { matches: string[]; note: string } | ProjectScan;

export async function scanProjectTool(args: { project: string }, options: { cwd?: string; home?: string } = {}): Promise<ScanProjectResult> {
  const cwd = options.cwd ?? process.cwd();
  const home = options.home ?? os.homedir();
  const project = args.project.trim() || '.';

  if (project === '.' || project === '..' || project === '~' || /[/\\]/.test(project)) {
    return scanDirectory(await resolveAllowedPath(path.resolve(cwd, expandHome(project))));
  }

  const matches = await findProjects(project, { cwd, home });
  if (matches.length === 0) {
    return { error: `No folder named "${project}" was found in the current folder or the home folder. Ask the user where the project is and pass its path.` };
  }

  if (matches.length > 1) {
    return { matches, note: 'Several folders match. Ask the user which one they mean, then pass its path.' };
  }

  return scanDirectory(await resolveAllowedPath(matches[0]));
}

const normalizeName = (name: string) => name.toLowerCase().replaceAll(/[\s._-]/g, '');

/** Folders with the project's name: the current folder and its parents first, then the home folder */
export async function findProjects(name: string, { cwd, home }: { cwd: string; home: string }): Promise<string[]> {
  const wanted = normalizeName(name);
  if (!wanted) return [];

  // The project the user is in, whatever other folders have the same name
  for (let dir = cwd; path.dirname(dir) !== dir; dir = path.dirname(dir)) {
    if (normalizeName(path.basename(dir)) === wanted) return [dir];
  }

  // On macOS these open a permission dialog for the terminal: only looked into when the rest has nothing
  const askFirst = new Set(['Desktop', 'Documents', 'Downloads'].map((d) => path.join(home, d)));
  const passes: Array<{ roots: string[]; skip: Set<string> }> = [
    { roots: [cwd], skip: new Set() },
    { roots: [home], skip: askFirst },
    { roots: [...askFirst], skip: new Set() },
  ];

  let partial: string[] = [];
  for (const { roots, skip } of passes) {
    const found = await searchFolders(roots, skip, wanted);
    if (found.exact.length > 0) return found.exact.slice(0, 10);
    partial = [...partial, ...found.partial];
  }

  return [...new Set(partial)].slice(0, 10);
}

async function searchFolders(roots: string[], skip: Set<string>, wanted: string): Promise<{ exact: string[]; partial: string[] }> {
  const exact: string[] = [];
  const partial: string[] = [];
  let level = roots;
  let visited = 0;

  for (let depth = 0; depth < SEARCH_DEPTH && level.length > 0; depth++) {
    const next: string[] = [];
    for (const dir of level) {
      if (++visited > MAX_SEARCHED_DIRECTORIES) return { exact, partial };
      const entries = await readDirectory(dir);
      // Folders inside a repository are parts of it, not other projects (the root itself is searched)
      if (depth > 0 && entries.some((e) => e.name === '.git')) continue;

      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name === 'Library' || SKIPPED.has(entry.name) || skip.has(full)) continue;
        const normalized = normalizeName(entry.name);
        if (normalized === wanted) exact.push(full);
        else if (normalized.includes(wanted)) partial.push(full);
        next.push(full);
      }
    }

    // The closest matches are the likely ones
    if (exact.length > 0) break;
    level = next;
  }

  return { exact, partial };
}

async function scanDirectory(root: string): Promise<ProjectScan> {
  if (!(await fs.stat(root)).isDirectory()) {
    throw new Error(`${root} is not a directory.`);
  }

  const git: GitRepository[] = [];
  const tree: string[] = [];
  const setupFiles: Array<{ depth: number; path: string; rank: number }> = [];
  const envFiles: ProjectScan['envFiles'] = [];
  let truncated = false;
  let directories = 0;

  let level = [root];
  for (let depth = 0; depth <= MAX_DEPTH && level.length > 0; depth++) {
    const next: string[] = [];
    for (const dir of level) {
      if (++directories > MAX_DIRECTORIES) {
        truncated = true;
        break;
      }

      const entries = await readDirectory(dir);
      if (entries.some((e) => e.name === '.git')) {
        git.push({ directory: relative(root, dir), ...await readGitRepository(path.join(dir, '.git')) });
      }

      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        const full = path.join(dir, entry.name);
        const shown = relative(root, full);
        // Symlinks are not followed: they can point outside of the project
        if (entry.isDirectory()) {
          if (SKIPPED.has(entry.name) || isBlockedPath(full)) continue;
          next.push(full);
          if (depth < MAX_TREE_DEPTH) tree.push(`${shown}/`);
          continue;
        }

        if (!entry.isFile()) continue;
        if (depth < MAX_TREE_DEPTH) tree.push(shown);

        if (isEnvFile(entry.name)) {
          const contents = await fs.readFile(full, 'utf8').catch(() => '');
          envFiles.push({ path: shown, variables: envFileKeys(contents), ...(isExampleEnvFile(entry.name) ? { example: true } : {}) });
          continue;
        }

        const rank = SETUP_FILES.findIndex((pattern) => pattern.test(entry.name));
        if (rank !== -1 && !isBlockedPath(full)) setupFiles.push({ depth, path: full, rank });
      }
    }

    level = next;
  }

  // The root's files first, then by how much they say
  setupFiles.sort((a, b) => a.depth - b.depth || a.rank - b.rank);
  const files: ProjectScan['files'] = [];
  let total = 0;
  for (const file of setupFiles) {
    const contents = await fs.readFile(file.path, 'utf8').catch(() => '');
    if (!contents.trim() || contents.includes('\0')) continue;
    const kept = contents.slice(0, MAX_FILE_CHARS);
    if (total + kept.length > MAX_TOTAL_CHARS) {
      truncated = true;
      break;
    }

    total += kept.length;
    files.push({ path: relative(root, file.path), contents: kept, ...(kept.length < contents.length ? { truncated: true } : {}) });
  }

  return {
    directory: root,
    git,
    tree: tree.slice(0, MAX_TREE_ENTRIES),
    files,
    envFiles,
    ...(truncated || tree.length > MAX_TREE_ENTRIES ? { truncated: true } : {}),
  };
}

/** Read from git's files: on a Mac without the Command Line Tools, running `git` opens an install dialog */
async function readGitRepository(gitPath: string): Promise<{ branch?: string; remote?: string }> {
  let gitDir = gitPath;
  let commonDir = gitPath;
  // A worktree or a submodule: `.git` is a file with the path of the real folder
  const pointer = /^gitdir:\s*(.+)$/m.exec(await fs.readFile(gitPath, 'utf8').catch(() => ''));
  if (pointer) {
    gitDir = path.resolve(path.dirname(gitPath), pointer[1].trim());
    const common = await fs.readFile(path.join(gitDir, 'commondir'), 'utf8').catch(() => undefined);
    commonDir = common ? path.resolve(gitDir, common.trim()) : gitDir;
  }

  const head = await fs.readFile(path.join(gitDir, 'HEAD'), 'utf8').catch(() => '');
  const branch = /^ref: refs\/heads\/(.+)$/m.exec(head)?.[1].trim();
  const remote = remoteUrl(await fs.readFile(path.join(commonDir, 'config'), 'utf8').catch(() => ''));
  return { ...(remote ? { remote } : {}), ...(branch ? { branch } : {}) };
}

/** The URL of `origin`, else of the first remote, without the user name and token an https URL can hold */
export function remoteUrl(gitConfig: string): string | undefined {
  const remotes = new Map<string, string>();
  let current: string | undefined;
  for (const line of gitConfig.split(/\r?\n/)) {
    const section = /^\s*\[(.+)]\s*$/.exec(line);
    if (section) {
      current = /^remote "(.+)"$/.exec(section[1])?.[1];
      continue;
    }

    const url = /^\s*url\s*=\s*(.+?)\s*$/.exec(line)?.[1];
    if (current && url && !remotes.has(current)) remotes.set(current, url);
  }

  const url = remotes.get('origin') ?? [...remotes.values()][0];
  return url?.replace(/^(https?:\/\/)[^/@]*@/i, '$1');
}

async function readDirectory(dir: string): Promise<Dirent[]> {
  return fs.readdir(dir, { withFileTypes: true }).catch(() => []);
}

/** With forward slashes, also on Windows: these paths end up in configs that are used on other machines */
function relative(root: string, target: string): string {
  return path.relative(root, target).replaceAll(path.sep, '/') || '.';
}
