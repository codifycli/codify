import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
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

  constructor(argv = process.argv.slice(2), cwd = process.cwd(), env: NodeJS.ProcessEnv = process.env) {
    this.run = {
      version: 1,
      argv: withoutSecrets(argv),
      cwd,
      env: Object.fromEntries(CARRIED_ENV.flatMap((name) => (env[name] ? [[name, env[name] as string]] : []))),
      startedAt: new Date().toISOString(),
      status: 'running',
      failed: [],
      notApplied: [],
    };
  }

  started(): void {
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
