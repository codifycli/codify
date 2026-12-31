import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { TemplateError } from '../common/errors.js';
import {
  displayPath,
  findLocalTemplateFile,
  isLocalTemplateSource,
  localTemplateLabel,
  resolveLocalTemplatePath,
} from './local-template.js';

describe('local templates', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codify-local-template-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { force: true, recursive: true });
  });

  it('tells local sources from registry names and document ids', () => {
    expect(isLocalTemplateSource('./api/codify.jsonc')).toBe(true);
    expect(isLocalTemplateSource('../shared')).toBe(true);
    expect(isLocalTemplateSource('~/code/app')).toBe(true);
    expect(isLocalTemplateSource('/abs/codify.jsonc')).toBe(true);

    expect(isLocalTemplateSource('nvm')).toBe(false);
    expect(isLocalTemplateSource('@codify/nvm')).toBe(false);
    expect(isLocalTemplateSource('3b241101-e2bb-4255-8caf-4136c566a962')).toBe(false);
    expect(isLocalTemplateSource('.../x')).toBe(false);
  });

  it('resolves relative paths from the including folder and ~ from the home folder', () => {
    expect(resolveLocalTemplatePath('./api', '/work/main')).toBe('/work/main/api');
    expect(resolveLocalTemplatePath('../shared/codify.jsonc', '/work/main')).toBe('/work/shared/codify.jsonc');
    expect(resolveLocalTemplatePath('/abs/codify.jsonc', '/work/main')).toBe('/abs/codify.jsonc');
    expect(resolveLocalTemplatePath('~/code/app', '/work/main', '/home/me')).toBe('/home/me/code/app');
  });

  it('finds the file, the codify file of a folder, or nothing yet', async () => {
    await fs.mkdir(path.join(dir, 'api'));
    await fs.writeFile(path.join(dir, 'api', 'codify.jsonc'), '[]');
    await fs.writeFile(path.join(dir, 'api', 'README.md'), '');
    await fs.mkdir(path.join(dir, 'empty'));

    expect(await findLocalTemplateFile('./api', path.join(dir, 'api'))).toBe(path.join(dir, 'api', 'codify.jsonc'));
    expect(await findLocalTemplateFile('./api/codify.jsonc', path.join(dir, 'api', 'codify.jsonc'))).toBe(path.join(dir, 'api', 'codify.jsonc'));
    expect(await findLocalTemplateFile('./missing', path.join(dir, 'missing'))).toBeUndefined();
    // A folder without a codify file, ex: a repository that doesn't have one yet
    expect(await findLocalTemplateFile('./empty', path.join(dir, 'empty'))).toBeUndefined();
  });

  it('refuses a folder with several codify files and files that are not codify files', async () => {
    await fs.writeFile(path.join(dir, 'codify.jsonc'), '[]');
    await fs.writeFile(path.join(dir, 'dev.codify.json'), '[]');
    await fs.writeFile(path.join(dir, 'notes.md'), '');

    await expect(findLocalTemplateFile('./repo', dir)).rejects.toThrow(TemplateError);
    await expect(findLocalTemplateFile('./repo', dir)).rejects.toThrow(/more than one codify file \(codify\.jsonc, dev\.codify\.json\)/);
    await expect(findLocalTemplateFile('./repo/notes.md', path.join(dir, 'notes.md'))).rejects.toThrow(/isn't a codify file/);
  });

  it('labels a local include by its folder', () => {
    expect(localTemplateLabel('./api/codify.jsonc')).toBe('api');
    expect(localTemplateLabel('./api')).toBe('api');
    expect(localTemplateLabel('~/code/web/')).toBe('web');
    expect(localTemplateLabel('../shared/setup.yaml')).toBe('setup.yaml');
    expect(localTemplateLabel('./codify.jsonc')).toBe('codify.jsonc');
  });

  it('shows paths in the home folder with ~', () => {
    expect(displayPath('/home/me/code/api', '/home/me')).toBe('~/code/api');
    expect(displayPath('/home/meow/api', '/home/me')).toBe('/home/meow/api');
    expect(displayPath('/work/api', '/home/me')).toBe('/work/api');
  });
});
