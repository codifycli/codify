import { OS } from '@codifycli/schemas';
import { stripVTControlCharacters } from 'node:util';
import { describe, expect, it, vi } from 'vitest';

import type { RegistryTemplate } from '../api/dashboard/types.js';
import { NothingSelectedError } from '../common/errors.js';
import { type CodifySource, CodifySourceType } from '../parser/entities.js';
import type { Reporter } from '../ui/reporters/reporter.js';
import { approvalText } from '../ui/template-command-formatter.js';
import { TemplateOsCheck } from './template-os-check.js';

const template = (name: string, os?: string[]): RegistryTemplate => ({
  description: null, displayName: name, fullName: `@codify/${name}`, id: name, name, os, rawConfigs: '[]',
});

const source = (...templates: RegistryTemplate[]): CodifySource => ({
  targets: [{ resourceType: 'nvm' }, ...templates.map((t) => ({ location: t.fullName!, template: t }))],
  templateNameClashes: [],
  type: CodifySourceType.TEMPLATE,
});

const reporter = (answer: boolean | null) => ({ promptOsMismatch: vi.fn(async () => answer) }) as unknown as Reporter & { promptOsMismatch: ReturnType<typeof vi.fn> };

describe('TemplateOsCheck', () => {
  it('finds the templates that are not listed for this OS', () => {
    const picked = source(template('macos-fast-dock', ['macOS']), template('nodejs', ['macOS', 'linux']), template('old'));
    expect(TemplateOsCheck.mismatches(picked, OS.Linux)).toEqual([{ os: ['macOS'], template: '@codify/macos-fast-dock' }]);
    expect(TemplateOsCheck.mismatches(picked, OS.Darwin)).toEqual([]);
    expect(TemplateOsCheck.mismatches({ resourceTypes: ['nvm'], templateNameClashes: [], type: CodifySourceType.RESOURCES }, OS.Linux)).toEqual([]);
  });

  it('asks before continuing, and cancels quietly when declined', async () => {
    const picked = source(template('macos-fast-dock', ['macOS']));

    const yes = reporter(true);
    await TemplateOsCheck.confirm(picked, yes, OS.Linux);
    const message = yes.promptOsMismatch.mock.calls[0][0];
    expect(stripVTControlCharacters(approvalText(message))).toContain('This template isn\'t made for Linux');
    expect(stripVTControlCharacters(approvalText(message))).toContain('@codify/macos-fast-dock  made for macOS');
    expect(message.question).toBe('Continue anyway?');

    await expect(TemplateOsCheck.confirm(picked, reporter(false), OS.Linux)).rejects.toBeInstanceOf(NothingSelectedError);
  });

  it('continues when the reporter cannot ask, or nothing is wrong', async () => {
    const picked = source(template('macos-fast-dock', ['macOS']));
    await expect(TemplateOsCheck.confirm(picked, reporter(null), OS.Linux)).resolves.toBeUndefined();
    await expect(TemplateOsCheck.confirm(picked, {} as Reporter, OS.Linux)).resolves.toBeUndefined();

    const fine = reporter(false);
    await TemplateOsCheck.confirm(picked, fine, OS.Darwin);
    expect(fine.promptOsMismatch).not.toHaveBeenCalled();
  });
});
