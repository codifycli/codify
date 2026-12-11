import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const listResources = vi.fn();
const listTemplates = vi.fn();
vi.mock('../api/dashboard/index.js', () => ({ DashboardApiClient: { listResources, listTemplates } }));

const { describeAge, listLine, listsAreStale, readListsStatus, refreshLists } = await import('./lists.js');

describe('lists', () => {
  let dir: string;

  afterEach(() => {
    if (dir) rmSync(dir, { force: true, recursive: true });
  });

  it('writes name<TAB>description lines for this OS and the status', async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'codify-lists-'));
    vi.spyOn(os, 'type').mockReturnValue('Linux');
    listResources.mockResolvedValue([
      { description: 'Node.js version manager', os: [], type: 'nvm' },
      { description: 'macOS only', os: ['Darwin'], type: 'xcode-tools' },
      { description: 'Docker', os: ['Darwin', 'Linux'], type: 'docker' },
    ]);
    listTemplates.mockResolvedValue({ templates: [{ description: 'A site', displayName: 'Website starter', fullName: '@codify/basic-website' }], total: 1 });

    const status = await refreshLists(dir);

    expect(listTemplates).toHaveBeenCalledWith({ limit: 100, os: 'Linux', sort: 'most_used' });
    expect(readFileSync(path.join(dir, 'resources.txt'), 'utf8')).toBe('docker\tDocker\nnvm\tNode.js version manager\n');
    expect(readFileSync(path.join(dir, 'templates.txt'), 'utf8')).toBe('@codify/basic-website\tWebsite starter\n');
    expect(status).toMatchObject({ resources: 2, templates: 1 });
    expect(await readListsStatus(dir)).toMatchObject({ resources: 2, templates: 1 });
    vi.restoreAllMocks();
  });

  it('a line has the first sentence of the description, short and on one line, or the name alone', () => {
    expect(listLine('nvm', 'Node.js\tversion\nmanager')).toBe('nvm\tNode.js version manager');
    expect(listLine('alias', 'Creates a shell alias. It is saved in your shell startup file.')).toBe('alias\tCreates a shell alias');
    expect(listLine('action', 'Runs a shell command as part of an apply, optionally only when a condition command says so.'))
      .toBe('action\tRuns a shell command as part of an apply, optionally only…');
    expect(listLine('nvm', null)).toBe('nvm');
  });

  it('is stale after a day or when never fetched', () => {
    const now = Date.parse('2026-12-11T12:00:00Z');
    expect(listsAreStale({ resources: 0, templates: 0, updatedAt: undefined }, now)).toBe(true);
    expect(listsAreStale({ resources: 1, templates: 1, updatedAt: new Date(now - 3_600_000) }, now)).toBe(false);
    expect(listsAreStale({ resources: 1, templates: 1, updatedAt: new Date(now - 25 * 3_600_000) }, now)).toBe(true);
  });

  it('describes the age', () => {
    const now = Date.parse('2026-12-11T12:00:00Z');
    expect(describeAge(undefined, now)).toBe('never');
    expect(describeAge(new Date(now - 10_000), now)).toBe('just now');
    expect(describeAge(new Date(now - 60_000), now)).toBe('1 minute ago');
    expect(describeAge(new Date(now - 3 * 3_600_000), now)).toBe('3 hours ago');
    expect(describeAge(new Date(now - 49 * 3_600_000), now)).toBe('2 days ago');
  });
});
