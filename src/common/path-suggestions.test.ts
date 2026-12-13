import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { suggestPaths } from './path-suggestions.js';

describe('suggestPaths', () => {
  let root: string;

  beforeAll(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'codify-path-suggestions-'));
    for (const folder of ['projects/codify', 'private', 'Pictures', '.ssh', '.config']) {
      await fs.mkdir(path.join(root, folder), { recursive: true });
    }

    await fs.writeFile(path.join(root, 'profile.txt'), 'never read');
    await fs.writeFile(path.join(root, '.ssh', 'id_ed25519'), 'never read');
    await fs.writeFile(path.join(root, '.zshrc'), '');
    vi.spyOn(os, 'homedir').mockReturnValue(root);
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await fs.rm(root, { force: true, recursive: true });
  });

  it('lists what is in a folder when the path ends with /, folders first and ending with /', async () => {
    expect(await suggestPaths(`${root}/`, { files: false })).toEqual([`${root}/Pictures/`, `${root}/private/`, `${root}/projects/`]);
    expect(await suggestPaths(`${root}/`, { files: true })).toEqual([`${root}/Pictures/`, `${root}/private/`, `${root}/projects/`, `${root}/profile.txt`]);
  });

  it('filters the parent folder by the last name, ignoring case', async () => {
    expect(await suggestPaths(`${root}/pr`, { files: false })).toEqual([`${root}/private/`, `${root}/projects/`]);
    expect(await suggestPaths(`${root}/pr`, { files: true })).toEqual([`${root}/private/`, `${root}/projects/`, `${root}/profile.txt`]);
    expect(await suggestPaths(`${root}/PI`, { files: false })).toEqual([`${root}/Pictures/`]);
  });

  it('shows hidden entries only once the typed name starts with a dot', async () => {
    expect(await suggestPaths(`${root}/.`, { files: false })).toEqual([`${root}/.config/`, `${root}/.ssh/`]);
    expect(await suggestPaths(`${root}/.`, { files: true })).toEqual([`${root}/.config/`, `${root}/.ssh/`, `${root}/.zshrc`]);
    expect(await suggestPaths(`${root}/.ssh/`, { files: true })).toEqual([`${root}/.ssh/id_ed25519`]);
  });

  it('reads ~ as the home folder and keeps it in the suggestions', async () => {
    expect(await suggestPaths('~/pro', { files: false })).toEqual(['~/projects/']);
    expect(await suggestPaths('~/projects/', { files: false })).toEqual(['~/projects/codify/']);
    // Empty (and ~ alone) list the home folder
    expect(await suggestPaths('', { files: false })).toEqual(['~/Pictures/', '~/private/', '~/projects/']);
    expect(await suggestPaths('~', { files: false })).toEqual(['~/Pictures/', '~/private/', '~/projects/']);
  });

  it('returns nothing for a folder that does not exist', async () => {
    expect(await suggestPaths('/does/not/exist/', { files: true })).toEqual([]);
    expect(await suggestPaths(`${root}/profile.txt/`, { files: true })).toEqual([]);
  });

  it('returns at most 50 suggestions', async () => {
    const many = await fs.mkdtemp(path.join(os.tmpdir(), 'codify-path-suggestions-many-'));
    await Promise.all(Array.from({ length: 60 }, (_, i) => fs.mkdir(path.join(many, `folder-${String(i).padStart(2, '0')}`))));
    const suggestions = await suggestPaths(`${many}/`, { files: false });
    expect(suggestions).toHaveLength(50);
    expect(suggestions[0]).toBe(`${many}/folder-00/`);
    await fs.rm(many, { force: true, recursive: true });
  });
});
