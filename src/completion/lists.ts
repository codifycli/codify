import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { DashboardApiClient } from '../api/dashboard/index.js';

/** Refresh the lists in the background when they are older than this */
export const LISTS_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** The cached lists that completion scripts read: one `name<TAB>description` per line */
export function completionCacheDir(): string {
  const base = process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache');
  return path.join(base, 'codify', 'completions');
}

export function listPaths(dir = completionCacheDir()) {
  return {
    meta: path.join(dir, 'meta.json'),
    resources: path.join(dir, 'resources.txt'),
    templates: path.join(dir, 'templates.txt'),
  };
}

export type ListsStatus = {
  resources: number;
  templates: number;
  updatedAt: Date | undefined;
}

const DESCRIPTION_MAX = 60;

/**
 * A line of a list: the description's first sentence on one line, without tabs and at most 60 characters, so the menus
 * of zsh and fish stay narrow (registry descriptions are whole paragraphs)
 */
export function listLine(name: string, description: null | string | undefined): string {
  const clean = (description ?? '').replaceAll(/\s+/g, ' ').trim();
  const sentence = (/^.*?[.!?](?=\s|$)/.exec(clean))?.[0] ?? clean;
  let short = sentence.replace(/\.$/, '');
  if (short.length > DESCRIPTION_MAX) {
    // At the last word break that fits: "…, optionally only…", not "…, optionally only w…"
    const cut = short.slice(0, DESCRIPTION_MAX - 1);
    const space = cut.lastIndexOf(' ');
    short = `${(space > DESCRIPTION_MAX / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:]+$/, '')}…`;
  }

  return short ? `${name}\t${short}` : name;
}

function apiOs(): 'Darwin' | 'Linux' | undefined {
  const type = os.type();
  return type === 'Darwin' || type === 'Linux' ? type : undefined;
}

async function writeAtomically(file: string, contents: string): Promise<void> {
  const temporary = `${file}.${process.pid}.tmp`;
  await writeFile(temporary, contents, 'utf8');
  await rename(temporary, file);
}

/**
 * Fetches the resource types and the listed templates for this OS and writes the lists. Throws when the API can't be
 * reached: the lists that are there stay as they are.
 */
export async function refreshLists(dir = completionCacheDir()): Promise<ListsStatus> {
  const targetOs = apiOs();
  const [resources, { templates }] = await Promise.all([
    DashboardApiClient.listResources({ os: targetOs }),
    DashboardApiClient.listTemplates({ limit: 100, os: targetOs, sort: 'most_used' }),
  ]);

  const forThisOs = resources.filter((resource) => resource.os.length === 0 || !targetOs || resource.os.includes(targetOs));
  const resourceLines = forThisOs.map((r) => listLine(r.type, r.description)).sort();
  const templateLines = templates.map((t) => listLine(t.fullName, t.displayName || t.description));

  const paths = listPaths(dir);
  await mkdir(dir, { recursive: true });
  await writeAtomically(paths.resources, resourceLines.join('\n') + '\n');
  await writeAtomically(paths.templates, templateLines.join('\n') + '\n');

  const status: ListsStatus = { resources: resourceLines.length, templates: templateLines.length, updatedAt: new Date() };
  await writeAtomically(paths.meta, JSON.stringify(status));
  return status;
}

/** When the lists were last fetched and how many entries they have. Never fetched: updatedAt is undefined. */
export async function readListsStatus(dir = completionCacheDir()): Promise<ListsStatus> {
  try {
    const meta = JSON.parse(await readFile(listPaths(dir).meta, 'utf8')) as { resources?: number; templates?: number; updatedAt?: string };
    const updatedAt = meta.updatedAt ? new Date(meta.updatedAt) : undefined;
    return {
      resources: meta.resources ?? 0,
      templates: meta.templates ?? 0,
      updatedAt: updatedAt && !Number.isNaN(updatedAt.getTime()) ? updatedAt : undefined,
    };
  } catch {
    return { resources: 0, templates: 0, updatedAt: undefined };
  }
}

export function listsAreStale(status: ListsStatus, now = Date.now()): boolean {
  return !status.updatedAt || now - status.updatedAt.getTime() > LISTS_MAX_AGE_MS;
}

/** "just now", "5 minutes ago", "3 hours ago", "2 days ago" */
export function describeAge(date: Date | undefined, now = Date.now()): string {
  if (!date) return 'never';
  const minutes = Math.floor((now - date.getTime()) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'} ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'} ago`;
  const days = Math.floor(hours / 24);
  return `${days} day${days === 1 ? '' : 's'} ago`;
}
