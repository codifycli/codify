import { OS, ResourceOs } from '@codifycli/schemas';
import { describe, expect, it } from 'vitest';

import {
  compareTargets,
  isWslTarget,
  parseQualifiedReference,
  resourceKey,
  targetLabel,
  isTargetMatchingQualifier,
  wslDistroOf,
} from './target.js';
import { resolveTarget, templateTarget } from './target-resolver.js';

describe('resolveTarget', () => {
  describe('on Windows', () => {
    const hostOs = ResourceOs.WINDOWS;

    it('uses the target declared on the resource first', () => {
      expect(resolveTarget({ declared: 'windows', inherited: 'wsl', operatingSystems: [OS.Linux], hostOs }))
        .toEqual({ include: true, target: 'windows' });
      expect(resolveTarget({ declared: 'wsl:Debian', operatingSystems: [OS.Windows], hostOs }))
        .toEqual({ include: true, target: 'wsl:Debian' });
    });

    it('then the target of what brought it in (requires, a template)', () => {
      expect(resolveTarget({ inherited: 'windows', operatingSystems: [OS.Linux, OS.Windows], hostOs }))
        .toEqual({ include: true, target: 'windows' });
    });

    it('sends definitions that only run on Windows to Windows', () => {
      expect(resolveTarget({ operatingSystems: [OS.Windows], hostOs })).toEqual({ include: true, target: 'windows' });
    });

    it('sends everything else to the WSL distro Codify picks', () => {
      expect(resolveTarget({ operatingSystems: [OS.Linux], hostOs })).toEqual({ include: true, target: 'wsl' });
      expect(resolveTarget({ operatingSystems: [OS.Linux, OS.Windows, OS.Darwin], hostOs })).toEqual({ include: true, target: 'wsl' });
      expect(resolveTarget({ hostOs })).toEqual({ include: true, target: 'wsl' });
      expect(resolveTarget({ operatingSystems: [], hostOs })).toEqual({ include: true, target: 'wsl' });
    });
  });

  describe('on Linux', () => {
    const hostOs = ResourceOs.LINUX;

    it('leaves windows resources out and keeps wsl ones on this machine', () => {
      expect(resolveTarget({ declared: 'windows', hostOs })).toEqual({ include: false });
      expect(resolveTarget({ inherited: 'windows', hostOs })).toEqual({ include: false });
      expect(resolveTarget({ declared: 'wsl', hostOs })).toEqual({ include: true });
      expect(resolveTarget({ declared: 'wsl:Ubuntu', hostOs })).toEqual({ include: true });
      expect(resolveTarget({ operatingSystems: [OS.Windows], hostOs })).toEqual({ include: true });
    });

    it("lets the resource's own target win over a template's", () => {
      expect(resolveTarget({ declared: 'wsl', inherited: 'windows', hostOs })).toEqual({ include: true });
    });
  });

  describe('on macOS', () => {
    it('leaves windows and wsl resources out', () => {
      const hostOs = ResourceOs.MACOS;
      expect(resolveTarget({ declared: 'windows', hostOs })).toEqual({ include: false });
      expect(resolveTarget({ declared: 'wsl', hostOs })).toEqual({ include: false });
      expect(resolveTarget({ inherited: 'wsl:Ubuntu', hostOs })).toEqual({ include: false });
      expect(resolveTarget({ hostOs })).toEqual({ include: true });
    });
  });

  it('takes the innermost template target of an origin chain', () => {
    expect(templateTarget([])).toBeUndefined();
    expect(templateTarget([{ target: 'windows' }, {}])).toBe('windows');
    expect(templateTarget([{ target: 'windows' }, { target: 'wsl' }, {}])).toBe('wsl');
  });
});

describe('targets', () => {
  it('parses qualified dependsOn references', () => {
    expect(parseQualifiedReference('git')).toEqual({ ref: 'git' });
    expect(parseQualifiedReference('git.host')).toEqual({ ref: 'git.host' });
    expect(parseQualifiedReference('template.python')).toEqual({ ref: 'template.python' });
    expect(parseQualifiedReference('windows:git')).toEqual({ ref: 'git', target: 'windows' });
    expect(parseQualifiedReference('wsl:git.host')).toEqual({ ref: 'git.host', target: 'wsl' });
    expect(parseQualifiedReference('wsl:Ubuntu-24.04:git')).toEqual({ ref: 'git', target: 'wsl:Ubuntu-24.04' });
    // Not a target: left as it is
    expect(parseQualifiedReference('linux:git')).toEqual({ ref: 'linux:git' });
  });

  it('matches qualifiers: wsl names every WSL target, wsl:<distro> only that distro', () => {
    expect(isTargetMatchingQualifier('wsl', 'wsl')).toBe(true);
    expect(isTargetMatchingQualifier('wsl:Ubuntu', 'wsl')).toBe(true);
    expect(isTargetMatchingQualifier('windows', 'wsl')).toBe(false);
    expect(isTargetMatchingQualifier('wsl:Ubuntu', 'wsl:Ubuntu')).toBe(true);
    expect(isTargetMatchingQualifier('wsl:Debian', 'wsl:Ubuntu')).toBe(false);
    expect(isTargetMatchingQualifier('windows', 'windows')).toBe(true);
  });

  it('keys resources by target and id', () => {
    expect(resourceKey('git', undefined)).toBe('git');
    expect(resourceKey('git.host', 'windows')).toBe('windows:git.host');
    expect(resourceKey('git', 'wsl:Ubuntu')).toBe('wsl:Ubuntu:git');
    // The key parses back
    expect(parseQualifiedReference(resourceKey('git', 'wsl:Ubuntu'))).toEqual({ ref: 'git', target: 'wsl:Ubuntu' });
  });

  it('labels and orders targets: Windows first, then WSL', () => {
    expect(targetLabel('windows')).toBe('Windows');
    expect(targetLabel('wsl')).toBe('WSL');
    expect(targetLabel('wsl:Ubuntu')).toBe('Ubuntu (WSL)');
    expect(isWslTarget('wsl:Ubuntu')).toBe(true);
    expect(isWslTarget('windows')).toBe(false);
    expect(isWslTarget(undefined)).toBe(false);
    expect(wslDistroOf('wsl:Ubuntu')).toBe('Ubuntu');
    expect(wslDistroOf('wsl')).toBeUndefined();
    expect(['wsl:Debian', 'wsl', 'windows', 'wsl:Alpine'].sort((a, b) => compareTargets(a as never, b as never)))
      .toEqual(['windows', 'wsl', 'wsl:Alpine', 'wsl:Debian']);
  });
});
