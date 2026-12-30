import type { Command } from '@oclif/core';
import { describe, expect, it } from 'vitest';

import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { bashScript, completionModel, fishScript, powershellScript, scriptVersion, zshScript } from './scripts.js';

const flag = (name: string, extra: Record<string, unknown> = {}) => ({ name, type: 'boolean', summary: `The ${name} flag`, ...extra });

const COMMANDS = [
  {
    id: 'install', aliases: ['run'], summary: 'Install tools, apps, settings and templates.',
    args: { targets: { name: 'targets' } },
    flags: {
      output: flag('output', { char: 'o', options: ['plain', 'default', 'json'], type: 'option' }),
      yes: flag('yes', { char: 'y' }),
    },
  },
  { id: 'run', aliases: ['run'], summary: 'Install tools.', args: { targets: { name: 'targets' } }, flags: {} },
  { id: 'apply', summary: 'Apply a codify file: one with [brackets]', args: { file: { name: 'file' } }, flags: { path: flag('path', { char: 'p', type: 'option' }) } },
  { id: 'settings', summary: "Change how Codify asks, it's handy", args: { action: { name: 'action', options: ['get', 'set'] }, key: { name: 'key' } }, flags: {} },
  { id: 'autocomplete:script', hidden: true, summary: 'Hidden', args: {}, flags: {} },
  { id: 'secret', hidden: true, summary: 'Hidden', args: {}, flags: {} },
] as unknown as Command.Loadable[];

const LISTS = { resources: '/home/u/.cache/codify/completions/resources.txt', templates: '/home/u/.cache/codify/completions/templates.txt' };

describe('completionModel', () => {
  const model = completionModel(COMMANDS);

  it('keeps visible top level commands and their aliases, each once, sorted', () => {
    expect(model.map((c) => c.name)).toEqual(['apply', 'install', 'run', 'settings']);
  });

  it('completes resource types and templates after install, uninstall and run, files for files, options for options', () => {
    expect(model.find((c) => c.name === 'install')!.args).toEqual([{ kind: 'targets', name: 'targets' }]);
    expect(model.find((c) => c.name === 'run')!.args).toEqual([{ kind: 'targets', name: 'targets' }]);
    expect(model.find((c) => c.name === 'apply')!.args).toEqual([{ kind: 'files', name: 'file' }]);
    expect(model.find((c) => c.name === 'settings')!.args).toEqual([
      { kind: 'options', name: 'action', options: ['get', 'set'] },
      { kind: 'none', name: 'key' },
    ]);
  });

  it('reads flags: values, files, short names', () => {
    const flags = model.find((c) => c.name === 'install')!.flags;
    expect(flags).toContainEqual(expect.objectContaining({ char: 'o', name: 'output', options: ['plain', 'default', 'json'], takesValue: true }));
    expect(model.find((c) => c.name === 'apply')!.flags[0]).toMatchObject({ name: 'path', takesFile: true });
  });
});

describe('scripts', () => {
  const model = completionModel(COMMANDS);

  it('zsh: describes commands, completes targets from the lists, escapes descriptions', () => {
    const script = zshScript(model, LISTS, '2.2.0');
    expect(script.startsWith('#compdef codify\n')).toBe(true);
    expect(scriptVersion(script)).toBe('2.2.0');
    expect(script).toContain(`for file in '${LISTS.resources}' '${LISTS.templates}'; do`);
    expect(script).toContain(String.raw`'settings:Change how Codify asks, it'\''s handy'`);
    expect(script).toContain(`'*:target:_codify_targets'`);
    expect(script).toContain(`'(-o --output)'{-o+,--output=}'[The output flag]:output:(plain default json)'`);
    // Brackets in a description would end _arguments' [...]
    expect(script).toContain(String.raw`'apply:Apply a codify file\: one with [brackets]'`);
    expect(script).toContain(`'1:file:_files'`);
    expect(script).toContain(`'1:action:(get set)'`);
  });

  it('bash: commands, flags, option values and the lists', () => {
    const script = bashScript(model, LISTS, '2.2.0');
    expect(scriptVersion(script)).toBe('2.2.0');
    expect(script).toContain(`compgen -W 'apply install run settings'`);
    expect(script).toContain(`install:--output|install:-o) COMPREPLY=($(compgen -W 'plain default json' -- "$cur")); return ;;`);
    expect(script).toContain(`run) COMPREPLY=($(compgen -W "$(cut -f1 '${LISTS.resources}' '${LISTS.templates}' 2>/dev/null)" -- "$cur")) ;;`);
    expect(script).toContain('complete -o default -o bashdefault -F _codify codify');
  });

  it('fish: commands with descriptions, flags, the lists and files', () => {
    const script = fishScript(model, LISTS, '2.2.0');
    expect(scriptVersion(script)).toBe('2.2.0');
    expect(script).toContain(`complete -c codify -n __fish_use_subcommand -a 'settings' -d 'Change how Codify asks, it\\'s handy'`);
    expect(script).toContain(`complete -c codify -n '__fish_seen_subcommand_from install' -s o -l output -x -a 'plain default json' -d 'The output flag'`);
    expect(script).toContain(`-a '(cat \\'${LISTS.resources}\\' \\'${LISTS.templates}\\' 2>/dev/null)'`);
    expect(script).toContain(`complete -c codify -n '__fish_seen_subcommand_from apply' -F`);
  });

  it('powershell: a native completer with the commands, flags, options and the lists', () => {
    const script = powershellScript(model, LISTS, '2.0.0');
    expect(scriptVersion(script)).toBe('2.0.0');
    expect(script).toContain("Register-ArgumentCompleter -Native -CommandName 'codify', 'codify.exe'");
    expect(script).toContain("@{ Name = 'install'; Description = 'Install tools, apps, settings and templates.'; Kind = 'targets'");
    expect(script).toContain("@{ Names = @('--output', '-o'); Description = 'The output flag'; Options = @('plain', 'default', 'json'); TakesValue = $true }");
    // Single quotes are doubled in PowerShell strings
    expect(script).toContain("Description = 'Change how Codify asks, it''s handy'");
    expect(script).toContain(`Resources = '${LISTS.resources}'`);
  });

  it.runIf(process.platform === 'win32')('powershell: Windows PowerShell completes commands, flags and options with it', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'codify-completion-'));
    try {
      const file = path.join(dir, 'codify.ps1');
      writeFileSync(file, powershellScript(model, LISTS, '2.0.0'));
      const complete = (input: string) => `(TabExpansion2 -inputScript '${input}' -cursorColumn ${input.length}).CompletionMatches | ForEach-Object { $_.CompletionText }`;
      const output = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
        `. '${file}'; ${complete('codify ins')}; '--'; ${complete('codify install --o')}; '--'; ${complete('codify install --output ')}; '--'; ${complete('codify settings ')}`,
      ]).toString();
      expect(output.split(/\r?\n/).filter(Boolean)).toEqual(['install', '--', '--output', '--', 'plain', 'default', 'json', '--', 'get', 'set']);
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  }, 60_000); // Starts Windows PowerShell several times: seconds each on a CI runner

  it('scriptVersion is undefined for a file Codify did not write', () => {
    expect(scriptVersion('# my own completion\n')).toBeUndefined();
  });
});
