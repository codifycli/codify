import { ParameterOperation, ResourceOperation } from '@codifycli/schemas';
import { stripVTControlCharacters } from 'node:util';
import { describe, expect, it } from 'vitest';

import { ResourcePlan } from '../../src/entities/plan.js';
import { prettyFormatResourcePlan } from '../../src/ui/plan-pretty-printer.js';

const plan = (operation: ResourceOperation, parameters: unknown[]) =>
  new ResourcePlan({ planId: 'id', resourceType: 'mock', operation, parameters } as never);
const print = (p: ResourcePlan, columns = 80) => stripVTControlCharacters(prettyFormatResourcePlan(p, columns)).split('\n');

describe('prettyFormatResourcePlan', () => {
  it('shows a new resource as labelled values, without JSON syntax', () => {
    const lines = print(plan(ResourceOperation.CREATE, [
      { name: 'nodeVersions', operation: ParameterOperation.ADD, previousValue: null, newValue: ['20', '22'] },
      { name: 'global', operation: ParameterOperation.ADD, previousValue: null, newValue: '22' },
      { name: 'skipAlreadyInstalledCasks', operation: ParameterOperation.ADD, previousValue: null, newValue: true },
      { name: 'unset', operation: ParameterOperation.ADD, previousValue: null, newValue: null },
    ]));

    // Values line up after the longest label
    expect(lines).toEqual([
      '    Node versions                 20, 22',
      '    Global                        22',
      '    Skip already installed casks  yes',
    ]);
  });

  it('puts a label longer than the column on its own line, with the value in the column', () => {
    const long = 'aVeryLongParameterNameThatKeepsGoingOnAndOn';
    const lines = print(plan(ResourceOperation.CREATE, [
      { name: 'global', operation: ParameterOperation.ADD, previousValue: null, newValue: '22' },
      { name: long, operation: ParameterOperation.ADD, previousValue: null, newValue: 'yes' },
    ]));

    expect(lines[0]).toBe('    Global  22');
    expect(lines[1].trim()).toMatch(/^A very long parameter name/);
    expect(lines[2]).toBe('            yes');
  });

  it('wraps long lists under their label', () => {
    const formulae = Array.from({ length: 12 }, (_, i) => `formula-${i}`);
    const lines = print(plan(ResourceOperation.CREATE, [
      { name: 'formulae', operation: ParameterOperation.ADD, previousValue: null, newValue: formulae },
    ]), 60);

    expect(lines.length).toBeGreaterThan(1);
    expect(lines[0]).toMatch(/^ {4}Formulae {2}formula-0, /);
    expect(lines[1]).toMatch(/^ {14}formula-/);
    expect(lines.every((l) => l.length <= 60)).toBe(true);
    expect(lines.join(' ')).toContain('formula-11');
  });

  it('marks what changes', () => {
    const lines = print(plan(ResourceOperation.MODIFY, [
      { name: 'nodeVersions', operation: ParameterOperation.MODIFY, previousValue: ['20', '18'], newValue: ['20', '22'] },
      { name: 'global', operation: ParameterOperation.MODIFY, previousValue: '20', newValue: '22' },
      { name: 'directory', operation: ParameterOperation.NOOP, previousValue: '~/.nvm', newValue: '~/.nvm' },
      { name: 'alias', operation: ParameterOperation.ADD, previousValue: null, newValue: 'node' },
      { name: 'oldOption', operation: ParameterOperation.REMOVE, previousValue: 'x', newValue: null },
      { name: 'token', operation: ParameterOperation.MODIFY, previousValue: 'a', newValue: 'b', isSensitive: true },
    ]));

    expect(lines).toEqual([
      '  ~ Node versions  20, + 22, - 18',
      '  ~ Global         20 → 22',
      '    Directory      ~/.nvm',
      '  + Alias          node',
      '  - Old option     x',
      '  ~ Token          hidden → hidden',
    ]);
  });

  it('shows only the changed keys of an object, as written', () => {
    const lines = print(plan(ResourceOperation.MODIFY, [{
      name: 'settings',
      operation: ParameterOperation.MODIFY,
      previousValue: { 'editor.fontSize': 12, theme: 'dark' },
      newValue: { 'editor.fontSize': 14, theme: 'dark', 'editor.wordWrap': 'on' },
    }]));

    expect(lines).toEqual([
      '  ~ Settings  (1 unchanged)',
      '    ~ editor.fontSize  12 → 14',
      '    + editor.wordWrap  on',
    ]);
  });

  it('shows a destroyed resource with what it had, and hides sensitive values', () => {
    const lines = print(plan(ResourceOperation.DESTROY, [
      { name: 'alias', operation: ParameterOperation.REMOVE, previousValue: 'll', newValue: null },
      { name: 'password', operation: ParameterOperation.REMOVE, previousValue: 'secret', newValue: null, isSensitive: true },
    ]));

    expect(lines).toEqual(['    Alias     ll', '    Password  hidden']);
  });
});
