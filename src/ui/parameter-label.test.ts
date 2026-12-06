import { describe, expect, it } from 'vitest';

import { parameterLabel } from './parameter-label.js';

describe('parameterLabel', () => {
  it('splits names into words', () => {
    expect(parameterLabel('nodeVersions')).toBe('Node versions');
    expect(parameterLabel('formulae')).toBe('Formulae');
    expect(parameterLabel('skipAlreadyInstalledCasks')).toBe('Skip already installed casks');
    expect(parameterLabel('model_reasoning_effort')).toBe('Model reasoning effort');
    expect(parameterLabel('IdentityFile')).toBe('Identity file');
  });

  it('keeps the case of known words and capitals', () => {
    expect(parameterLabel('sshKeyPath')).toBe('SSH key path');
    expect(parameterLabel('awsAccessKeyId')).toBe('AWS access key ID');
    expect(parameterLabel('gitUrl')).toBe('Git URL');
    expect(parameterLabel('autoVerifySSH')).toBe('Auto verify SSH');
    expect(parameterLabel('path')).toBe('Path');
  });

  it('expands abbreviations and puts units in parentheses', () => {
    expect(parameterLabel('cwd')).toBe('Working directory');
    expect(parameterLabel('extraDirs')).toBe('Extra directories');
    expect(parameterLabel('backoffMs')).toBe('Backoff (ms)');
    expect(parameterLabel('rescanIntervalS')).toBe('Rescan interval (s)');
  });

  it('prefers the schema title', () => {
    expect(parameterLabel('claudeMd', 'CLAUDE.md')).toBe('CLAUDE.md');
    expect(parameterLabel('claudeMd', '  ')).toBe('Claude md');
  });

  it('labels array items by position', () => {
    expect(parameterLabel(0)).toBe('#1');
  });
});
