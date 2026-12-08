import type { VariableValue } from '@codifycli/schemas';

import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { ctx } from '../events/context.js';
import { Settings } from '../settings/settings.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Answers older than this are forgotten by default: they are a shortcut for re-runs, not a history */
export const REMEMBER_FOR_MS = 3 * DAY_MS;

/** How long answers are kept: the Remember answers setting (1, 3 or 7 days; 0 when it is off) */
export function rememberForMs(): number {
  const setting = Settings.get('remember-answers');
  return setting === 'off' ? 0 : Number.parseInt(setting, 10) * DAY_MS;
}

type Entry = { updatedAt: number; values: Record<string, VariableValue> };
type StoreFile = { entries: Record<string, Entry>; version: 1 };

/** Where answers come from and go to. Implemented by {@link RememberedAnswers}. */
export interface AnswerMemory {
  get(key: string, name: string): undefined | VariableValue;
  set(key: string, name: string, value: VariableValue): void;
  delete(key: string, name: string): void;
}

/**
 * The answers the user gave to the variables of a template or file in the last 3 days (the Remember answers setting). They are offered as the
 * defaults the next time the same variables are asked (ex: running a template again, or `codify uninstall <template>`
 * right after `codify install <template>`). Only for interactive runs: scripts get the same values every time.
 *
 * Keyed by the template (without its version: answers carry over to new versions) or by the file, then by the name of
 * the variable. Sensitive values are never stored (see VariableResolver).
 */
export class RememberedAnswers implements AnswerMemory {
  private changed = false;

  private constructor(
    private readonly filePath: string,
    private readonly entries: Record<string, Entry>,
    private readonly now: () => number,
  ) {}

  static defaultStorePath(): string {
    return path.join(os.homedir(), '.codify', 'variable-answers.json');
  }

  /** Reads the store, without the expired answers. A missing or unreadable store is empty. */
  static async load(filePath = RememberedAnswers.defaultStorePath(), now: () => number = Date.now): Promise<RememberedAnswers> {
    let entries: Record<string, Entry> = {};
    try {
      const parsed = JSON.parse(await fs.readFile(filePath, 'utf8')) as Partial<StoreFile>;
      if (parsed?.version === 1 && parsed.entries && typeof parsed.entries === 'object') {
        entries = parsed.entries;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        ctx.debug(`Ignoring the remembered answers (${filePath}): ${(error as Error).message}`);
      }
    }

    const store = new RememberedAnswers(filePath, {}, now);
    for (const [key, entry] of Object.entries(entries)) {
      if (store.isValidEntry(entry)) {
        store.entries[key] = entry;
      } else {
        store.changed = true;
      }
    }

    return store;
  }

  get(key: string, name: string): undefined | VariableValue {
    const values = this.entries[key]?.values;
    return values && Object.hasOwn(values, name) ? values[name] : undefined;
  }

  set(key: string, name: string, value: VariableValue): void {
    const entry = this.entries[key] ?? { updatedAt: 0, values: {} };
    entry.values[name] = value;
    entry.updatedAt = this.now();
    this.entries[key] = entry;
    this.changed = true;
  }

  delete(key: string, name: string): void {
    const entry = this.entries[key];
    if (!entry || !Object.hasOwn(entry.values, name)) {
      return;
    }

    delete entry.values[name];
    if (Object.keys(entry.values).length === 0) {
      delete this.entries[key];
    }

    this.changed = true;
  }

  /** Writes the store if anything changed. Never fails the run: remembering is only a convenience. */
  async save(): Promise<void> {
    if (!this.changed) {
      return;
    }

    try {
      await fs.mkdir(path.dirname(this.filePath), { recursive: true });
      const data: StoreFile = { entries: this.entries, version: 1 };
      // Readable by the user only: answers can be personal (names, paths)
      await fs.writeFile(this.filePath, JSON.stringify(data, null, 2), { mode: 0o600 });
      this.changed = false;
    } catch (error) {
      ctx.debug(`Could not save the remembered answers (${this.filePath}): ${(error as Error).message}`);
    }
  }

  private isValidEntry(entry: unknown): entry is Entry {
    if (!entry || typeof entry !== 'object') return false;
    const { updatedAt, values } = entry as Partial<Entry>;
    return typeof updatedAt === 'number'
      && this.now() - updatedAt < rememberForMs()
      && values !== null && typeof values === 'object' && !Array.isArray(values);
  }
}
