import { chmodSync, copyFileSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type { ApplyResult } from '../entities/apply-result.js';

/**
 * The last apply, install, uninstall or destroy, so that `codify retry` (alias `resume`) can run it again: after a
 * failure, after a restart a resource asked for (WSL), or after the run was stopped. Running it again plans everything
 * again: what was applied is a no-op, what failed, was skipped or wasn't reached is planned and applied.
 */
export interface LastRun {
  // The arguments of the command (ex: ['install', 'nvm', '-y']), without a sudo password
  argv: string[];
  // Where it ran: a codify file is found relative to it
  cwd: string;
  // The dashboard document a run started from the dashboard was made from (for secrets.file.*)
  documentId?: string;
  // Variables that change what the run uses (CARRIED_ENV)
  env: Record<string, string>;
  // Resources that failed
  failed: string[];
  finishedAt?: string;
  // Resources that weren't applied because a resource asked for a restart, or skipped after a failure
  notApplied: string[];
  // A resource asked for a restart (its type and reason)
  reboot?: { reason?: string; resourceType?: string };
  startedAt: string;
  // running: the process ended without saying how it went (closed, killed, the machine restarted)
  status: 'failed' | 'reboot' | 'running' | 'succeeded';
  version: 1;
}

/** Variables the resumed run needs to plan with the same plugins and services */
export const CARRIED_ENV = ['CODIFY_BETA', 'CODIFY_API_URL'];

/**
 * Set for commands started from the dashboard: their codify file is a temporary one, removed when they end, so the run
 * is saved with a copy of it (setupFile).
 */
export const DASHBOARD_RUN_ENV = 'CODIFY_DASHBOARD_RUN';

/**
 * How many arguments at the end were given to `codify retry`. They are only for that run: a saved -y would apply the
 * next retry without asking.
 */
export const RETRY_FLAGS_ENV = 'CODIFY_RETRY_FLAGS';

/** Flags whose value is a secret: never saved, the resumed run asks again */
const SECRET_FLAGS = new Set(['-S', '--sudoPassword']);

/** The arguments without secrets (`-S <password>`, `-S<password>`, `--sudoPassword=<password>`) */
export function withoutSecrets(argv: string[]): string[] {
  const result: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (SECRET_FLAGS.has(arg)) {
      i++;
      continue;
    }

    if (arg.startsWith('--sudoPassword=') || (arg.startsWith('-S') && !arg.startsWith('--'))) {
      continue;
    }

    result.push(arg);
  }

  return result;
}

let fileOverride: null | string = null;

// What the browser picked in this run, as the command it stands for (see pickedCommand)
let picked: null | string[] = null;

/** Flags whose value is the next argument: kept with it when the command is replaced */
const VALUE_FLAGS = new Set(['--var', '-o', '--output']);

/** Flags that only choose what the browser shows or how a target is read: the picked command doesn't take them */
const PICK_FLAGS = new Set(['--templates', '--resources', '--resource', '-r', '--template', '-t']);

/**
 * The browser picked what to apply (codify browse, codify install without a target or with one it couldn't find, codify
 * apply without a codify file): the run is saved as that command (`install @codify/nodejs nvm`, `apply <setup id>`)
 * with the flags of the original one, so a retry applies it again instead of opening the browser.
 */
export function pickedCommand(command: string[]): void {
  picked = command;
}

/** The flags of `argv` (with the values of VALUE_FLAGS), without its command and arguments */
export function flagsOf(argv: string[]): string[] {
  const flags: string[] = [];
  for (let i = 1; i < argv.length; i++) {
    if (!argv[i].startsWith('-') || PICK_FLAGS.has(argv[i])) continue;
    flags.push(argv[i]);
    if (VALUE_FLAGS.has(argv[i]) && i + 1 < argv.length) flags.push(argv[++i]);
  }

  return flags;
}

export const LastRunStore = {
  /** Tests: where the run is kept. Under Vitest nothing is saved without one. */
  useFile(file: null | string): void {
    fileOverride = file;
  },

  file(): null | string {
    if (fileOverride) return fileOverride;
    if (process.env.VITEST) return null;
    return path.join(os.homedir(), '.codify', 'last-run.json');
  },

  /** The copy of the setup of a run started from the dashboard */
  setupFile(): null | string {
    const file = this.file();
    return file && path.join(path.dirname(file), 'last-run.codify.jsonc');
  },

  /** Copies the codify file of a run from the dashboard (`-p <file>`) and returns the arguments that use the copy */
  keepSetup(argv: string[]): string[] {
    const setupFile = this.setupFile();
    const idx = argv.indexOf('-p') + 1;
    if (!setupFile || idx === 0 || !argv[idx]) return argv;
    try {
      mkdirSync(path.dirname(setupFile), { recursive: true });
      const temporary = `${setupFile}.${process.pid}.tmp`;
      copyFileSync(argv[idx], temporary);
      chmodSync(temporary, 0o600);
      renameSync(temporary, setupFile);
      return argv.map((arg, i) => (i === idx ? setupFile : arg));
    } catch {
      return argv;
    }
  },

  /** The copy is only kept while the last run is the one that uses it */
  removeUnusedSetup(argv: string[]): void {
    const setupFile = this.setupFile();
    if (!setupFile || argv.includes(setupFile)) return;
    try {
      rmSync(setupFile, { force: true });
    } catch {
      // Never a reason to stop an apply
    }
  },

  read(): LastRun | null {
    const file = this.file();
    if (!file) return null;
    try {
      const run = JSON.parse(readFileSync(file, 'utf8')) as LastRun;
      return run?.version === 1 && Array.isArray(run.argv) ? run : null;
    } catch {
      return null;
    }
  },

  write(run: LastRun): void {
    const file = this.file();
    if (!file) return;
    try {
      mkdirSync(path.dirname(file), { recursive: true });
      // Written whole, then renamed: a process killed mid-write leaves the previous run
      const temporary = `${file}.${process.pid}.tmp`;
      writeFileSync(temporary, JSON.stringify(run, null, 2), { mode: 0o600 });
      renameSync(temporary, file);
      chmodSync(file, 0o600);
    } catch {
      // Not being able to retry later doesn't stop this run
    }
  },
};

/** Records one run: `started()` before the apply, `finished(result)` once it's done */
export class RunRecorder {
  private run: LastRun;
  private readonly fromDashboard: boolean;

  constructor(argv = process.argv.slice(2), cwd = process.cwd(), env: NodeJS.ProcessEnv = process.env) {
    this.fromDashboard = Boolean(env[DASHBOARD_RUN_ENV]);
    const retryFlags = Number(env[RETRY_FLAGS_ENV] ?? 0);
    // Not for what this run starts
    delete env[DASHBOARD_RUN_ENV];
    delete env[RETRY_FLAGS_ENV];
    this.run = {
      version: 1,
      argv: withoutSecrets(retryFlags > 0 ? argv.slice(0, -retryFlags) : argv),
      cwd,
      env: Object.fromEntries(CARRIED_ENV.flatMap((name) => (env[name] ? [[name, env[name] as string]] : []))),
      startedAt: new Date().toISOString(),
      status: 'running',
      failed: [],
      notApplied: [],
    };
  }

  /** `documentId`: the dashboard document being run, when there is one */
  started(documentId?: string): void {
    if (documentId) this.run.documentId = documentId;
    if (this.fromDashboard) this.run.argv = LastRunStore.keepSetup(this.run.argv);
    LastRunStore.removeUnusedSetup(this.run.argv);

    if (picked) {
      this.run = { ...this.run, argv: [...picked, ...flagsOf(this.run.argv)] };
      picked = null;
    }

    LastRunStore.write(this.run);
  }

  finished(result: ApplyResult): void {
    const failed = result.entries.filter((e) => e.status === 'failed').map((e) => e.id);
    const skipped = result.entries.filter((e) => e.status === 'skipped').map((e) => e.id);
    this.run = {
      ...this.run,
      finishedAt: new Date().toISOString(),
      status: result.reboot ? 'reboot' : failed.length > 0 ? 'failed' : 'succeeded',
      failed,
      notApplied: [...new Set([...(result.reboot?.notApplied ?? []), ...skipped])],
      ...(result.reboot && { reboot: { reason: result.reboot.reason, resourceType: result.reboot.resourceType } }),
    };
    LastRunStore.write(this.run);
  }
}
