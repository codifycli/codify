import { describe, expect, it } from 'vitest';

import { fileArgument, parseTargets } from '../../src/common/target-flags.js';

const args = (...inputs: string[]) => inputs.map((input) => ({ input, type: 'arg' }));

describe('parseTargets (codify install)', () => {
  it('reads every argument as a target', () => {
    expect(parseTargets({}, args('nvm', '@codify/python-data'))).toEqual({ targetKind: undefined, targets: ['nvm', '@codify/python-data'] });
    expect(parseTargets({ template: true }, args('nvm'))).toEqual({ targetKind: 'template', targets: ['nvm'] });
  });

  it('rejects --path: it is for codify files', () => {
    expect(() => parseTargets({ path: '~/setup' }, args('nvm'))).toThrow('--path is for codify files (ex: codify apply --path ~/setup). codify install takes resource types and templates.');
  });

  it('needs a name with --resource / --template', () => {
    expect(() => parseTargets({ resource: true }, [])).toThrow('--resource needs at least one resource type. Ex: codify install --resource nvm');
  });
});

describe('fileArgument (codify apply, plan, destroy)', () => {
  it('takes the argument or --path, the current directory when neither is given', () => {
    expect(fileArgument({}, './setup.codify.jsonc')).toBe('./setup.codify.jsonc');
    expect(fileArgument({ path: '~/dotfiles' }, undefined)).toBe('~/dotfiles');
    expect(fileArgument({}, undefined)).toBeUndefined();
  });

  it('rejects both', () => {
    expect(() => fileArgument({ path: '~/dotfiles' }, './setup.codify.jsonc')).toThrow('either as an argument or with --path, not both');
  });
});
