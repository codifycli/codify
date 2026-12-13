import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { createDebug } from '../utils/debug.js';

const debug = createDebug('codify:prompt-history');

/** Prompts kept after a trim */
export const MAX_STORED_PROMPTS = 500;
/** The file is trimmed back to MAX_STORED_PROMPTS once it has more lines than this */
export const TRIM_AFTER_LINES = 1000;

export function promptHistoryPath(): string {
  return path.join(os.homedir(), '.codify', 'prompt-history');
}

/**
 * The prompts the user typed in `codify prompt`, across sessions, in ~/.codify/prompt-history (one JSON object per
 * line: `{"text": "...", "at": "<iso date>"}`, so multi-line prompts survive). Only the composer's prompts are stored,
 * never answers to the agent's questions or approvals. It stays on this machine.
 *
 * Nothing here throws: a history that can't be read is empty, and a failed write is skipped (DEBUG=codify:prompt-history
 * shows why). The chat must keep working without it.
 */
export const PromptHistoryFile = {
  /** Stored prompts, oldest first. Lines that aren't valid entries are skipped. */
  read(filePath: string = promptHistoryPath()): string[] {
    let content: string;
    try {
      content = fs.readFileSync(filePath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') debug('Could not read %s: %O', filePath, error);
      return [];
    }

    return parseEntries(content);
  },

  /** Adds a prompt, unless it is blank or the same as the newest stored one. Trims the file when it gets long. */
  append(prompt: string, filePath: string = promptHistoryPath(), now: Date = new Date()): void {
    try {
      // Trimmed like the thread's own history (promptHistory), so the two collapse into one entry
      const text = prompt.trim();
      if (text === '') return;

      const lines = readLines(filePath);
      if (lastEntry(lines) === text) return;

      const line = JSON.stringify({ text, at: now.toISOString() });
      if (lines.length + 1 > TRIM_AFTER_LINES) {
        rewrite(filePath, [...lines.filter((l) => parseEntry(l) !== undefined), line].slice(-MAX_STORED_PROMPTS));
        return;
      }

      fs.mkdirSync(path.dirname(filePath), { mode: 0o700, recursive: true });
      // The mode only applies when the file is created
      fs.appendFileSync(filePath, `${line}\n`, { encoding: 'utf8', mode: 0o600 });
    } catch (error) {
      debug('Could not write %s: %O', filePath, error);
    }
  },
};

/**
 * The list the arrow keys browse: the prompts stored by earlier sessions (read once when the chat starts), then the
 * prompts of the current thread. The current session's prompts are appended to the file as they are sent, so reading
 * the file only at start keeps them from showing twice. Consecutive repeats collapse into one entry.
 */
export function combineHistory(stored: readonly string[], current: readonly string[]): string[] {
  const history: string[] = [];
  for (const text of [...stored, ...current]) {
    if (history.at(-1) !== text) history.push(text);
  }

  return history;
}

function readLines(filePath: string): string[] {
  try {
    return fs.readFileSync(filePath, 'utf8').split('\n').filter((l) => l.trim() !== '');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

function parseEntry(line: string): string | undefined {
  try {
    const entry = JSON.parse(line) as unknown;
    if (entry && typeof entry === 'object' && typeof (entry as { text?: unknown }).text === 'string') {
      const text = (entry as { text: string }).text.trim();
      return text === '' ? undefined : text;
    }
  } catch {
    // A corrupt line (a partial write, an edit by hand) is skipped
  }

  return undefined;
}

function parseEntries(content: string): string[] {
  return content.split('\n').map((l) => parseEntry(l)).filter((t): t is string => t !== undefined);
}

function lastEntry(lines: readonly string[]): string | undefined {
  for (let i = lines.length - 1; i >= 0; i--) {
    const text = parseEntry(lines[i]);
    if (text !== undefined) return text;
  }

  return undefined;
}

// Writes the kept lines to a temporary file next to it and renames it over the original, so a crash never leaves a
// half written history
function rewrite(filePath: string, lines: readonly string[]): void {
  fs.mkdirSync(path.dirname(filePath), { mode: 0o700, recursive: true });
  const temporary = `${filePath}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temporary, lines.map((l) => `${l}\n`).join(''), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(temporary, filePath);
  } catch (error) {
    fs.rmSync(temporary, { force: true });
    throw error;
  }
}
